"""Compare two drivers in one F1 session: python -m f1analyzer 2024 Monza VER LEC"""
import argparse
import sys
from pathlib import Path

import matplotlib.pyplot as plt
import pandas as pd

from f1analyzer import openf1, viewer
from f1analyzer.analysis import clean_laps, gap_along_lap, mini_sector_losses

SESSIONS = {"R": "Race", "Q": "Qualifying", "S": "Sprint",
            "FP1": "Practice 1", "FP2": "Practice 2", "FP3": "Practice 3"}
COMPOUNDS = {"SOFT": "#da291c", "MEDIUM": "#ffd12e", "HARD": "#f0f0ec",
             "INTERMEDIATE": "#43b02a", "WET": "#0067ad"}


def pick_lap(driver_laps, lap_number):
    if lap_number is None:
        timed = driver_laps[driver_laps["LapTime"].notna()]
        return None if timed.empty else timed.loc[timed["LapTime"].idxmin()]
    match = driver_laps[driver_laps["LapNumber"] == lap_number]
    return None if match.empty else match.iloc[0]


def where_lost(losses, a, b, which):
    """Printed answer: up to 3 mini-sectors where A lost time (as shown to 3 decimals), worst first."""
    lost = losses[losses["Loss"].round(3) > 0].head(3)
    if lost.empty:
        return [f"{a} lost no time to {b} in any of the 10 mini-sectors ({which})."]
    return [f"Where {a} lost time to {b} ({which}, worst {len(lost)} of 10 mini-sectors):"] + [
        f"  Mini-sector {s.MiniSector:2d} ({s.Start / 1000:.2f}-{s.End / 1000:.2f} km): {s.Loss:+.3f} s"
        for s in lost.itertuples()]


def find_session(year, race, session):
    name = SESSIONS.get(session.upper(), session).lower()
    sessions = openf1.get("sessions", {"year": year})
    if sessions.empty:
        sys.exit(f"OpenF1 has no sessions for {year}.")
    places = sessions[["location", "country_name", "circuit_short_name"]].apply(lambda c: c.str.lower())
    match = sessions[(places == race.lower()).any(axis=1) & (sessions["session_name"].str.lower() == name)]
    if len(match) != 1:
        # shortcut: the sessions list for a year is cached, so a race added later needs cache/openf1 deleted
        found = "several races" if len(match) else "no race"
        sys.exit(f"{found.capitalize()} matched '{race}' / '{name}' in {year}. "
                 f"Locations: {', '.join(sessions['location'].unique())}")
    return match.iloc[0]


