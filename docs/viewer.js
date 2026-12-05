// 3D replay of two drivers' laps, from JSON written by `python -m f1analyzer ... --export`.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

const $ = (id) => document.getElementById(id);
const TUBE_SEGMENTS = 1500, TUBE_SIDES = 6;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15151e);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 1, 100000);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
const labels = new CSS2DRenderer();
labels.domElement.id = 'labels';
document.body.prepend(renderer.domElement, labels.domElement);

// the label layer sits on top of the canvas, so it receives the mouse
const controls = new OrbitControls(camera, labels.domElement);
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
controls.screenSpacePanning = false; // pan across the ground, like a map
labels.domElement.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll

let data, cars = [], track = null, height = 1, t = 0, playing = false, follow = null;

// OpenF1 x/y is the ground plane and z is height; three.js uses y for up
const toVec = (d, i) => new THREE.Vector3(d.x[i], d.z[i] * height, -d.y[i]);

// index and fraction of x within the sorted array xs, clamped to its ends
function seek(xs, x) {
  const n = xs.length;
  if (x <= xs[0]) return [0, 0];
  if (x >= xs[n - 1]) return [n - 2, 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
  return [lo, (x - xs[lo]) / (xs[hi] - xs[lo])];
}
const interp = (x, xs, ys) => { const [i, f] = seek(xs, x); return ys[i] + f * (ys[i + 1] - ys[i]); };

const colourOf = (code) => (data.drivers.find((d) => d.code === code) || { color: '#777777' }).color;

function buildCurves() {
  for (const car of cars) car.curve = new THREE.CatmullRomCurve3(car.d.t.map((_, i) => toVec(car.d, i)));
  if (track) { scene.remove(track); track.geometry.dispose(); }
  // the circuit is A's lap; tube vertices go ring by ring along the arc length, one ring per segment
  const geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cars[0].curve.points, true),
    TUBE_SEGMENTS, 6, TUBE_SIDES, true);
  const colours = [], n = data.sectors.length;
  for (let i = 0; i <= TUBE_SEGMENTS; i++) {
    const c = new THREE.Color(colourOf(data.sectors[Math.min(n - 1, Math.floor(i / TUBE_SEGMENTS * n))]));
    for (let j = 0; j <= TUBE_SIDES; j++) colours.push(c.r, c.g, c.b);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  track = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true }));
  scene.add(track);
}

function placeCars() {
  for (const car of cars) {
    const before = car.mesh.position.clone();
    const [i, f] = seek(car.d.t, t);
    car.curve.getPoint((i + f) / (car.d.t.length - 1), car.mesh.position);
    if (follow === car) {
      const moved = car.mesh.position.clone().sub(before);
      camera.position.add(moved);
      controls.target.add(moved);
    }
  }
}

function gapText() {
  const [a, b] = cars.map((c) => c.d);
  const trailing = Math.min(interp(t, a.t, a.d), interp(t, b.t, b.d));
  const gap = interp(trailing, data.gap.d, data.gap.s); // A minus B at the trailing car: negative = A ahead
  if (Math.abs(gap) < 0.005) return 'Level';
  return `${gap < 0 ? a.code : b.code} ahead by ${Math.abs(gap).toFixed(2)} s`;
}

async function load(file) {
  data = await (await fetch(`data/${file}`)).json();
  for (const car of cars) { scene.remove(car.mesh); car.tag.element.remove(); } // labels are DOM, not scene
  cars = data.drivers.map((d) => {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 16, 12), new THREE.MeshBasicMaterial({ color: d.color }));
    const label = document.createElement('div');
    label.className = 'car';
    label.textContent = d.code;
    label.style.borderColor = d.color;
    const tag = new CSS2DObject(label);
    tag.position.set(0, 28, 0);
    mesh.add(tag);
    scene.add(mesh);
    return { d, mesh, tag };
  });
  follow = null;
  $('follow').innerHTML = '<option value="">Free</option>' +
    data.drivers.map((d, i) => `<option value="${i}">${d.code}</option>`).join('');
  $('legend').innerHTML = 'Faster:' + data.drivers.map((d) =>
    `<span class="swatch" style="background:${d.color}"></span>${d.code}`).join('') +
    '<span class="swatch" style="background:#777777"></span>even';
  $('time').max = Math.max(...data.drivers.map((d) => d.lapTime));
  buildCurves();
  t = 0; playing = false;
  placeCars();
  track.geometry.computeBoundingSphere();
  const { center, radius } = track.geometry.boundingSphere;
  controls.target.copy(center);
  camera.position.set(center.x, center.y + radius * 1.7, center.z + radius * 1.3); // ~2.1 radii away fits a 50° view
}

$('play').onclick = () => {
  if (t >= +$('time').max) t = 0;
  playing = !playing;
};
$('restart').onclick = () => { t = 0; playing = true; };
$('time').oninput = (e) => { t = +e.target.value; };
$('race').onchange = (e) => load(e.target.value);
$('follow').onchange = (e) => {
  follow = e.target.value === '' ? null : cars[+e.target.value];
  if (follow) { // snap the orbit centre onto the car, keeping the current viewing angle and distance
    camera.position.add(follow.mesh.position.clone().sub(controls.target));
    controls.target.copy(follow.mesh.position);
  }
};
$('height').onclick = (e) => {
  height = height === 1 ? 5 : 1;
  e.target.textContent = `Height ${height}x`;
  e.target.setAttribute('aria-pressed', String(height === 5));
  buildCurves(); // only the height values change, so the tube and the dots keep their shape
};

function resize() {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  labels.setSize(innerWidth, innerHeight);
}
addEventListener('resize', resize);
resize();

let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = (now - last) / 1000;
  last = now;
  if (data) {
    const end = +$('time').max;
    if (playing) t = Math.min(end, t + dt * +$('speed').value);
    if (t >= end) playing = false;
    placeCars();
    $('time').value = t;
    $('clock').textContent = `${t.toFixed(2)} / ${end.toFixed(2)} s`;
    $('gap').textContent = gapText();
    $('play').textContent = playing ? 'Pause' : 'Play';
  }
  controls.update();
  renderer.render(scene, camera);
  labels.render(scene, camera);
});

const index = await (await fetch('data/index.json')).json();
$('race').innerHTML = index.map((e) => `<option value="${e.file}">${e.title}</option>`).join('');
load(index[0].file);
