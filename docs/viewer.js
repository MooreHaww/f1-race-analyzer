// 3D replay of 2 to 5 drivers' fastest laps, from the per-driver files `python -m f1analyzer.site` writes.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { interp, matchLengths, gapAlongLap, miniSectorLosses, distanceAt } from './compare.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const SECTIONS = 2400, HALF = 7.5, BAND = 2, KEEP_ON_ROAD = 6.5, SECTORS = 25, MIN_DRIVERS = 2, MAX_DRIVERS = 5;
const EVEN = '#5d616c', ASPHALT = '#34363d', RIM = 0.6;
const SKY = { dark: 0x000000, light: 0xdde3ea }, GROUND = { dark: 0x000000, light: 0xc6cdd6 };
const theme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const DEFAULT = { year: '2024', session: 'R', name: 'Monza' };

const stage = $('stage');
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY[theme()]);
const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 60000);
// log depth: a 5 m car and a 5 km circuit share one depth buffer without the road flickering
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(devicePixelRatio);
const labels = new CSS2DRenderer();
labels.domElement.className = 'labels';
stage.prepend(renderer.domElement, labels.domElement);

// the label layer sits on top of the canvas, so it receives the mouse
const controls = new OrbitControls(camera, labels.domElement);
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
controls.screenSpacePanning = false; // pan across the ground, like a map
// the orbit centre is always on or above the road, so staying above it and outside a car's length keeps the
// camera from going under the ground or through the cars
controls.maxPolarAngle = THREE.MathUtils.degToRad(80);
controls.minDistance = 8;
labels.domElement.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll

scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x1a1b20, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(1, 2, 0.6);
scene.add(sun);
const world = new THREE.Group(); // road, start line and ground, rebuilt per comparison and height
scene.add(world);

// chosen: driver codes in the order added; ref: the one every gap is measured against
let chosen = ['VER', 'LEC'], ref = 'VER';
let cmp = null, road = null, cars = [], t = 0, end = 1, playing = false, follow = null, height = 1;