def main():
    parser = argparse.ArgumentParser(description="Where did driver A lose time to driver B?")
    parser.add_argument("year", type=int)
    parser.add_argument("race", help="location, country or circuit, e.g. Monza")
    parser.add_argument("driver_a", help="three-letter code, e.g. VER")
    parser.add_argument("driver_b")
    parser.add_argument("--session", default="R",
                        help="R, Q, S, FP1, FP2, FP3 or an OpenF1 session name (default R)")
    parser.add_argument("--lap", type=int, help="compare this lap number instead of fastest laps")
    parser.add_argument("--export", action="store_true", help="also export the laps for the 3D viewer in docs/")
    args = parser.parse_args()
    a, b = args.driver_a.upper(), args.driver_b.upper()
    if args.year < 2023:
        sys.exit("OpenF1 has data from 2023 onwards.")

    session = find_session(args.year, args.race, args.session)
    key = {"session_key": int(session["session_key"])}
    where = f"{args.year} {session['location']} {session['session_name']}"
    drivers = openf1.get("drivers", key)
    all_laps = openf1.laps_frame(openf1.get("laps", key), openf1.get("pit", key), drivers)
    stints = openf1.get("stints", key)

    laps, lap, tel, color, window = {}, {}, {}, {}, {}
    for d in (a, b):
        laps[d] = all_laps[all_laps["Driver"] == d]
        if laps[d].empty:
            sys.exit(f"No laps for {d} in {where}. Check the driver code.")
        lap[d] = pick_lap(laps[d], args.lap)
        if lap[d] is None or pd.isna(lap[d]["LapTime"]):
            sys.exit(f"No {'timed lap ' + str(args.lap) if args.lap else 'timed lap'} for {d} in {where}.")
        start = pd.Timestamp(lap[d]["LapStart"])
        duration = lap[d]["LapTime"].total_seconds()
        window[d] = {**key, "driver_number": int(lap[d]["DriverNumber"]),
                     # requests adds the "=", so these become date>=start and date<=end
                     "date>": start.isoformat(), "date<": (start + lap[d]["LapTime"]).isoformat()}
        car = openf1.get("car_data", window[d])
        if car.empty:
            sys.exit(f"No telemetry for {d} lap {lap[d]['LapNumber']}.")
        tel[d] = openf1.lap_telemetry(car, start, duration)
        team = drivers.loc[drivers["name_acronym"] == d, "team_colour"].iloc[0]
        color[d] = f"#{team}" if isinstance(team, str) else "grey"
    tel[a], tel[b] = openf1.match_lengths(tel[a], tel[b])

    style = {a: "-", b: "--"}  # teammates share a colour, so the line style tells them apart
    out = Path("out") / f"{args.year}_{args.race.replace(' ', '_')}_{args.session}_{a}_{b}{f'_lap{args.lap}' if args.lap else ''}"
    out.mkdir(parents=True, exist_ok=True)

    fig, ax = plt.subplots(figsize=(10, 5))
    for d in (a, b):
        seconds = clean_laps(laps[d]).set_index("LapNumber")["LapTime"].dt.total_seconds()
        # removed laps become NaN, so matplotlib breaks the line there instead of bridging the gap
        seconds = seconds.reindex(range(1, laps[d]["LapNumber"].max() + 1))
        ax.plot(seconds.index, seconds.values, style[d], marker="o", ms=3, color=color[d], label=d)
    ax.set(title=f"Lap times (clean laps), {where}", xlabel="Lap", ylabel="Lap time (s)")
    ax.legend()
    fig.savefig(out / "laptimes.png", dpi=150, bbox_inches="tight")

    fig, ax = plt.subplots(figsize=(10, 2.5))
    for d in (b, a):  # a ends up on top
        number = laps[d]["DriverNumber"].iloc[0]
        for s in stints[stints["driver_number"] == number].itertuples():
            compound = s.compound if isinstance(s.compound, str) else "?"
            width = s.lap_end - s.lap_start + 1
            ax.barh(d, width, left=s.lap_start - 1, edgecolor="black", color=COMPOUNDS.get(compound, "grey"))
            ax.text(s.lap_start - 1 + width / 2, d, compound[0], ha="center", va="center")
    ax.set(title=f"Tyre stints, {where}", xlabel="Lap")
    fig.savefig(out / "stints.png", dpi=150, bbox_inches="tight")

    gap = gap_along_lap(tel[a], tel[b])
    which = f"lap {args.lap}" if args.lap else "fastest laps"
    fig, (ax, ax_gap) = plt.subplots(2, 1, figsize=(10, 6), sharex=True, height_ratios=[3, 1])
    for d in (a, b):
        ax.plot(tel[d]["Distance"], tel[d]["Speed"], style[d], color=color[d], label=d)
    ax.set(title=f"Speed, {which}, {where}", ylabel="Speed (km/h)")
    ax.legend()
    ax_gap.plot(gap["Distance"], gap["Gap"], color=color[a])
    ax_gap.axhline(0, color="grey", lw=0.8)
    ax_gap.set(xlabel="Distance (m)", ylabel=f"{a} gap (s)\nup = behind")
    fig.savefig(out / "speed.png", dpi=150, bbox_inches="tight")

    fig, ax = plt.subplots(figsize=(10, 4))
    for d in (a, b):
        ax.plot(tel[d]["Distance"], tel[d]["Throttle"], style[d], color=color[d], label=d)
    ax.set(title=f"Throttle, {which}, {where}", xlabel="Distance (m)", ylabel="Throttle (%)")
    ax.legend()
    fig.savefig(out / "throttle.png", dpi=150, bbox_inches="tight")

    for d in (a, b):
        pit_laps = laps[d].loc[laps[d]["PitInTime"].notna(), "LapNumber"].tolist()
        print(f"{d} lap {lap[d]['LapNumber']}: {lap[d]['LapTime'].total_seconds():.3f} s, "
              f"pit stops on laps: {', '.join(map(str, pit_laps)) or 'none'}")
    print()
    print("\n".join(where_lost(mini_sector_losses(gap), a, b, which)))
    print(f"  Total gap over the lap: {gap['Gap'].iloc[-1]:+.3f} s")
    print(f"\nCharts saved to {out}")

    if args.export:
        exported = []
        for d in (a, b):
            loc = openf1.get("location", window[d])
            if loc.empty:
                sys.exit(f"No position data for {d} lap {lap[d]['LapNumber']}.")
            positions = openf1.lap_positions(loc, pd.Timestamp(lap[d]["LapStart"]))
            exported.append((d, color[d], lap[d]["LapTime"].total_seconds(), positions, tel[d]))
        data = viewer.build(f"{where}: {a} vs {b}, {which}", exported, mini_sector_losses(gap, n=25))
        print(f"Viewer data saved to {viewer.write(data, out.name)}")


if __name__ == "__main__":
    main()
