"""OpenF1 data (2023 onwards, no account), shaped into the frames analysis.py expects."""
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import requests

API = "https://api.openf1.org/v1"
CACHE = Path("cache") / "openf1"
MIN_GAP_S = 2.1  # stays under both limits: 30 requests/minute and 3/second
_last_request = 0.0


def get(endpoint, params):
    """One OpenF1 endpoint as a DataFrame, read from the disk cache when possible."""
    global _last_request
    key = hashlib.sha1(json.dumps(params, sort_keys=True).encode()).hexdigest()[:16]
    path = CACHE / f"{endpoint}_{key}.json"
    if path.exists():
        return pd.DataFrame(json.loads(path.read_text()))
    try:
        for _ in range(4):
            time.sleep(max(0.0, _last_request + MIN_GAP_S - time.monotonic()))
            _last_request = time.monotonic()
            resp = requests.get(f"{API}/{endpoint}", params=params, timeout=30)
            if resp.status_code != 429:
                break
            time.sleep(10)
        if resp.status_code == 404:  # OpenF1 answers 404 when nothing matches; not cached
            return pd.DataFrame()
        resp.raise_for_status()  # also raises if still rate-limited after the retries
        data = resp.json()
    except requests.RequestException as e:
        sys.exit(f"OpenF1 request for {endpoint} failed: {' '.join(str(e).split())}")
    if data:  # an empty answer may just be data not published yet, so ask again next time
        CACHE.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data))  # written only after a successful download
    return pd.DataFrame(data)


def lap_window(key, lap):
    """car_data/location filter for one laps_frame row: that driver, from lap start to lap end."""
    start = pd.Timestamp(lap["LapStart"])
    # requests adds the "=", so these become date>=start and date<=end
    return {**key, "driver_number": int(lap["DriverNumber"]),
            "date>": start.isoformat(), "date<": (start + lap["LapTime"]).isoformat()}


def add_distance(tel):
    """Distance in metres along the lap, from Speed (km/h) integrated over Time."""
    v = tel["Speed"].to_numpy() / 3.6
    t = tel["Time"].dt.total_seconds().to_numpy()
    return tel.assign(Distance=np.concatenate([[0.0], np.cumsum(np.diff(t) * (v[1:] + v[:-1]) / 2)]))


def lap_telemetry(car, lap_start, lap_duration):
    """Car data for one lap with Time from the lap start, padded to run from 0 s to the lap duration."""
    t = (pd.to_datetime(car["date"], format="ISO8601") - pd.Timestamp(lap_start)).dt.total_seconds()
    tel = pd.DataFrame({"t": t, "Speed": car["speed"], "Throttle": car["throttle"]}).sort_values("t")
    # samples start and stop a fraction of a second inside the lap; pad so the end time is the real lap time
    tel = pd.concat([tel.iloc[[0]].assign(t=0.0), tel, tel.iloc[[-1]].assign(t=lap_duration)],
                    ignore_index=True)
    tel["Time"] = pd.to_timedelta(tel.pop("t"), unit="s")
    return add_distance(tel)


def lap_positions(loc, lap_start):
    """OpenF1 location rows for one lap as t (s from lap start) and x, y, z in metres (OpenF1 uses decimetres)."""
    t = (pd.to_datetime(loc["date"], format="ISO8601") - pd.Timestamp(lap_start)).dt.total_seconds()
    return pd.DataFrame({"t": t, "x": loc["x"] / 10, "y": loc["y"] / 10, "z": loc["z"] / 10}).sort_values(
        "t", ignore_index=True)


def match_lengths(tel_a, tel_b):
    """Rescale both laps' Distance to the longer integrated length, so the laps end together."""
    total = max(tel_a["Distance"].iloc[-1], tel_b["Distance"].iloc[-1])
    return tuple(t.assign(Distance=t["Distance"] * total / t["Distance"].iloc[-1]) for t in (tel_a, tel_b))


def laps_frame(laps, pits, drivers):
    """OpenF1 laps as Driver, LapNumber, LapTime, PitInTime, PitOutTime (+ DriverNumber, LapStart)."""
    if pits.empty:
        pits = pd.DataFrame(columns=["driver_number", "lap_number", "date"])
    df = pd.DataFrame({
        "Driver": laps["driver_number"].map(dict(zip(drivers["driver_number"], drivers["name_acronym"]))),
        "DriverNumber": laps["driver_number"],
        "LapNumber": laps["lap_number"],
        "LapTime": pd.to_timedelta(laps["lap_duration"], unit="s"),
        "LapStart": laps["date_start"],
        "PitOutTime": laps["date_start"].where(laps["is_pit_out_lap"].fillna(False).astype(bool)),
    })
    pit_in = pits[["driver_number", "lap_number", "date"]].rename(
        columns={"driver_number": "DriverNumber", "lap_number": "LapNumber", "date": "PitInTime"})
    return df.merge(pit_in, on=["DriverNumber", "LapNumber"], how="left")
