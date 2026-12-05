"""Export one lap comparison as JSON for the 3D viewer in docs/."""
import json
from pathlib import Path

import numpy as np

from f1analyzer.analysis import gap_along_lap


def sector_winners(losses, a, b):
    """Faster driver per mini-sector, in track order: A lost time means B was faster."""
    rounded = losses.sort_values("MiniSector")["Loss"].round(3)
    return [b if loss > 0 else a if loss < 0 else "even" for loss in rounded]


def build(title, drivers, losses):
    """drivers: [(code, colour, lap_seconds, positions, tel)] for A then B; tel as matched by match_lengths."""
    centre = drivers[0][3][["x", "y"]].mean()
    floor = min(pos["z"].min() for _, _, _, pos, _ in drivers)
    out = []
    for code, colour, lap_s, pos, tel in drivers:
        out.append({
            "code": code, "color": colour, "lapTime": round(lap_s, 3),
            "t": pos["t"].round(2).tolist(),
            "x": (pos["x"] - centre["x"]).round(2).tolist(),
            "y": (pos["y"] - centre["y"]).round(2).tolist(),
            "z": (pos["z"] - floor).round(2).tolist(),
            # distance along the lap at each position sample, for the live gap readout
            "d": np.interp(pos["t"], tel["Time"].dt.total_seconds(), tel["Distance"]).round(1).tolist(),
        })
    if out[0]["color"].lower() == out[1]["color"].lower():
        out[1]["color"] = "#ffffff"  # teammates share a colour; keep the track colouring readable
    gap = gap_along_lap(drivers[0][4], drivers[1][4], step=50)
    return {"title": title, "drivers": out,
            "sectors": sector_winners(losses, drivers[0][0], drivers[1][0]),
            "gap": {"d": gap["Distance"].round(1).tolist(), "s": gap["Gap"].round(3).tolist()}}


def write(data, name, root=Path("docs")):
    """Write docs/data/<name>.json and add or replace its entry in docs/data/index.json."""
    folder = root / "data"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{name}.json"
    path.write_text(json.dumps(data, separators=(",", ":")))
    index_path = folder / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else []
    index = [e for e in index if e["file"] != path.name] + [{"file": path.name, "title": data["title"]}]
    index_path.write_text(json.dumps(index, indent=1))
    return path
