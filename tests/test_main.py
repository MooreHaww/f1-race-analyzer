import pandas as pd
import pytest

from f1analyzer import __main__ as cli


def test_pick_lap_takes_fastest_timed_lap_or_the_asked_one():
    laps = pd.DataFrame({"LapNumber": [1, 2, 3, 4],
                         "LapTime": pd.to_timedelta([None, 84.0, 82.5, 83.0], unit="s")})
    assert cli.pick_lap(laps, None)["LapNumber"] == 3
    assert cli.pick_lap(laps, 4)["LapNumber"] == 4
    assert cli.pick_lap(laps, 99) is None


def losses(*values):
    return pd.DataFrame({"MiniSector": range(1, len(values) + 1), "Start": 0.0, "End": 500.0,
                         "Loss": values}).sort_values("Loss", ascending=False)


def test_where_lost_lists_only_real_losses():
    lines = cli.where_lost(losses(0.12, -0.03, 0.0002, 0.05), "VER", "LEC", "fastest laps")
    assert "worst 2 of 10" in lines[0]
    assert [line.split()[1] for line in lines[1:]] == ["1", "4"]  # 0.0002 s rounds to 0.000


def test_where_lost_says_so_when_nothing_lost():
    assert cli.where_lost(losses(-0.1, -0.2), "VER", "LEC", "lap 30") == [
        "VER lost no time to LEC in any of the 10 mini-sectors (lap 30)."]


SESSIONS = pd.DataFrame({
    "session_key": [1, 2, 3, 4],
    "session_name": ["Race", "Qualifying", "Race", "Race"],
    "location": ["Monza", "Monza", "Austin", "Miami"],
    "country_name": ["Italy", "Italy", "United States", "United States"],
    "circuit_short_name": ["Monza", "Monza", "Austin", "Miami"],
})


@pytest.fixture(autouse=True)
def fake_sessions(monkeypatch):
    monkeypatch.setattr(cli.openf1, "get", lambda endpoint, params: SESSIONS)


def test_find_session_matches_race_and_session_name():
    assert cli.find_session(2024, "monza", "R")["session_key"] == 1
    assert cli.find_session(2024, "Italy", "Q")["session_key"] == 2


@pytest.mark.parametrize("race", ["Atlantis", "United States"])
def test_find_session_exits_on_no_or_several_matches(race):
    with pytest.raises(SystemExit):
        cli.find_session(2024, race, "R")
