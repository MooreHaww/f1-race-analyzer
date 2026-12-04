"""Pure lap and telemetry math. No FastF1 import, so it tests offline."""
import numpy as np
import pandas as pd


def clean_laps(laps):
    """Keep representative racing laps: no lap 1, no pit in/out laps, no missing times."""
    laps = laps[(laps["LapNumber"] > 1) & laps["LapTime"].notna()
                & laps["PitInTime"].isna() & laps["PitOutTime"].isna()]
    # shortcut: 107% of the driver's median approximates SC/VSC laps, switch to TrackStatus if it misfires
    median = laps.groupby("Driver")["LapTime"].transform("median")
    return laps[laps["LapTime"] <= median * 1.07]


def gap_along_lap(tel_a, tel_b, step=10):
    """Gap A minus B in seconds along the lap (positive = A behind), on a shared distance grid."""
    end = min(tel_a["Distance"].max(), tel_b["Distance"].max())
    dist = np.append(np.arange(0, end, step), end)
    t_a = np.interp(dist, tel_a["Distance"], tel_a["Time"].dt.total_seconds())
    t_b = np.interp(dist, tel_b["Distance"], tel_b["Time"].dt.total_seconds())
    return pd.DataFrame({"Distance": dist, "Gap": t_a - t_b})


def mini_sector_losses(gap_df, n=10):
    """Time A lost to B in each of n equal-distance mini-sectors, worst first."""
    edges = np.linspace(0, gap_df["Distance"].iloc[-1], n + 1)
    gap_at = np.interp(edges, gap_df["Distance"], gap_df["Gap"])
    return pd.DataFrame({
        "MiniSector": np.arange(1, n + 1),
        "Start": edges[:-1],
        "End": edges[1:],
        "Loss": np.diff(gap_at),
    }).sort_values("Loss", ascending=False, ignore_index=True)
