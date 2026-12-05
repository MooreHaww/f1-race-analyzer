"""Export every driver's fastest Race and Qualifying lap for the 3D viewer: python -m f1analyzer.site 2024"""
import argparse
import json
import time
from pathlib import Path

import pandas as pd

from f1analyzer import openf1
from f1analyzer.__main__ import pick_lap

SESSIONS = {"Race": "R", "Qualifying": "Q"}
ROOT = Path("docs") / "data"


def lap_file(lap_time, tel, pos):
    """One lap for the viewer: the telemetry Python's gap is computed from, plus positions for the track shape."""
    return {
        "lapTime": round(lap_time, 3),
        "t": tel["Time"].dt.total_seconds().round(3).tolist(),
        "d": tel["Distance"].round(2).tolist(),
        "v": tel["Speed"].round().astype(int).tolist(),
        "x": pos["x"].round(1).tolist(),
        "y": pos["y"].round(1).tolist(),
        "z": pos["z"].round(1).tolist(),
    }


def export_session(session, root=ROOT):
    """Write <root>/<session_key>/<CODE>.json per driver (existing files are kept) and return the drivers, fastest first."""
    key = {"session_key": int(session["session_key"])}
    drivers = openf1.get("drivers", key)
    laps = openf1.get("laps", key) if not drivers.empty else drivers
    if laps.empty:
        return []
    laps = openf1.laps_frame(laps, openf1.get("pit", key), drivers)
    folder = root / str(key["session_key"])
    entries = []
    for d in drivers.drop_duplicates("name_acronym").to_dict("records"):
        code = d["name_acronym"]
        lap = pick_lap(laps[laps["Driver"] == code], None)
        if lap is None:
            continue
        seconds = lap["LapTime"].total_seconds()
        path = folder / f"{code}.json"
        if not path.exists():
            car = openf1.get("car_data", openf1.lap_window(key, lap))
            loc = openf1.get("location", openf1.lap_window(key, lap))
            if car.empty or loc.empty:
                print(f"  skipped {code}: no {'telemetry' if car.empty else 'position data'}")
                continue
            start = pd.Timestamp(lap["LapStart"])
            data = lap_file(seconds, openf1.lap_telemetry(car, start, seconds), openf1.lap_positions(loc, start))
            folder.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data, separators=(",", ":")))
        name = " ".join(filter(None, [d.get("first_name"), d.get("last_name")])) or d.get("full_name") or code
        colour = d.get("team_colour")
        entries.append({"code": code, "name": name, "team": d.get("team_name") or "",
                        "color": f"#{colour}" if isinstance(colour, str) else "#888888",
                        "lapTime": round(seconds, 3), "lap": int(lap["LapNumber"])})
    return sorted(entries, key=lambda e: e["lapTime"])


def main():
    parser = argparse.ArgumentParser(description="Export fastest laps for the 3D viewer in docs/data/.")
    parser.add_argument("years", type=int, nargs="+", help="seasons, 2023 onwards")
    args = parser.parse_args()
    index_path = ROOT / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else []
    for year in args.years:
        sessions = openf1.get("sessions", {"year": year})
        if sessions.empty:
            print(f"{year}: no sessions on OpenF1")
            continue
        chosen = sessions[sessions["session_name"].isin(list(SESSIONS))].sort_values("date_start")
        for s in chosen.to_dict("records"):
            started = time.monotonic()
            drivers = export_session(s)
            index = [e for e in index if e["key"] != s["session_key"]]
            if drivers:
                index.append({"key": int(s["session_key"]), "year": year, "name": s["location"],
                              "country": s["country_name"], "session": SESSIONS[s["session_name"]],
                              "date": s["date_start"][:10], "drivers": drivers})
            index.sort(key=lambda e: (e["date"], e["session"] == "R"))
            ROOT.mkdir(parents=True, exist_ok=True)
            index_path.write_text(json.dumps(index, separators=(",", ":")))  # after every session, so a stop loses little
            print(f"{year} {s['location']} {s['session_name']}: " + (
                f"{len(drivers)} drivers, {time.monotonic() - started:.0f} s" if drivers else "skipped, no lap data"))


if __name__ == "__main__":
    main()
