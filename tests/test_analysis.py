import numpy as np
import pandas as pd
import pytest

from f1analyzer.analysis import clean_laps, gap_along_lap, mini_sector_losses


def telemetry(dist, seconds):
    return pd.DataFrame({"Distance": dist, "Time": pd.to_timedelta(seconds, unit="s")})


DIST = np.linspace(0, 1000, 201)
BASE = DIST / 50  # 50 m/s, 20 s lap


def test_identical_laps_have_zero_gap():
    gap = gap_along_lap(telemetry(DIST, BASE), telemetry(DIST, BASE))
    assert np.allclose(gap["Gap"], 0)
    assert np.allclose(mini_sector_losses(gap)["Loss"], 0)


def test_loss_lands_in_the_right_mini_sector():
    # B gains 0.5 s spread over 300-400 m, i.e. mini-sector 4 of 10
    faster_b = BASE - 0.5 * np.clip((DIST - 300) / 100, 0, 1)
    gap = gap_along_lap(telemetry(DIST, BASE), telemetry(DIST, faster_b))
    losses = mini_sector_losses(gap)

    assert losses.loc[0, "MiniSector"] == 4
    assert losses.loc[0, "Loss"] == pytest.approx(0.5)
    assert np.allclose(losses.loc[1:, "Loss"], 0)
    assert losses["Loss"].sum() == pytest.approx(gap["Gap"].iloc[-1])


def test_clean_laps_drops_lap1_pit_and_slow_laps():
    nat = pd.NaT
    t = pd.Timedelta
    laps = pd.DataFrame({
        "Driver": ["VER"] * 6,
        "LapNumber": [1, 2, 3, 4, 5, 6],
        "LapTime": [t(seconds=s) for s in (95, 82, 83, 82, 120, 84)],
        "PitInTime": [nat, nat, t(minutes=50), nat, nat, nat],
        "PitOutTime": [nat, nat, nat, t(minutes=51), nat, nat],
    })
    assert clean_laps(laps)["LapNumber"].tolist() == [2, 6]
