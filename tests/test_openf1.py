import numpy as np
import pandas as pd
import pytest

from f1analyzer import openf1
from f1analyzer.analysis import clean_laps, gap_along_lap


def test_add_distance_integrates_speed():
    tel = pd.DataFrame({"Time": pd.to_timedelta(np.arange(11), unit="s"), "Speed": 36.0})
    assert openf1.add_distance(tel)["Distance"].iloc[-1] == pytest.approx(100)  # 10 m/s for 10 s


def fake_car(start, speed_kmh, duration):
    # samples ~3.7 Hz, starting and ending a little inside the lap like real OpenF1 data
    t = np.arange(0.1, duration - 0.1, 0.27)
    return pd.DataFrame({"date": [(pd.Timestamp(start) + pd.Timedelta(seconds=s)).isoformat() for s in t],
                         "speed": speed_kmh, "throttle": 100})


def test_matched_lengths_end_gap_equals_lap_time_difference():
    start = "2024-09-01T13:30:00+00:00"
    tel_a = openf1.lap_telemetry(fake_car(start, 250, 80.0), start, 80.0)
    tel_b = openf1.lap_telemetry(fake_car(start, 262, 81.0), start, 81.0)
    assert tel_a["Distance"].iloc[-1] != pytest.approx(tel_b["Distance"].iloc[-1])  # lengths differ

    gap = gap_along_lap(*openf1.match_lengths(tel_a, tel_b))
    assert gap["Gap"].iloc[-1] == pytest.approx(80.0 - 81.0)


def test_lap_window_covers_the_lap():
    lap = pd.Series({"LapStart": "2024-09-01T13:30:00+00:00", "DriverNumber": 16,
                     "LapTime": pd.Timedelta(seconds=81.5)})
    assert openf1.lap_window({"session_key": 9590}, lap) == {
        "session_key": 9590, "driver_number": 16,
        "date>": "2024-09-01T13:30:00+00:00", "date<": "2024-09-01T13:31:21.500000+00:00"}


def test_lap_positions_in_metres_from_lap_start():
    loc = pd.DataFrame({"date": ["2024-09-01T13:30:00.500+00:00", "2024-09-01T13:30:00.250+00:00"],
                        "x": [20, 10], "y": [-40, -30], "z": [1875, 1870]})
    pos = openf1.lap_positions(loc, "2024-09-01T13:30:00+00:00")
    assert pos["t"].tolist() == [0.25, 0.5]
    assert pos[["x", "y", "z"]].values.tolist() == [[1.0, -3.0, 187.0], [2.0, -4.0, 187.5]]


def test_get_reads_cache_on_second_call(tmp_path, monkeypatch):
    calls = []

    class Resp:
        status_code = 200
        def raise_for_status(self): pass
        def json(self): return [{"session_key": 9590}]

    monkeypatch.setattr(openf1, "CACHE", tmp_path)
    monkeypatch.setattr(openf1.time, "sleep", lambda s: None)
    monkeypatch.setattr(openf1.requests, "get", lambda *a, **k: calls.append(1) or Resp())

    first = openf1.get("sessions", {"year": 2024})
    second = openf1.get("sessions", {"year": 2024})
    assert len(calls) == 1
    assert first.equals(second)


def test_network_error_exits_with_one_line(tmp_path, monkeypatch):
    def offline(*a, **k):
        raise openf1.requests.ConnectionError("Max retries exceeded\nNameResolutionError")

    monkeypatch.setattr(openf1, "CACHE", tmp_path)
    monkeypatch.setattr(openf1.time, "sleep", lambda s: None)
    monkeypatch.setattr(openf1.requests, "get", offline)

    with pytest.raises(SystemExit) as exc:
        openf1.get("sessions", {"year": 2024})
    message = exc.value.code
    assert message.startswith("OpenF1 request for sessions failed")
    assert "\n" not in message
    assert not list(tmp_path.iterdir())  # nothing cached


def test_laps_frame_marks_pit_laps_for_clean_laps():
    laps = pd.DataFrame({
        "driver_number": [1] * 5,
        "lap_number": [1, 2, 3, 4, 5],
        "lap_duration": [None, 85.0, 105.0, 104.0, 85.5],
        "date_start": [f"2024-09-01T13:3{i}:00+00:00" for i in range(5)],
        "is_pit_out_lap": [False, False, False, True, False],
    })
    pits = pd.DataFrame({"driver_number": [1], "lap_number": [3], "date": ["2024-09-01T13:33:50+00:00"]})
    drivers = pd.DataFrame({"driver_number": [1], "name_acronym": ["VER"]})

    df = openf1.laps_frame(laps, pits, drivers)
    assert df.loc[df["PitInTime"].notna(), "LapNumber"].tolist() == [3]
    assert df.loc[df["PitOutTime"].notna(), "LapNumber"].tolist() == [4]
    assert clean_laps(df)["LapNumber"].tolist() == [2, 5]
