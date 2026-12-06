# F1 Race Analyzer

![2024 Monza race: VER, HAM, LEC and NOR mid-lap, road edges coloured by the fastest driver per mini-sector](docs/screenshots/overview.jpg)

**[Live demo](https://moorehaww.github.io/f1-race-analyzer/)**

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
A static web page (`docs/`) replays 2 to 5 drivers' fastest laps together on a 3D track. It covers Race and Qualifying sessions from 2023 to 2026 (through Abu Dhabi qualifying): 183 sessions, 45.1 MB. Missing sessions are ones OpenF1 has no lap data for. Visitors pick a season, Race or Qualifying and a race from dropdowns, then add and remove drivers in the results panel. One driver is the **reference** (a radio button in the table) that every gap is measured against. It opens on 2024 Monza, Race, VER vs LEC, with VER as the reference.

<p>
  <img src="docs/screenshots/sector-highlight.jpg" width="49%" alt="Clicking a lost-time row highlights mini-sector 4 on the road, where NOR lost 0.752 s to VER">
  <img src="docs/screenshots/chase-cam.jpg" width="49%" alt="Chase camera behind NOR with VER, HAM and LEC just ahead">
</p>
<p>
  <img src="docs/screenshots/silverstone-pack.jpg" width="49%" alt="2025 Silverstone race: PIA leads HAM, ALB and ALO through a corner">
  <img src="docs/screenshots/monaco-light.jpg" width="49%" alt="Light mode: 2023 Monaco race, HAM, LEC, GAS and PER">
</p>
<p align="center"><img src="docs/screenshots/phone.jpg" width="260" alt="Phone layout: track on top, verdict and live gaps below"></p>

- **The road** is 15 m wide at real scale, built around the reference driver's racing line, with a chequered start/finish line. Its edges are coloured by the fastest selected driver in each of 25 mini-sectors (grey where tied). Zoomed out, small dots mark the mini-sector boundaries and every fifth sector is numbered; clicking a mini-sector in the results highlights it on the road and glides the camera there.
- **The cars** are low-poly F1 shapes at real size (5.6 × 2 m) in team colours, with 3-letter labels. Each drives its own line, kept between the road edges, and faces where it is going. Teammates share their team colour, so only the label tells them apart.
- **Results** are shown as text too:
  - a table with each driver's lap time, gap over the lap to the reference, and how many mini-sectors they were fastest in
  - per driver, the 3 mini-sectors where they and the reference each lost the most
  - a live tower during the replay: running order and each driver's gap to the reference
- **Controls:** play/pause (or Space), restart, speed ¼x–2x, a timeline, a camera dropdown to follow any car, a top view, and a 5x height toggle that makes elevation visible. Mouse: drag pans, middle-drag, right-drag or Shift-drag rotates, the wheel zooms. Arrow keys pan the focused view. Touch: one finger pans, two fingers zoom and rotate.

The comparison runs in the browser (`docs/compare.js`), ported line for line from the Python code. Each driver is compared with the reference as a pair, exactly as `python -m f1analyzer <year> <race> REF OTHER` does. For 2024 Monza with VER as the reference, LEC shows +1.481 s (Python's −1.481 s for VER minus LEC), and all 25 mini-sector losses match Python's to within 0.0001 s. With SAI and NOR added, their gaps and fastest mini-sectors also match Python.

**Smooth motion.** OpenF1 position timestamps jitter. On 2024 Monza, samples are 0.02–0.98 s apart, so moving the cars from sample to sample implied speeds of 165–535 km/h on a straight driven at about 325 km/h, and the cars stuttered. The page therefore uses positions only for the track shape. Each car moves by its distance along the lap, from the speed telemetry, which never goes backwards and matches the recorded speed to within 0.2 km/h.

### Export the data
Each driver's fastest lap is one file, `docs/data/<session_key>/<CODE>.json` (about 11.5 KB), listed in `docs/data/index.json`:

```powershell
.\.venv\Scripts\python.exe -m f1analyzer.site 2023 2024 2025 2026
```

**Measured:** one session (about 43 requests at the API's rate limit) takes 72–78 s and writes about 230 KB. The data published now, 2023 to 2026 through Abu Dhabi qualifying, is 183 sessions, 3,688 files and 45.1 MB. Existing files are skipped and the index is saved after every session, so a stopped export picks up where it left off.

To view it locally:

```powershell
.\.venv\Scripts\python.exe -m http.server 8000 -d docs
```

Then open http://localhost:8000. To publish on GitHub Pages, push and go to Settings → Pages → Deploy from a branch → `main` / `/docs`.

## How it works
1. **Download** (`f1analyzer/openf1.py`): OpenF1 allows 30 requests a minute and 3 a second, so requests are spaced 2.1 s apart, with a retry after a "too many requests" answer. Each response is saved to `cache/openf1/` and reused, and only successful downloads are saved.
2. **Distance**: OpenF1 car data has speed and time but no position along the lap, so distance is speed integrated over time. Each lap is padded to run from 0 s to its official lap time. Both laps are then rescaled to the same length, so the final gap equals the real lap-time difference.
3. **Gap** (`f1analyzer/analysis.py`): both laps' elapsed time is placed on a shared 10 m distance grid. Time A minus time B at each point is the running gap. Splitting the lap into 10 equal parts gives the time lost in each part.
4. **Clean laps**: drops lap 1, pit in/out laps, and laps slower than 107% of the driver's median.
5. **Same numbers in the browser** (`docs/compare.js`): the 3D viewer runs steps 2 and 3 again in JavaScript, ported line for line. For 2024 Monza, VER vs LEC, both give a gap of −1.481 s over the lap, and all 25 mini-sector losses agree to within 0.0001 s.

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
- the telemetry time window for one lap
- the site export: rounded files still give the lap-time difference, existing files are kept, drivers sorted fastest first
