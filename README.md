# F1 Race Analyzer

## Why it exists
F1 arguments usually end at "he was just faster". This project turns that into a measurement: give it a race and two drivers, and it shows **where on the lap** one lost time to the other, from official timing and car telemetry. It's a small, end-to-end data project: API client with caching and rate limiting, data cleaning, numerical integration, plotting, and offline tests.

## What it does
For any session from 2023 onwards, it compares two drivers and saves four charts:

- **laptimes.png**: clean race laps (no lap 1, pit in/out laps or safety-car laps)
- **stints.png**: tyre strategy, one bar per stint, coloured by compound
- **speed.png**: speed along the lap for both drivers, with the running time gap underneath
- **throttle.png**: throttle along the lap

It also prints up to three mini-sectors (out of 10) where driver A lost the most time, or says plainly that A lost time nowhere.

## Install
Windows PowerShell, Python 3.12:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

No account or API key is needed. Data comes from the free [OpenF1](https://openf1.org) API.

## Usage
```powershell
.\.venv\Scripts\python.exe -m f1analyzer 2024 Monza VER LEC
```

```
VER lap 43: 81.745 s, pit stops on laps: 22, 41
LEC lap 33: 83.226 s, pit stops on laps: 15

Where VER lost time to LEC (fastest laps, worst 1 of 10 mini-sectors):
  Mini-sector  1 (0.00-0.58 km): +0.120 s
  Total gap over the lap: -1.481 s
```

![VER vs LEC speed and gap, 2024 Monza fastest race laps](docs/demo.png)

Options:
- `--session Q`: qualifying instead of the race. Also `S`, `FP1`, `FP2`, `FP3`, or any OpenF1 session name such as `"Sprint Shootout"`.
- `--lap 30`: compare lap 30 for both drivers instead of their fastest laps.

The race can be a location, country or circuit name (`Monza`, `Italy`). Charts go to `out/<year>_<race>_<session>_<A>_<B>/`.

Downloads are cached in `cache/openf1/` and never refreshed. If a recent race isn't found, or a session was fetched while it was still running, delete that folder and run again.

**Measured:** a first run makes 7 API requests and takes 14.7 s; every repeat run reads the disk cache and takes 1.6 s.

## 3D lap viewer
A web page (`docs/`) replays both laps at once on a 3D track. Each car is a dot in team colours labelled with its 3-letter code. The track is coloured by who was faster in each of 25 mini-sectors, and a live readout shows who is ahead and by how much.

Controls:
- the mouse: middle-drag rotates, left or right-drag pans, the wheel zooms
- playback: play/pause, restart, speed 0.25x–2x, and a timeline slider
- the camera can follow either car
- a height toggle (1x / 5x) makes elevation changes visible

Export a comparison, which adds it to the page's dropdown:

```powershell
.\.venv\Scripts\python.exe -m f1analyzer 2024 Monza VER LEC --export
```

This writes `docs/data/<name>.json` (about 22 KB) and updates `docs/data/index.json`.

To view it locally:

```powershell
.\.venv\Scripts\python.exe -m http.server 8000 -d docs
```

Then open http://localhost:8000. To publish on GitHub Pages, push and go to Settings → Pages → Deploy from a branch → `main` / `/docs`.

Car positions come from OpenF1 `/location` (x, y and height, about 4 samples per second). The page draws them along smooth curves so the replay runs at full frame rate.

## How it works
1. **Download** (`f1analyzer/openf1.py`): OpenF1 allows 30 requests a minute and 3 a second, so requests are spaced 2.1 s apart, with a retry after a "too many requests" answer. Each response is saved to `cache/openf1/` and reused, and only successful downloads are saved.
2. **Distance**: OpenF1 car data has speed and time but no position along the lap, so distance is speed integrated over time. Each lap is padded to run from 0 s to its official lap time. Both laps are then rescaled to the same length, so the final gap equals the real lap-time difference.
3. **Gap** (`f1analyzer/analysis.py`): both laps' elapsed time is placed on a shared 10 m distance grid. Time A minus time B at each point is the running gap. Splitting the lap into 10 equal parts gives the time lost in each part.
4. **Clean laps**: drops lap 1, pit in/out laps, and laps slower than 107% of the driver's median.

Limits: telemetry has about 4 samples per second, so traces are coarser than broadcast data. The 107% rule only approximates safety-car laps.

## Tests
```powershell
.\.venv\Scripts\python.exe -m pytest
```
18 offline tests in under a second, with no network:
- the gap and mini-sector maths
- clean-lap filtering
- distance from speed
- the end gap equals the lap-time difference
- cache reuse
- pit-lap marking
- network-error message
- fastest-lap picking
- session lookup
- the printed answer
- the viewer export: positions in metres, sector winners, teammate colours, the dropdown index
