// 3D replay of two drivers' fastest laps, from the per-driver files `python -m f1analyzer.site` writes.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { interp, matchLengths, gapAlongLap, miniSectorLosses, distanceAt } from './compare.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const SECTIONS = 2400, HALF = 7.5, BAND = 2, KEEP_ON_ROAD = 6.5, SECTORS = 25;
const EVEN = '#5d616c', ASPHALT = '#34363d', BG = 0x000000;
const DEFAULT = { year: '2024', session: 'R', name: 'Monza', a: 'VER', b: 'LEC' };

const stage = $('stage');
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);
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

// ---- pickers: season > session > race > driver A > driver B ----
let index = [];
const pick = { year: $('year'), session: $('session'), race: $('race'), a: $('driverA'), b: $('driverB') };
const entry = () => index.find((e) => String(e.key) === pick.race.value);

function options(select, items, value) { // items: [value, text]; an unknown value falls back to the first item
  select.replaceChildren(...items.map(([v, text]) => new Option(text, v)));
  select.value = items.some(([v]) => v === value) ? value : items[0]?.[0] ?? '';
}
function refill(from, keep = { session: pick.session.value, name: entry()?.name, a: pick.a.value, b: pick.b.value }) {
  if (from <= 0) {
    const have = new Set(index.filter((e) => String(e.year) === pick.year.value).map((e) => e.session));
    options(pick.session, ['R', 'Q'].filter((s) => have.has(s)).map((s) => [s, sessionName(s)]), keep.session);
  }
  if (from <= 1) {
    const races = index.filter((e) => String(e.year) === pick.year.value && e.session === pick.session.value);
    options(pick.race, races.map((e) => [String(e.key), `${e.name}, ${e.country}`]),
      String(races.find((e) => e.name === keep.name)?.key));
  }
  const row = (d) => [d.code, `${d.code}  ${d.name}  ${clock(d.lapTime)}`];
  options(pick.a, entry().drivers.map(row), keep.a);
  options(pick.b, entry().drivers.filter((d) => d.code !== pick.a.value).map(row), keep.b);
  load();
}
pick.year.onchange = () => refill(0);
pick.session.onchange = () => refill(1);
pick.race.onchange = pick.a.onchange = pick.b.onchange = () => refill(2);

function status(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
  stage.setAttribute('aria-busy', String(text !== '' && !error));
}

let loading = 0;
async function load() {
  const e = entry(), codes = [pick.a.value, pick.b.value], id = ++loading;
  if (!codes[1]) return status('This session has only one driver with a timed lap.', true);
  status('Loading lap data…');
  let laps;
  try {
    laps = await Promise.all(codes.map((c) => lapFile(e.key, c)));
  } catch {
    if (id === loading) status('Could not load the lap data. Check your connection or pick another race.', true);
    return;
  }
  if (id !== loading) return; // a newer choice was made while this one loaded
  compare(e, codes.map((c) => e.drivers.find((d) => d.code === c)), laps);
  status('');
}

// ---- the comparison, same method and numbers as the Python CLI ----
function compare(e, drivers, laps) {
  const [A, B] = drivers;
  const colour = [A.color, B.color.toLowerCase() === A.color.toLowerCase() ? '#ffffff' : B.color]; // teammates
  const m = matchLengths(laps[0].d, laps[1].d);
  const gap = gapAlongLap(laps[0].t, m.dA, laps[1].t, m.dB);
  const losses = miniSectorLosses(gap, SECTORS);
  const faster = losses.map((s) => {
    const r = Math.round(s.loss * 1000); // as shown to 3 decimals, like the Python answer
    return r > 0 ? colour[1] : r < 0 ? colour[0] : EVEN;
  });
  cmp = { e, drivers, laps, colour, total: m.total, gap, losses, faster };

  for (const car of cars) { scene.remove(car.mesh); car.tag.element.remove(); dispose(car.mesh); }
  cars = drivers.map((d, i) => ({ code: d.code, lap: laps[i], k: i ? m.kB : m.kA, ...carMesh(colour[i], d.code) }));
  for (const car of cars) scene.add(car.mesh);
  buildWorld();

  end = Math.max(laps[0].t.at(-1), laps[1].t.at(-1));
  $('time').max = end;
  t = 0;
  setPlaying(false);
  follow = null;
  document.querySelectorAll('[name=follow]').forEach((r, i) => {
    r.checked = i === 0;
    if (i) r.nextElementSibling.textContent = drivers[i - 1].code;
  });
  summary();
  fitCamera();
}

