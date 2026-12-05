// The lap comparison, ported line for line from f1analyzer (openf1.match_lengths, analysis.gap_along_lap,
// analysis.mini_sector_losses) so the browser reproduces the Python numbers.

// np.interp: linear interpolation in sorted xs, clamped to the end values
export function interp(x, xs, ys) {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid; else hi = mid;
  }
  const span = xs[hi] - xs[lo];
  return span === 0 ? ys[hi] : ys[lo] + (x - xs[lo]) / span * (ys[hi] - ys[lo]);
}

// match_lengths: rescale both laps' distance to the longer integrated length, so they end together
export function matchLengths(dA, dB) {
  const total = Math.max(dA.at(-1), dB.at(-1));
  const scale = (d) => d.map((x) => x * total / d.at(-1));
  return { total, dA: scale(dA), dB: scale(dB), kA: total / dA.at(-1), kB: total / dB.at(-1) };
}

// gap_along_lap: A minus B in seconds on a shared distance grid (positive = A behind)
export function gapAlongLap(tA, dA, tB, dB, step = 10) {
  const end = Math.min(dA.at(-1), dB.at(-1));
  const d = [];
  for (let i = 0; i * step < end; i++) d.push(i * step);
  d.push(end);
  return { d, s: d.map((x) => interp(x, dA, tA) - interp(x, dB, tB)) };
}

// mini_sector_losses, in track order: time A lost to B in each of n equal-distance parts
export function miniSectorLosses(gap, n = 25) {
  const last = gap.d.at(-1);
  const at = Array.from({ length: n + 1 }, (_, i) => interp(last * i / n, gap.d, gap.s));
  return Array.from({ length: n }, (_, i) => ({
    sector: i + 1, start: last * i / n, end: last * (i + 1) / n, loss: at[i + 1] - at[i],
  }));
}

// Distance at lap time t. Speed is linear between samples, so within a step distance grows like the
// trapezoid that produced d; it is normalised to land exactly on the next sample, so it never goes back.
export function distanceAt(t, ts, ds, vs) {
  const n = ts.length;
  if (t <= ts[0]) return ds[0];
  if (t >= ts[n - 1]) return ds[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid; else hi = mid;
  }
  const dt = ts[hi] - ts[lo], tau = t - ts[lo], v0 = vs[lo], v1 = vs[hi];
  const area = (v0 + v1) * dt / 2;
  const w = area > 0 ? (v0 * tau + (v1 - v0) * tau * tau / (2 * dt)) / area : tau / dt;
  return ds[lo] + (ds[hi] - ds[lo]) * w;
}
