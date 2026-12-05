import json

import numpy as np
import pandas as pd

from f1analyzer import viewer


def test_sector_winners_in_track_order():
    losses = pd.DataFrame({"MiniSector": [3, 1, 2], "Loss": [0.2, -0.1, 0.0003]})
    assert viewer.sector_winners(losses, "VER", "LEC") == ["VER", "even", "LEC"]


def fake_driver(code, colour, seconds):
    t = np.linspace(0, seconds, 5)
    pos = pd.DataFrame({"t": t, "x": [0, 10, 20, 10, 0.0], "y": [0, 5, 0, -5, 0.0], "z": [100, 101, 102, 101, 100.0]})
    tel = pd.DataFrame({"Time": pd.to_timedelta(t, unit="s"), "Distance": np.linspace(0, 1000, 5)})
    return code, colour, seconds, pos, tel


def test_build_teammates_get_distinct_colours_and_aligned_arrays():
    losses = pd.DataFrame({"MiniSector": [1, 2], "Loss": [0.1, -0.1]})
    data = viewer.build("test", [fake_driver("LEC", "#E8002D", 80), fake_driver("SAI", "#e8002d", 81)], losses)
    a, b = data["drivers"]
    assert b["color"] == "#ffffff"
    assert len(a["t"]) == len(a["x"]) == len(a["d"]) == 5
    assert min(a["z"]) == 0  # height measured from the lowest point
    assert data["sectors"] == ["SAI", "LEC"]


def test_write_replaces_its_index_entry(tmp_path):
    viewer.write({"title": "old"}, "2024_Monza_R_VER_LEC", root=tmp_path)
    viewer.write({"title": "other"}, "2024_Spa_R_VER_LEC", root=tmp_path)
    path = viewer.write({"title": "new"}, "2024_Monza_R_VER_LEC", root=tmp_path)

    assert json.loads(path.read_text()) == {"title": "new"}
    index = json.loads((tmp_path / "data" / "index.json").read_text())
    assert index == [{"file": "2024_Spa_R_VER_LEC.json", "title": "other"},
                     {"file": "2024_Monza_R_VER_LEC.json", "title": "new"}]