const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}`;
const signed = (s) => { const r = Math.round(s * 1000) / 1000; return `${r < 0 ? '−' : '+'}${Math.abs(r).toFixed(3)} s`; };
const km = (m) => (m / 1000).toFixed(2);
const sessionName = (s) => (s === 'R' ? 'Race' : 'Qualifying');

function dispose(root) {
  root.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
}

// ---- data ----
async function fetchJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
const files = new Map();
function lapFile(key, code) {
  const id = `${key}/${code}`;
  if (!files.has(id)) files.set(id, fetchJson(`data/${id}.json`).catch((e) => { files.delete(id); throw e; }));
  return files.get(id);
}

// ---- pickers: season > session > race; drivers are added and removed in the results panel ----
let index = [];
const pick = { year: $('year'), session: $('session'), race: $('race') };
const entry = () => index.find((e) => String(e.key) === pick.race.value);

function options(select, items, value) { // items: [value, text]; an unknown value falls back to the first item
  select.replaceChildren(...items.map(([v, text]) => new Option(text, v)));
  select.value = items.some(([v]) => v === value) ? value : items[0]?.[0] ?? '';
}
function refill(from, keep = { session: pick.session.value, name: entry()?.name }) {
  if (from <= 0) {
    const have = new Set(index.filter((e) => String(e.year) === pick.year.value).map((e) => e.session));
    options(pick.session, ['R', 'Q'].filter((s) => have.has(s)).map((s) => [s, sessionName(s)]), keep.session);
  }
  if (from <= 1) {
    const races = index.filter((e) => String(e.year) === pick.year.value && e.session === pick.session.value);
    options(pick.race, races.map((e) => [String(e.key), `${e.name}, ${e.country}`]),
      String(races.find((e) => e.name === keep.name)?.key));
  }
  // keep the chosen drivers that took part, topped up to 2 with the fastest others
  const codes = entry().drivers.map((d) => d.code);
  const next = chosen.filter((c) => codes.includes(c));
  for (const c of codes) if (next.length < MIN_DRIVERS && !next.includes(c)) next.push(c);
  load(next, next.includes(ref) ? ref : next[0], true);
}
pick.year.onchange = () => refill(0);
pick.session.onchange = () => refill(1);
pick.race.onchange = () => refill(2);

function status(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
  stage.setAttribute('aria-busy', String(text !== '' && !error));
}

let loading = 0;
async function load(codes, refCode, reset) { // reset: a new race, so the replay and camera start over
  const e = entry(), id = ++loading;
  if (codes.length < MIN_DRIVERS) return status('This session has only one driver with a timed lap.', true);
  status('Loading lap data…');
  let laps;
  try {
    laps = await Promise.all(codes.map((c) => lapFile(e.key, c)));
  } catch {
    if (id === loading) status('Could not load the lap data. Check your connection or pick another driver.', true);
    return; // the previous comparison stays as it was
  }
  if (id !== loading) return; // a newer choice was made while this one loaded
  chosen = codes;
  ref = refCode;
  const order = [ref, ...codes.filter((c) => c !== ref)]; // the reference first
  compare(e, order.map((c) => e.drivers.find((d) => d.code === c)), order.map((c) => laps[codes.indexOf(c)]), reset);
  status('');
}

// ---- the comparison: each driver against the reference, same method and numbers as the Python CLI ----
function compare(e, drivers, laps, reset) {
  const pairs = laps.map((lap, i) => {
    if (!i) return null;
    const m = matchLengths(laps[0].d, lap.d);
    const gap = gapAlongLap(laps[0].t, m.dA, lap.t, m.dB);
    return { total: m.total, gap, losses: miniSectorLosses(gap, SECTORS) };
  });
  // time through each mini-sector relative to the reference, in ms as shown (Python's loss, sign flipped)
  const rel = pairs.map((p) => (p ? p.losses.map((s) => -Math.round(s.loss * 1000)) : Array(SECTORS).fill(0)));
  const fastest = Array.from({ length: SECTORS }, (_, s) => {
    const times = rel.map((r) => r[s]), best = Math.min(...times);
    return times.filter((x) => x === best).length === 1 ? times.indexOf(best) : -1; // -1: a tie, grey
  });
  cmp = { e, drivers, laps, pairs, fastest, faster: fastest.map((i) => (i < 0 ? EVEN : drivers[i].color)) };

  const followed = follow?.code;
  for (const car of cars) { scene.remove(car.mesh); car.tag.element.remove(); dispose(car.mesh); }
  cars = drivers.map((d, i) => ({ code: d.code, lap: laps[i], ...carMesh(d.color, d.code) }));
  for (const car of cars) scene.add(car.mesh);
  buildWorld();

  end = Math.max(...laps.map((l) => l.t.at(-1)));
  $('time').max = end;
  options($('camera'), [['', 'Free'], ...drivers.map((d) => [d.code, d.code])], reset ? '' : followed);
  follow = cars.find((c) => c.code === $('camera').value) ?? null;
  t = reset ? 0 : Math.min(t, end);
  cars.forEach(place); // before the follow camera measures how far its car moved
  if (reset) {
    setPlaying(false);
    fitCamera();
  }
  shownTower = '';
  summary();
}

function summary() {
  const { e, drivers, pairs, fastest } = cmp;
  const R = drivers[0];
  const lost = (losses, sign) => losses.filter((s) => sign * Math.round(s.loss * 1000) > 0)
    .sort((x, y) => sign * (y.loss - x.loss)).slice(0, 3);
  const lostList = (code, list) => [
    el('h4', {}, `Where ${code} lost time`),
    list.length
      ? el('ol', { className: 'losses' }, ...list.map((s) => el('li', {},
          el('span', {}, `Mini-sector ${s.sector}, ${km(s.start)}–${km(s.end)} km`),
          el('span', { className: 'num' }, `${Math.abs(s.loss).toFixed(3)} s`))))
      : el('p', { className: 'muted' }, `${code} lost no time in any of the ${SECTORS} mini-sectors.`),
  ];
  const rows = drivers.map((d, i) => ({ d, i })).sort((a, b) => a.d.lapTime - b.d.lapTime);
  const many = drivers.length > MIN_DRIVERS;
  const remaining = e.drivers.filter((d) => !drivers.includes(d));
  const add = el('select', { id: 'add', disabled: drivers.length >= MAX_DRIVERS || !remaining.length });
  options(add, [['', drivers.length >= MAX_DRIVERS ? `${MAX_DRIVERS} drivers is the maximum` : 'Choose a driver'],
    ...remaining.map((d) => [d.code, `${d.code}  ${d.name}  ${clock(d.lapTime)}`])], '');

  $('summary').replaceChildren(
    el('h2', {}, `${e.year} ${e.name}, ${sessionName(e.session)}`),
    el('table', { className: 'drivers' },
      el('caption', { className: 'sr' }, `Fastest laps, gap over the lap to ${R.code}, and mini-sectors where each was fastest`),
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col' }, el('abbr', { title: 'Reference' }, 'Ref')),
        el('th', { scope: 'col' }, 'Driver'), el('th', { scope: 'col' }, 'Lap'),
        el('th', { scope: 'col' }, `To ${R.code}`),
        el('th', { scope: 'col' }, el('abbr', { title: `Mini-sectors fastest, of ${SECTORS}` }, 'Sect.')),
        el('th', { scope: 'col' }, el('span', { className: 'sr' }, 'Remove')))),
      el('tbody', {}, ...rows.map(({ d, i }) => el('tr', {},
        el('td', {}, el('input', { type: 'radio', name: 'ref', value: d.code, checked: !i,
          ariaLabel: `Use ${d.code} as reference` })),
        el('th', { scope: 'row' }, el('i', { className: 'chip', style: `background:${d.color}` }),
          el('abbr', { title: `${d.name}, lap ${d.lap}` }, d.code)),
        el('td', { className: 'num' }, clock(d.lapTime)),
        el('td', { className: 'num' }, i ? signed(-pairs[i].gap.s.at(-1)) : 'Ref'),
        el('td', { className: 'num' }, String(fastest.filter((w) => w === i).length)),
        el('td', {}, el('button', { type: 'button', className: 'remove', value: d.code, disabled: !many,
          ariaLabel: `Remove ${d.code}`, title: many ? `Remove ${d.code}` : `At least ${MIN_DRIVERS} drivers` },
          xIcon()))))),
    ),
    el('label', { className: 'add' }, 'Add driver', add),
    el('h3', {}, `Where time was lost against ${R.code}`),
    ...drivers.slice(1).map((d, k) => el('details', {},
      el('summary', {}, `${R.code} vs ${d.code}`),
      ...lostList(R.code, lost(pairs[k + 1].losses, 1)), ...lostList(d.code, lost(pairs[k + 1].losses, -1)))),
  );
}

function xIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  return svg;
}

// the driver table is rebuilt on every change, so its controls are handled here once
$('summary').addEventListener('change', (e) => {
  if (e.target.name === 'ref') load(chosen, e.target.value, false);
  if (e.target.id === 'add' && e.target.value) load([...chosen, e.target.value], ref, false);
});
$('summary').addEventListener('click', (e) => {
  const b = e.target.closest('button.remove');
  if (!b || b.disabled) return;
  const next = chosen.filter((c) => c !== b.value);
  load(next, next.includes(ref) ? ref : next[0], false);
});

// ---- 3D: road, start line, ground ----
function lineCurve(lap, frame) { // a driver's own racing line, in scene units, as a closed curve
  const pts = [];
  for (let i = 0; i < lap.x.length; i++) {
    const p = new THREE.Vector3(lap.x[i] - frame.cx, (lap.z[i] - frame.floor) * height, -(lap.y[i] - frame.cy));
    if (!pts.length || p.distanceTo(pts.at(-1)) > 0.5) pts.push(p);
  }
  while (pts.length > 4 && pts.at(-1).distanceTo(pts[0]) < 10) pts.pop(); // the lap ends where it starts
  const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
  curve.arcLengthDivisions = 4000;
  return curve;
}

function buildWorld() {
  dispose(world);
  world.clear();
  const a = cmp.laps[0]; // the road follows the reference driver's line
  const frame = { cx: (Math.min(...a.x) + Math.max(...a.x)) / 2, cy: (Math.min(...a.y) + Math.max(...a.y)) / 2,
                  floor: Math.min(...a.z) };
  const centre = lineCurve(a, frame);
  const P = [], T = [], N = [];
  for (let i = 0; i < SECTIONS; i++) {
    const tan = centre.getTangentAt(i / SECTIONS);
    P.push(centre.getPointAt(i / SECTIONS));
    T.push(tan);
    N.push(new THREE.Vector3(-tan.z, 0, tan.x).normalize()); // across the road, kept level
  }
  road = { P, T, N };
  cars.forEach((car) => { car.line = lineCurve(car.lap, frame); });

  // strips across the road: coloured edge band, asphalt, coloured edge band; on a light ground a thin dark
  // rim outside each band keeps pale team colours visible
  const asphalt = new THREE.Color(ASPHALT), band = new THREE.Color(), v = new THREE.Vector3();
  const strips = [[-HALF, -HALF + BAND, band], [-HALF + BAND, HALF - BAND, asphalt], [HALF - BAND, HALF, band]];
  if (theme() === 'light') strips.push([-HALF - RIM, -HALF, asphalt], [HALF, HALF + RIM, asphalt]);
  const per = strips.length * 2;
  const pos = new Float32Array(SECTIONS * per * 3), col = new Float32Array(SECTIONS * per * 3), idx = [];
  for (let i = 0; i < SECTIONS; i++) {
    band.set(cmp.faster[Math.floor(i / SECTIONS * SECTORS)]);
    const s = i * per, n = ((i + 1) % SECTIONS) * per;
    strips.forEach(([from, to, colour], k) => {
      [from, to].forEach((o, e) => {
        v.copy(P[i]).addScaledVector(N[i], o).toArray(pos, (s + k * 2 + e) * 3);
        colour.toArray(col, (s + k * 2 + e) * 3);
      });
      const j = k * 2;
      idx.push(s + j, n + j, s + j + 1, s + j + 1, n + j, n + j + 1);
    });
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  world.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9, side: THREE.DoubleSide })));

  const checks = el('canvas', { width: 15, height: 2 }); // 1 m squares across the 15 m road
  const ctx = checks.getContext('2d');
  for (let x = 0; x < 15; x++) for (let y = 0; y < 2; y++) {
    ctx.fillStyle = (x + y) % 2 ? '#111111' : '#f2f2f2';
    ctx.fillRect(x, y, 1, 1);
  }
  const texture = new THREE.CanvasTexture(checks);
  texture.magFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  const line = new THREE.Mesh(new THREE.PlaneGeometry(2 * HALF, 2).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: texture, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }));
  line.position.copy(P[0]).y += 0.03;
  line.lookAt(v.copy(line.position).add(T[0]));
  world.add(line);

  road.sphere = new THREE.Box3().setFromPoints(P).getBoundingSphere(new THREE.Sphere());
  const r = road.sphere.radius;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(r * 40, r * 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: GROUND[theme()] }));
  ground.position.set(road.sphere.center.x, Math.min(...P.map((p) => p.y)) - 1, road.sphere.center.z);
  world.add(ground);
  scene.fog = new THREE.Fog(SKY[theme()], r * 4, r * 12);
}

function fitCamera() {
  const { center, radius } = road.sphere;
  controls.target.copy(center);
  camera.position.set(center.x, center.y + radius * 1.6, center.z + radius * 1.25);
  camera.far = Math.max(60000, radius * 30);
  camera.updateProjectionMatrix();
  controls.maxDistance = radius * 8;
}

function topView() {
  if (!road) return;
  follow = null;
  $('camera').value = '';
  const { center, radius } = road.sphere;
  const half = THREE.MathUtils.degToRad(camera.fov / 2);
  const fit = Math.atan(Math.tan(half) * Math.min(1, camera.aspect)); // the narrower of the two view angles
  const dist = radius / Math.tan(fit) * 1.05;
  controls.target.copy(center);
  camera.position.set(center.x, center.y + dist, center.z + dist * 1e-3); // straight down would leave no "up"
}

// ---- cars: low-poly, real size (5.6 x 2 m), nose along +Z ----
function carMesh(colour, code) {
  const mesh = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: colour, roughness: 0.45, metalness: 0.2 });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x1b1c20, roughness: 0.7 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.9 });
  const box = (w, h, l, x, y, z, material) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), material);
    b.position.set(x, y, z);
    mesh.add(b);
  };
  box(0.9, 0.55, 3.6, 0, 0.4, -0.4, paint);    // body
  box(1.6, 0.4, 1.6, 0, 0.35, -0.6, paint);    // sidepods
  box(0.35, 0.25, 1.3, 0, 0.3, 2.05, paint);   // nose
  box(0.5, 0.25, 0.8, 0, 0.78, 0.2, carbon);   // cockpit
  box(0.35, 0.4, 0.7, 0, 0.85, -0.7, paint);   // airbox
  box(1.9, 0.06, 0.5, 0, 0.12, 2.5, carbon);   // front wing
  box(1.0, 0.06, 0.45, 0, 0.95, -2.55, paint); // rear wing
  for (const x of [-0.95, 0.95]) box(0.05, 0.25, 0.5, x, 0.2, 2.5, carbon);
  for (const x of [-0.5, 0.5]) box(0.05, 0.7, 0.5, x, 0.65, -2.55, carbon);
  const wheel = new THREE.CylinderGeometry(0.36, 0.36, 0.38, 14).rotateZ(Math.PI / 2);
  for (const z of [1.7, -1.85]) for (const x of [-0.82, 0.82]) {
    const w = new THREE.Mesh(wheel, rubber);
    w.position.set(x, 0.36, z);
    mesh.add(w);
  }
  const tag = new CSS2DObject(el('div', { className: 'tag' }, el('i', { style: `background:${colour}` }), code));
  tag.position.set(0, 2.4, 0);
  mesh.add(tag);
  return { mesh, tag };
}

const along = new THREE.Vector3(), across = new THREE.Vector3(), own = new THREE.Vector3(), aim = new THREE.Vector3();
function place(car) { // returns the fraction of the lap the car has covered
  const f = Math.min(distanceAt(t, car.lap.t, car.lap.d, car.lap.v) / car.lap.d.at(-1), 1);
  const s = f * SECTIONS, i = Math.floor(s) % SECTIONS, j = (i + 1) % SECTIONS, w = s - Math.floor(s);
  const { P, T, N } = road;
  // sideways offset from the driver's own line, measured at the nearest cross-section and kept on the road
  car.line.getPointAt(f % 1, own);
  let near = i, best = Infinity;
  for (let k = -40; k <= 40; k++) {
    const q = (i + k + SECTIONS) % SECTIONS, d2 = P[q].distanceToSquared(own);
    if (d2 < best) { best = d2; near = q; }
  }
  const offset = THREE.MathUtils.clamp(own.sub(P[near]).dot(N[near]), -KEEP_ON_ROAD, KEEP_ON_ROAD);
  across.copy(N[i]).lerp(N[j], w).normalize();
  along.copy(T[i]).lerp(T[j], w).normalize();
  car.mesh.position.copy(P[i]).lerp(P[j], w).addScaledVector(across, offset);
  car.mesh.lookAt(aim.copy(car.mesh.position).add(along));
  return f;
}

// live tower: order on the road, each driver's gap to the reference at the trailing car of that pair
let shownTower = '';
function tower(fractions) {
  const rows = cmp.drivers.map((d, i) => {
    if (!i) return { d, f: fractions[0], text: 'Ref' };
    const p = cmp.pairs[i];
    const g = -interp(Math.min(fractions[0], fractions[i]) * p.total, p.gap.d, p.gap.s); // driver minus reference
    return { d, f: fractions[i], text: Math.round(g * 1000) === 0 ? 'Level' : signed(g) };
  }).sort((a, b) => b.f - a.f);
  const key = rows.map((r) => r.d.code + r.text).join();
  if (key === shownTower) return;
  shownTower = key;
  $('gap-label').textContent = `Live gap to ${cmp.drivers[0].code}`;
  $('tower').replaceChildren(...rows.map((r) => el('li', {},
    el('i', { className: 'chip', style: `background:${r.d.color}` }), el('b', {}, r.d.code),
    el('span', { className: 'num' }, r.text))));
}

// ---- controls ----
function setPlaying(p) {
  playing = p;
  $('play').dataset.state = p ? 'playing' : 'paused';
  $('play').setAttribute('aria-label', p ? 'Pause' : 'Play');
}
function togglePlay() {
  if (!cmp) return;
  if (!playing && t >= end) t = 0;
  setPlaying(!playing);
}
$('play').onclick = togglePlay;
$('restart').onclick = () => { t = 0; setPlaying(true); };
$('time').oninput = (e) => { t = +e.target.value; };
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.target.closest('button, input, select, a, summary')) { e.preventDefault(); togglePlay(); }
});
const speed = () => +document.querySelector('[name=speed]:checked').value;
$('camera').onchange = (e) => {
  follow = cars.find((c) => c.code === e.target.value) ?? null;
  if (follow) { // chase view: behind and above the car, then the camera moves with it
    const p = follow.mesh.position;
    aim.set(0, 0, -1).applyQuaternion(follow.mesh.quaternion);
    camera.position.copy(p).addScaledVector(aim, 28).add(new THREE.Vector3(0, 10, 0));
    controls.target.copy(p);
  }
};
// info popovers (native: Escape and an outside click close them); place each next to its button
for (const pop of document.querySelectorAll('[popover]')) pop.addEventListener('toggle', (e) => {
  if (e.newState !== 'open') { delete pop.dataset.placed; return; }
  const b = document.querySelector(`[popovertarget="${pop.id}"]`).getBoundingClientRect(), p = pop.getBoundingClientRect();
  const below = b.bottom + 6 + p.height <= innerHeight;
  pop.style.top = `${below ? b.bottom + 6 : b.top - 6 - p.height}px`;
  pop.style.left = `${Math.min(Math.max(8, b.left), innerWidth - p.width - 8)}px`;
  pop.dataset.placed = '';
});
$('top').onclick = topView;
$('theme').setAttribute('aria-pressed', String(theme() === 'light'));
$('theme').onclick = (e) => {
  const light = theme() === 'dark';
  if (light) document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  e.currentTarget.setAttribute('aria-pressed', String(light));
  try { localStorage.setItem('theme', light ? 'light' : 'dark'); } catch { /* storage blocked: the choice lasts this visit */ }
  scene.background.set(SKY[theme()]);
  if (cmp) buildWorld(); // ground, fog and the road rim follow the theme
};
$('height').onclick = (e) => {
  height = height === 1 ? 5 : 1;
  e.currentTarget.setAttribute('aria-pressed', String(height === 5));
  if (cmp) buildWorld(); // only the height values change, so the road keeps its shape
};

new ResizeObserver(() => {
  const w = stage.clientWidth, h = stage.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  labels.setSize(w, h);
}).observe(stage);

let last = performance.now();
const before = new THREE.Vector3();
renderer.setAnimationLoop((now) => {
  const dt = Math.min((now - last) / 1000, 0.1); // a hidden tab resumes where it paused
  last = now;
  if (cmp) {
    if (playing) t = Math.min(end, t + dt * speed());
    if (playing && t >= end) setPlaying(false);
    if (follow) before.copy(follow.mesh.position);
    const fractions = cars.map(place);
    if (follow) {
      const moved = follow.mesh.position.clone().sub(before);
      camera.position.add(moved);
      controls.target.add(moved);
    }
    tower(fractions);
    $('time').value = t;
    $('time').style.setProperty('--p', `${t / end * 100}%`);
    $('clock').textContent = `${t.toFixed(2)} / ${end.toFixed(2)} s`;
  }
  controls.update();
  renderer.render(scene, camera);
  labels.render(scene, camera);
});

try {
  index = await fetchJson('data/index.json');
} catch {
  status('Could not load the list of races. Check your connection and reload.', true);
}
if (index.length) {
  const years = [...new Set(index.map((e) => String(e.year)))].sort().reverse();
  options(pick.year, years.map((y) => [y, y]), DEFAULT.year);
  refill(0, DEFAULT);
} else if (!$('status').textContent) {
  status('No lap data has been exported yet.', true);
}
