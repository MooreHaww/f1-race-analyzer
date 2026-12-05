import json

import numpy as np
import pandas as pd
import pytest

from f1analyzer import openf1, site
from f1analyzer.analysis import gap_along_lap

START = "2024-09-01T13:30:00+00:00"


def fake_car(speed_kmh, duration):
    t = np.arange(0.1, duration - 0.1, 0.27)
    return pd.DataFrame({"date": [(pd.Timestamp(START) + pd.Timedelta(seconds=s)).isoformat() for s in t],
                         "speed": speed_kmh, "throttle": 100})


def fake_loc():
    return pd.DataFrame({"date": [START, (pd.Timestamp(START) + pd.Timedelta(seconds=1)).isoformat()],
                         "x": [10, 20], "y": [30, 40], "z": [50, 60]})


def rebuilt(file):
    """Telemetry as the browser sees it, from the rounded file."""
    return pd.DataFrame({"Time": pd.to_timedelta(file["t"], unit="s"), "Distance": file["d"]})


def test_rounded_files_still_give_the_lap_time_difference():
    files = [site.lap_file(sec, openf1.lap_telemetry(fake_car(kmh, sec), START, sec),
                           openf1.lap_positions(fake_loc(), START))
             for kmh, sec in ((250, 80.123), (262, 81.604))]
    assert set(files[0]) == {"lapTime", "t", "d", "v", "x", "y", "z"}
    assert files[0]["x"] == [1.0, 2.0]  # decimetres to metres

    gap = gap_along_lap(*openf1.match_lengths(rebuilt(files[0]), rebuilt(files[1])))
    assert gap["Gap"].iloc[-1] == pytest.approx(80.123 - 81.604, abs=0.001)


def test_export_session_keeps_existing_files_and_sorts_fastest_first(tmp_path, monkeypatch):
    laps = pd.DataFrame({"driver_number": [1, 1, 16], "lap_number": [2, 3, 2],
                         "lap_duration": [82.0, 81.5, 81.9], "is_pit_out_lap": [False] * 3,
                         "date_start": [START] * 3})
    drivers = pd.DataFrame({"driver_number": [1, 16], "name_acronym": ["VER", "LEC"],
                            "first_name": ["Max", "Charles"], "last_name": ["Verstappen", "Leclerc"],
                            "team_name": ["Red Bull Racing", "Ferrari"], "team_colour": ["3671C6", None]})
    requested = []

    def fake_get(endpoint, params):
        requested.append((endpoint, params.get("driver_number")))
        return {"drivers": drivers, "laps": laps, "pit": pd.DataFrame(),
                "car_data": fake_car(250, 82.0), "location": fake_loc()}[endpoint]

    monkeypatch.setattr(site.openf1, "get", fake_get)
    (tmp_path / "9590").mkdir()
    (tmp_path / "9590" / "VER.json").write_text("{}")  # already exported

    entries = site.export_session({"session_key": 9590}, root=tmp_path)

    assert ("car_data", 1) not in requested and ("car_data", 16) in requested
    assert json.loads((tmp_path / "9590" / "LEC.json").read_text())["lapTime"] == 81.9
    assert [(e["code"], e["lapTime"], e["lap"], e["color"]) for e in entries] == [
        ("VER", 81.5, 3, "#3671C6"), ("LEC", 81.9, 2, "#888888")]


def test_export_session_skips_a_session_without_laps(tmp_path, monkeypatch):
    drivers = pd.DataFrame({"driver_number": [1], "name_acronym": ["VER"]})
    monkeypatch.setattr(site.openf1, "get", lambda endpoint, params: {"drivers": drivers}.get(endpoint, pd.DataFrame()))

    assert site.export_session({"session_key": 9900}, root=tmp_path) == []
    assert not any(tmp_path.iterdir())  # no folder or files written