function summary() {
  const { e, drivers: [A, B], colour, losses, gap } = cmp;
  const lost = (sign) => losses.filter((s) => sign * Math.round(s.loss * 1000) > 0)
    .sort((x, y) => sign * (y.loss - x.loss)).slice(0, 3);
  const lostList = (code, list) => [
    el('h3', {}, `Where ${code} lost time`),
    list.length
      ? el('ol', { className: 'losses' }, ...list.map((s) => el('li', {},
          el('span', {}, `Mini-sector ${s.sector}, ${km(s.start)}–${km(s.end)} km`),
          el('span', { className: 'num' }, `${Math.abs(s.loss).toFixed(3)} s`))))
      : el('p', { className: 'muted' }, `${code} lost no time in any of the ${SECTORS} mini-sectors.`),
  ];
  $('summary').replaceChildren(
    el('h2', {}, `${e.year} ${e.name}, ${sessionName(e.session)}`),
    el('ul', { className: 'drivers' }, ...[A, B].map((d, i) => el('li', {},
      el('i', { className: 'chip', style: `background:${colour[i]}` }),
      el('b', {}, d.code), el('span', { className: 'name' }, `${d.name}, lap ${d.lap}`),
      el('span', { className: 'num' }, clock(d.lapTime))))),
    el('p', { className: 'total' }, 'Gap over the lap ', el('strong', { className: 'num' }, signed(gap.s.at(-1))),
      ` (${A.code} minus ${B.code}; minus means ${A.code} was faster)`),
    ...lostList(A.code, lost(1)), ...lostList(B.code, lost(-1)),
  );
}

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
  const a = cmp.laps[0];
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

  // 6 points per cross-section: coloured edge band, asphalt, coloured edge band
  const offsets = [-HALF, -HALF + BAND, -HALF + BAND, HALF - BAND, HALF - BAND, HALF];
  const pos = new Float32Array(SECTIONS * 18), col = new Float32Array(SECTIONS * 18), idx = [];
  const asphalt = new THREE.Color(ASPHALT), band = new THREE.Color(), v = new THREE.Vector3();
  for (let i = 0; i < SECTIONS; i++) {
    band.set(cmp.faster[Math.floor(i / SECTIONS * SECTORS)]);
    offsets.forEach((o, j) => {
      v.copy(P[i]).addScaledVector(N[i], o).toArray(pos, (i * 6 + j) * 3);
      (j === 2 || j === 3 ? asphalt : band).toArray(col, (i * 6 + j) * 3);
    });
    const s = i * 6, n = ((i + 1) % SECTIONS) * 6;
    for (const j of [0, 2, 4]) idx.push(s + j, n + j, s + j + 1, s + j + 1, n + j, n + j + 1);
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
    new THREE.MeshBasicMaterial({ color: BG }));
  ground.position.set(road.sphere.center.x, Math.min(...P.map((p) => p.y)) - 1, road.sphere.center.z);
  world.add(ground);
  scene.fog = new THREE.Fog(BG, r * 4, r * 12);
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
  document.querySelector('[name=follow][value=""]').checked = true;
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
function place(car) { // returns the car's matched distance into the lap
  const dist = distanceAt(t, car.lap.t, car.lap.d, car.lap.v) * car.k;
  const f = Math.min(dist / cmp.total, 1);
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
  return dist;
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
  if (e.code === 'Space' && !e.target.closest('button, input, select, a')) { e.preventDefault(); togglePlay(); }
});
const speed = () => +document.querySelector('[name=speed]:checked').value;
document.querySelectorAll('[name=follow]').forEach((r) => r.addEventListener('change', () => {
  follow = r.value === '' ? null : cars[+r.value];
  if (follow) { // chase view: behind and above the car, then the camera moves with it
    const p = follow.mesh.position;
    aim.set(0, 0, -1).applyQuaternion(follow.mesh.quaternion);
    camera.position.copy(p).addScaledVector(aim, 28).add(new THREE.Vector3(0, 10, 0));
    controls.target.copy(p);
  }
}));
$('top').onclick = topView;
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

let last = performance.now(), shownGap = '';
const before = new THREE.Vector3();
renderer.setAnimationLoop((now) => {
  const dt = Math.min((now - last) / 1000, 0.1); // a hidden tab resumes where it paused
  last = now;
  if (cmp) {
    if (playing) t = Math.min(end, t + dt * speed());
    if (playing && t >= end) setPlaying(false);
    if (follow) before.copy(follow.mesh.position);
    const dists = cars.map(place);
    if (follow) {
      const moved = follow.mesh.position.clone().sub(before);
      camera.position.add(moved);
      controls.target.add(moved);
    }
    // A minus B at the trailing car's distance: negative means A got there first
    const g = interp(Math.min(...dists), cmp.gap.d, cmp.gap.s);
    const text = Math.round(g * 1000) === 0 ? 'Level' : `${cars[g < 0 ? 0 : 1].code} ahead by ${Math.abs(g).toFixed(3)} s`;
    if (text !== shownGap) $('gap').textContent = shownGap = text;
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
