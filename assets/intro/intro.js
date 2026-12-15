// Intro du portfolio (MacBook sur ordinateur, iPad sur tablette, iPhone sur téléphone) :
//   chargement (compteur 0 → 100)
//   → MacBook en 3D, couvercle qui s'ouvre, écran de connexion : au clic sur « Se connecter »,
//     l'identifiant et le mot de passe se tapent tout seuls (aucune vraie authentification)
//   → la caméra plonge dans l'écran, qui passe en plein écran : le bureau et le dossier « William Edouard-Lanao »
//   → clic sur le dossier : la page se construit en 5 s (plan + blocs qui tombent + caméra qui se redresse)
//   → le site normal, prêt à être parcouru.
// Le site (index.html) ne dépend pas de ce fichier : si l'intro échoue, la page reste utilisable.
// Jouée à la première visite seulement ; ?intro la rejoue, ?sans-intro la saute.
// Débogage : ?vitesse=0.25 ralentit tout, ?figer=2500 fige la construction à 2,5 s.
window.__intro = true;

const html = document.documentElement;
const $ = (s, r = document) => r.querySelector(s);
const params = new URLSearchParams(location.search);
const SPEED = Number(params.get('vitesse')) || 1;
const FREEZE = params.has('figer') ? Number(params.get('figer')) : Infinity;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = matchMedia('(pointer: fine)').matches;
const BUILD_MS = 5000; // durée de la construction du site

const el = {
  loader: $('#iLoader'), count: $('#iLoaderCount'), skip: $('#iSkip'),
  mac: $('#iMac'), stage: $('#iStage'), bg: $('#iBg'),
  canvas: $('#iCanvas'), vscreen: $('#vscreen'), notch: $('#vscreen .notch'),
  loginUser: $('#loginUser'), loginPass: $('#loginPass'), loginBtn: $('#loginBtn'),
  desk: $('#iDesk'), folder: $('#iFolder'), top: $('#iTop'), hud: $('#iHud'),
  log: $('#iLog'), hudCount: $('#iCount'), bar: $('#iBar'), status: $('#iStatus'),
  cam: $('#siteCam'), site: $('#site'),
};

let dev = null;        // appareil 3D (device.js), null si WebGL indisponible

// L'appareil dépend de la taille de la fenêtre : iPhone sur téléphone, iPad sur tablette, MacBook sinon.
const coarse = matchMedia('(pointer: coarse)').matches;
function pickDevice() {
  const vw = innerWidth, vh = innerHeight, short = Math.min(vw, vh);
  if (vw < 600 || short < 520) return 'phone';
  if (vw < 1100 || (coarse && short < 1100)) return 'tablet';
  return 'mac';
}
const DEVICE = pickDevice();
const PORTRAIT = innerHeight > innerWidth;
const NAMES = { mac: 'MacBook', tablet: 'iPad', phone: 'iPhone' };
// « du MacBook » mais « de l’iPad » : l’article dépend de la première lettre
const DU = { mac: 'du MacBook', tablet: 'de l’iPad', phone: 'de l’iPhone' };
const AU = { mac: 'au MacBook', tablet: 'à l’iPad', phone: 'à l’iPhone' };
html.classList.add(`dev-${DEVICE}`);
let aborted = false;   // « Passer l'intro » / Échap
let finished = false;

// ─────────────────────────────────────────────────────────────
//  Outils
// ─────────────────────────────────────────────────────────────
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (t, a, b) => clamp((t - a) / (b - a));
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const expoOut = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const wait = (ms) => new Promise((r) => setTimeout(r, ms / SPEED));
const frame = () => new Promise((r) => requestAnimationFrame(r));
const until = async (fn) => { while (!fn()) await frame(); };

/** Joue une animation de `ms` millisecondes : fn(t) à chaque image, t en ms. */
/** rush : { on } ; dès que rush.on passe à true, le reste de l'animation se joue en 250 ms. */
function play(ms, fn, rush = null) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let r0 = 0, tr = 0;
    const step = (now) => {
      if (aborted) return resolve(false);
      let t = Math.min(ms, (now - t0) * SPEED);
      if (rush?.on) {
        if (!r0) { r0 = now; tr = t; }
        t = Math.min(ms, tr + (ms - tr) * Math.min(1, (now - r0) / 250));
      }
      fn(t);
      if (t < ms) requestAnimationFrame(step);
      else resolve(true);
    };
    requestAnimationFrame(step);
  });
}

// ─────────────────────────────────────────────────────────────
//  Horloge (écran de connexion + barre de menus)
// ─────────────────────────────────────────────────────────────
const fTime = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fDate = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const fDay = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
function clock() {
  const d = new Date();
  const put = (k, v) => document.querySelectorAll(`[data-clock="${k}"]`).forEach((e) => { if (e.textContent !== v) e.textContent = v; });
  put('time', fTime.format(d));
  put('date', fDate.format(d));
  put('bar', `${fDay.format(d)} ${fTime.format(d)}`);
  // barre d'état de l'iPhone (l'heure) ou de l'iPad (l'heure et la date)
  put('status', DEVICE === 'tablet' ? `${fTime.format(d)} ${fDay.format(d)}` : fTime.format(d));
}

// ─────────────────────────────────────────────────────────────
//  Écran HTML collé sur la dalle 3D (projection par 4 points → matrix3d)
// ─────────────────────────────────────────────────────────────
let VW = 1440, VH = 900, screenV = 0;
function sizeScreen() {
  // en fin de plongée la dalle couvre la fenêtre : l'écran virtuel a donc au moins sa taille,
  // avec les proportions de la dalle de l'appareil (16:10 MacBook, ~1,43 iPad, ~0,46 iPhone)
  const ratio = dev?.ratio ?? 1.6;
  VH = Math.round(Math.min(2400, Math.max(innerHeight, innerWidth / ratio)));
  VW = Math.round(VH * ratio);
  el.vscreen.style.width = `${VW}px`;
  el.vscreen.style.height = `${VH}px`;
  el.vscreen.style.setProperty('--vs-radius', `${((dev?.radius ?? 0) * VW).toFixed(1)}px`);
}

const adj = (m) => [
  m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
  m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
  m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3],
];
const mulMM = (a, b) => {
  const c = Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    c[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
  }
  return c;
};
const mulMV = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
function basis(p) {
  const m = [p[0][0], p[1][0], p[2][0], p[0][1], p[1][1], p[2][1], 1, 1, 1];
  const v = mulMV(adj(m), [p[3][0], p[3][1], 1]);
  return mulMM(m, [v[0], 0, 0, 0, v[1], 0, 0, 0, v[2]]);
}
/** matrix3d qui envoie le rectangle w×h sur le quadrilatère q = [haut-gauche, haut-droit, bas-gauche, bas-droit]. */
function quadToMatrix(w, h, q) {
  const t = mulMM(basis(q.map((p) => [p.x, p.y])), adj(basis([[0, 0], [w, 0], [0, h], [w, h]])));
  for (let i = 0; i < 9; i++) t[i] /= t[8];
  return `matrix3d(${t[0]},${t[3]},0,${t[6]},${t[1]},${t[4]},0,${t[7]},0,0,1,0,${t[2]},${t[5]},0,${t[8]})`;
}

function placeScreen(q) {
  if (!q) {
    if (el.vscreen.style.visibility !== 'hidden') el.vscreen.style.visibility = 'hidden';
    return;
  }
  el.vscreen.style.visibility = 'visible';
  el.vscreen.style.transform = quadToMatrix(VW, VH, q);
}

function setScreen(v) {
  screenV = clamp(v);
  dev?.setScreen(screenV);
  el.vscreen.style.opacity = screenV.toFixed(3);
}

// ─────────────────────────────────────────────────────────────
//  Sol sombre sous l'appareil : sa ligne d'horizon suit le pied de l'appareil
// ─────────────────────────────────────────────────────────────
function layoutStage() {
  if (!dev) return;
  el.mac.style.setProperty('--horizon', `${dev.anchors().hinge.y.toFixed(1)}px`);
}

function onPointer(e) {
  if (!html.classList.contains('ph-mac')) return;
  const nx = e.clientX / innerWidth - 0.5, ny = e.clientY / innerHeight - 0.5;
  dev?.setPointer(nx, ny);
  el.bg.style.transform = `translate3d(${(-nx * 12).toFixed(1)}px, ${(-ny * 6).toFixed(1)}px, 0)`;
}

function onResize() {
  if (finished) return;
  sizeScreen();
  if (dev && !html.classList.contains('ph-build')) { dev.resize(); layoutStage(); }
}

// ─────────────────────────────────────────────────────────────
//  1. Chargement : compteur 0 → 100 lié au vrai chargement (police, photo, 3D)
// ─────────────────────────────────────────────────────────────
async function load() {
  let target = 0, shown = 0, alive = true;
  const draw = () => {
    shown += (target - shown) * 0.12;
    if (target - shown < 0.5) shown = target;
    el.count.textContent = Math.round(shown);
    if (alive) requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);

  const avatar = $('.lock__avatar', el.vscreen);
  const tasks = [
    document.fonts ? document.fonts.load('800 100px "Archivo"').catch(() => {}) : Promise.resolve(),
    avatar.decode ? avatar.decode().catch(() => {}) : Promise.resolve(),
    import('./device.js')
      .then((m) => m.createDevice({ kind: DEVICE, portrait: PORTRAIT, canvas: el.canvas, reduced, onFrame: placeScreen }))
      .catch((err) => { console.warn(`[intro] ${NAMES[DEVICE]} 3D indisponible, écran de connexion à plat :`, err); return null; }),
  ];
  let done = 0;
  tasks.forEach((t) => t.finally(() => { done += 1; target = (done / tasks.length) * 96; }));
  const [results] = await Promise.all([Promise.all(tasks), wait(reduced ? 200 : 1400)]);
  target = 100;
  await until(() => shown >= 100 || aborted);
  alive = false;
  return results[2];
}

// ─────────────────────────────────────────────────────────────
//  2. Apparition : l'image s'ouvre depuis le bas avec un flash, le couvercle s'ouvre,
//     l'écran s'allume
// ─────────────────────────────────────────────────────────────
async function reveal() {
  if (!dev) {
    el.mac.classList.add('is-flat');
    html.classList.replace('ph-load', 'ph-mac');
    el.mac.classList.add('is-in');
    el.vscreen.style.visibility = 'visible';
    setScreen(1);
    return;
  }
  layoutStage();
  if (reduced) {
    dev.setIntro(1); dev.setOpen(1); setScreen(1);
    dev.start();
    html.classList.replace('ph-load', 'ph-mac');
    el.mac.classList.add('is-in');
    return;
  }
  dev.setIntro(0); dev.setOpen(0); setScreen(0);
  el.stage.style.clipPath = 'inset(48% 0 0 0)';
  el.stage.style.filter = 'brightness(2.6) blur(10px)';
  dev.start();
  html.classList.replace('ph-load', 'ph-mac');
  el.mac.classList.add('is-in');
  // un clic pendant l'apparition la termine tout de suite (on n'attend pas la fin pour se connecter)
  const rush = { on: false };
  const hurry = () => { rush.on = true; };
  const hurryKey = (e) => { if (e.key === 'Enter' || e.key === ' ') hurry(); };
  el.mac.addEventListener('click', hurry);
  window.addEventListener('keydown', hurryKey);
  await play(2500, (t) => {
    const c = expoOut(seg(t, 100, 1600));
    el.stage.style.clipPath = c < 1 ? `inset(${((1 - c) * 48).toFixed(2)}% 0 0 0)` : '';
    const f = easeOut(seg(t, 100, 2000));
    el.stage.style.filter = f < 1 ? `brightness(${lerp(2.6, 1, f).toFixed(3)}) blur(${lerp(10, 0, f).toFixed(2)}px)` : '';
    dev.setIntro(seg(t, 0, 2400));
    dev.setOpen(easeInOut(seg(t, 250, 2150)));
    setScreen(easeOut(seg(t, 1300, 2300)));
  }, rush);
  el.mac.removeEventListener('click', hurry);
  window.removeEventListener('keydown', hurryKey);
  el.stage.style.clipPath = '';
  el.stage.style.filter = '';
}

// ─────────────────────────────────────────────────────────────
//  3. Connexion → la caméra plonge dans l'écran, qui devient le bureau plein écran
// ─────────────────────────────────────────────────────────────
function waitClick(target) {
  return new Promise((resolve) => {
    const go = () => { target.removeEventListener('click', go); resolve(); };
    target.addEventListener('click', go);
  });
}

// Au clic sur « Se connecter » : l'identifiant et le mot de passe se tapent tout seuls.
// Rien n'est vérifié ni envoyé : c'est un décor, le mot de passe n'est que des points.
// Identifiant tiré au hasard à chaque visite (ex. cyber_lynx42, nova.kernel, ghost-node7)
const LOGIN = randomLogin();

function randomLogin() {
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const first = ['neo', 'cyber', 'ghost', 'pixel', 'byte', 'root', 'echo', 'nova', 'zero', 'alpha',
    'delta', 'shadow', 'quantum', 'binary', 'hex', 'proto', 'vector', 'silent', 'neon', 'astro'];
  const second = ['fox', 'wolf', 'node', 'core', 'hawk', 'lynx', 'runner', 'pilot', 'raven', 'kernel',
    'spark', 'shell', 'cipher', 'orbit', 'storm', 'signal', 'flux', 'falcon', 'circuit', 'tiger'];
  const sep = pick(['', '_', '.', '-']);
  const digits = Math.random() < 0.6 ? String(Math.floor(Math.random() * (Math.random() < 0.5 ? 100 : 1000))) : '';
  return `${pick(first)}${sep}${pick(second)}${digits}`;
}
const PASSWORD = '•'.repeat(8);
const LEAN = { mac: 0.6, tablet: 0.55, phone: 0.6 }; // part du chemin vers l'écran pendant la saisie

async function typeInto(field, text) {
  const val = $('.lock__val', field);
  field.classList.add('is-active', 'is-typing');
  for (const ch of text) {
    if (aborted) return;
    val.textContent += ch;
    field.classList.add('has-value');
    await wait(24 + Math.random() * 30); // rythme irrégulier, comme une vraie frappe (rapide)
  }
  field.classList.remove('is-typing');
}

async function signIn() {
  el.vscreen.classList.add('is-signing');
  el.status.textContent = 'Saisie de l’identifiant et du mot de passe…';
  if (reduced) {
    for (const [f, t] of [[el.loginUser, LOGIN], [el.loginPass, PASSWORD]]) {
      $('.lock__val', f).textContent = t;
      f.classList.add('has-value');
    }
    return;
  }
  el.mac.classList.add('is-signing');
  // la caméra se rapproche de l'écran pour qu'on lise la saisie
  const lean = dev ? dev.dive(750 / SPEED, null, LEAN[DEVICE]) : Promise.resolve();
  el.loginUser.classList.add('is-active');
  await wait(130);
  await typeInto(el.loginUser, LOGIN);
  await wait(110);
  if (aborted) return;
  el.loginUser.classList.remove('is-active');
  el.loginPass.classList.add('is-active');
  await wait(60);
  await typeInto(el.loginPass, PASSWORD);
  await wait(130);
  if (aborted) return;
  el.loginPass.classList.remove('is-active');
  el.loginBtn.classList.add('is-press'); // le bouton s'enfonce
  await wait(110);
  el.loginBtn.classList.remove('is-press');
  await lean;
}

async function enterComputer() {
  html.classList.replace('ph-mac', 'ph-dive');
  el.vscreen.classList.add('is-unlocking');
  el.status.textContent = 'Connexion…';
  await wait(reduced ? 0 : 260);
  el.vscreen.classList.replace('is-unlocking', 'is-unlocked');
  if (!dev || reduced) {
    await wait(reduced ? 200 : 800);
  } else {
    await wait(90);
    if (aborted) return;
    await dev.dive(950 / SPEED, (p) => { el.notch.style.opacity = (1 - seg(p, 0.5, 0.92)).toFixed(3); });
  }
  if (aborted) return;
  html.classList.replace('ph-dive', 'ph-desk');
  el.mac.classList.add('is-out');
  setTimeout(() => {
    dev?.stop();
    el.mac.style.display = 'none'; // l'écran projeté ne doit plus capter les clics
  }, 400);
  el.status.textContent = 'Bureau. Ouvrez le dossier William Edouard-Lanao.';
}

// ─────────────────────────────────────────────────────────────
//  4. Construction du site (5 s) : la vraie page, posée à plat en 3D au-dessus d'un plan,
//     ses blocs tombent un à un, puis la caméra se redresse et zoome sur l'accueil.
// ─────────────────────────────────────────────────────────────

/** Matrice CSS de la « caméra » : la page tourne autour du point (fx, fy), placé en (cx, cy). */
function camMatrix(p) {
  return new DOMMatrix()
    .translate(p.cx, p.cy)
    .rotateAxisAngle(1, 0, 0, p.ax)
    .rotateAxisAngle(0, 0, 1, p.az)
    .scale(p.s, p.s, p.s)
    .translate(-p.fx, -p.fy);
}
const camCSS = (p) => `translate3d(${p.cx}px,${p.cy}px,0) rotateX(${p.ax}deg) rotateZ(${p.az}deg) scale3d(${p.s},${p.s},${p.s}) translate3d(${-p.fx}px,${-p.fy}px,0)`;

/** Boîte englobante à l'écran d'un rectangle w×h de la page (perspective P centrée sur la fenêtre). */
function bbox(p, w, h, P) {
  const m = camMatrix(p), ox = innerWidth / 2, oy = innerHeight / 2;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]]) {
    const q = m.transformPoint(new DOMPoint(x, y, 0, 1));
    const k = P / (P - q.z);
    const X = ox + (q.x - ox) * k, Y = oy + (q.y - oy) * k;
    x0 = Math.min(x0, X); y0 = Math.min(y0, Y); x1 = Math.max(x1, X); y1 = Math.max(y1, Y);
  }
  return { x0, y0, x1, y1 };
}

/** Vue axonométrique : la plus grande échelle pour que la page (ou son début sur téléphone) tienne à l'écran. */
function fitIso(w, fitH, P) {
  const vw = innerWidth, vh = innerHeight;
  const portrait = vh > vw * 1.1;
  const ax = portrait ? 50 : 48, az = portrait ? -16 : -30;
  const box = { x0: vw * 0.05, x1: vw * 0.95, y0: 70, y1: vh - (portrait ? 150 : 120) };
  const bcx = (box.x0 + box.x1) / 2, bcy = (box.y0 + box.y1) / 2;
  let lo = 0.02, hi = 1.2, best = null;
  for (let i = 0; i < 24; i++) {
    const s = (lo + hi) / 2;
    const p = { cx: bcx, cy: bcy, ax, az, s, fx: w / 2, fy: fitH / 2 };
    let b;
    for (let k = 0; k < 4; k++) {
      b = bbox(p, w, fitH, P);
      p.cx += bcx - (b.x0 + b.x1) / 2;
      p.cy += bcy - (b.y0 + b.y1) / 2;
    }
    b = bbox(p, w, fitH, P);
    if (b.x1 - b.x0 <= box.x1 - box.x0 && b.y1 - b.y0 <= box.y1 - box.y0) { lo = s; best = p; } else hi = s;
  }
  return best ?? { cx: bcx, cy: bcy, ax, az, s: 0.2, fx: w / 2, fy: fitH / 2 };
}

const mixPose = (a, b, e, ef, er) => ({
  cx: lerp(a.cx, b.cx, ef), cy: lerp(a.cy, b.cy, ef),
  fx: lerp(a.fx, b.fx, ef), fy: lerp(a.fy, b.fy, ef),
  ax: lerp(a.ax, b.ax, er), az: lerp(a.az, b.az, er),
  s: a.s * Math.pow(b.s / a.s, e), // zoom géométrique : vitesse perçue constante
});

const blockTag = (b) => (b.tagName === 'SECTION' ? `#${b.id}` : `<${b.tagName.toLowerCase()}>`);
const blockTitle = (b) => {
  if (b.tagName === 'NAV') return 'navigation';
  if (b.tagName === 'FOOTER') return 'pied de page';
  if (b.id === 'top') return 'accueil';
  return (b.querySelector('h2')?.textContent || b.id).trim().toLowerCase();
};

function logLine(strong, rest) {
  const li = document.createElement('li');
  const b = document.createElement('b');
  b.textContent = strong;
  const s = document.createElement('span');
  s.textContent = rest;
  li.append(b, ' ', s);
  el.log.append(li);
}

/** Le plan : fond quadrillé + un cadre et une étiquette par bloc, en coordonnées de la page. */
function blueprint(blocks, W, H, s) {
  const bp = document.createElement('div');
  bp.className = 'bp';
  bp.setAttribute('aria-hidden', 'true');
  bp.style.height = `${H}px`;
  bp.style.setProperty('--lw', `${Math.max(1, 1.1 / s).toFixed(2)}px`);
  bp.style.setProperty('--cell', `${Math.round(44 / s)}px`);
  bp.style.setProperty('--fs', `${(11 / s).toFixed(1)}px`);
  bp.style.setProperty('--pad', `${(12 / s).toFixed(1)}px`);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const inset = 5 / s;
  const rects = blocks.map((b, i) => {
    const r = document.createElementNS(NS, 'rect');
    const top = b.offsetTop, h = b.offsetHeight;
    r.setAttribute('x', inset);
    r.setAttribute('y', top + inset);
    r.setAttribute('width', Math.max(0, W - 2 * inset));
    r.setAttribute('height', Math.max(0, h - 2 * inset));
    r.setAttribute('pathLength', '1');
    r.style.transitionDelay = `${i * 70}ms`;
    svg.append(r);
    const label = document.createElement('p');
    label.className = 'bp__label';
    label.style.top = `${top}px`;
    const n = document.createElement('span');
    n.textContent = ` ${blockTitle(b)}`;
    label.append(blockTag(b), n);
    bp.append(label);
    return r;
  });
  bp.prepend(svg);
  return { bp, rects };
}

function fillMeters(on) {
  el.site.querySelectorAll('.meter i').forEach((bar) => {
    if (on) { bar.style.transform = `translateX(${bar.dataset.level - 100}%)`; return; }
    bar.style.transition = 'none';
    bar.style.transform = '';
    void bar.offsetWidth;
    bar.style.transition = '';
  });
}

async function build() {
  el.folder.classList.add('is-open');
  el.status.textContent = 'Construction du site…';
  const blocks = [$('.nav', el.site), ...el.site.querySelectorAll('main > section'), $('.site-footer', el.site)].filter(Boolean);

  if (reduced) {
    await wait(350);
    return;
  }

  // La page passe en « maquette 3D » : chaque bloc attend au-dessus du plan
  blocks.forEach((b) => b.classList.add('b-block', 'b-wait'));
  $('.nav', el.site)?.style.setProperty('--rest', '2px'); // la barre de navigation reste au-dessus de l'accueil
  html.classList.replace('ph-desk', 'ph-build');
  const vw = innerWidth, vh = innerHeight;
  const W = el.site.offsetWidth, H = el.site.offsetHeight;
  const P = Math.round(Math.max(vw, vh) * 2.2);
  el.cam.style.setProperty('--persp', `${P}px`);
  const fitH = Math.min(H, Math.max(vw * 4.2, vh * 2.3)); // sur téléphone, on cadre le début de la page
  const iso = fitIso(W, fitH, P);
  const ico = $('.folder__icon', el.folder).getBoundingClientRect();
  const start = { cx: ico.left + ico.width / 2, cy: ico.top + ico.height / 2, ax: 0, az: 0, s: iso.s * 0.08, fx: W / 2, fy: iso.fy };
  const final = { cx: vw / 2, cy: vh / 2, ax: 0, az: 0, s: 1, fx: W / 2, fy: vh / 2 };

  const { bp, rects } = blueprint(blocks, W, H, iso.s);
  el.site.prepend(bp);
  el.site.style.setProperty('--sw', `${(2.4 / iso.s).toFixed(1)}px`);
  el.site.style.setProperty('--drop', `${Math.round(Math.min(1400, 280 / iso.s))}px`);
  el.site.style.transform = camCSS(start);
  el.log.textContent = '';
  logLine('›', `index.html : ${blocks.length} blocs à assembler`);
  await frame();
  await frame();

  // Chronologie (ms) : plan 250–1150, chutes 950–3700, redressement 3650–5000
  const D0 = 950, D1 = 3700, DUR = 560;
  const step = (D1 - DUR - D0) / Math.max(1, blocks.length - 1);
  const drops = blocks.map((b, i) => ({ b, i, at: D0 + i * step, dropped: false, landed: false }));
  const f = {};
  await play(BUILD_MS, (t) => {
    t = Math.min(t, FREEZE);
    // caméra : sortie du dossier → vue axonométrique (qui dérive doucement) → face à l'accueil
    const drift = seg(t, 1150, 3650);
    const isoNow = { ...iso, az: iso.az + 4 * drift, s: iso.s * (1 + 0.05 * drift) };
    let p = mixPose(start, isoNow, easeOut(seg(t, 200, 1150)), easeOut(seg(t, 200, 1100)), easeInOut(seg(t, 300, 1150)));
    if (t > 3650) p = mixPose(p, final, easeInOut(seg(t, 3650, BUILD_MS)), easeInOut(seg(t, 3650, 4650)), easeInOut(seg(t, 3650, 4800)));
    el.site.style.transform = t >= BUILD_MS ? 'none' : camCSS(p);

    if (t >= 250 && !f.bp) { f.bp = true; bp.classList.add('is-on'); }
    if (t >= 450 && !f.draw) { f.draw = true; bp.classList.add('is-drawn'); logLine('›', 'plan de la page tracé'); }
    for (const d of drops) {
      if (!d.dropped && t >= d.at) { d.dropped = true; d.b.classList.remove('b-wait'); }
      if (!d.landed && t >= d.at + DUR * 0.75) {
        d.landed = true;
        d.b.classList.add('b-hit');
        rects[d.i].classList.add('is-hit');
        const n = d.b.querySelectorAll('li').length;
        logLine(`✓ ${blockTag(d.b)}`, `${blockTitle(d.b)}${n ? `, ${n} élément${n > 1 ? 's' : ''}` : ''}`);
        if (d.b.id === 'competences') fillMeters(true);
      }
    }
    if (t >= 3650 && !f.out) { f.out = true; bp.classList.remove('is-on'); el.top.classList.add('is-quiet'); }
    if (t >= 3700 && !f.scope) { f.scope = true; window.siteHero?.startScope(); }
    if (t >= 3800 && !f.ready) { f.ready = true; logLine('✓', 'site prêt'); }
    if (t >= 3950 && !f.scramble) { f.scramble = true; window.siteHero?.scramble(); }
    if (t >= 4250 && !f.hud) { f.hud = true; el.hud.classList.add('is-out'); }
    const k = seg(t, 700, 3800);
    el.hudCount.textContent = Math.round(k * 100);
    el.bar.style.transform = `scaleX(${k.toFixed(4)})`;
  });
  if (FREEZE < BUILD_MS) await new Promise(() => {}); // débogage : on reste figé
}

// ─────────────────────────────────────────────────────────────
//  Fin : la page redevient un site normal (même rendu que la dernière image)
// ─────────────────────────────────────────────────────────────
function resetSite() {
  el.site.style.transform = '';
  el.site.querySelectorAll('.b-block').forEach((b) => {
    b.classList.remove('b-block', 'b-wait', 'b-hit');
    b.style.removeProperty('--rest');
  });
  $('.bp', el.site)?.remove();
  el.site.style.removeProperty('--sw');
  el.site.style.removeProperty('--drop');
  el.cam.style.removeProperty('--persp');
  fillMeters(false); // les jauges se rempliront au défilement, comme avant
}

function finish() {
  if (finished) return;
  finished = true;
  aborted = true;
  resetSite();
  html.classList.remove('intro-on', 'is-leaving', 'ph-load', 'ph-mac', 'ph-dive', 'ph-desk', 'ph-build');
  html.classList.add('intro-done');
  // intro vue (ou passée) : les visites suivantes arrivent directement sur le site
  try { localStorage.setItem('intro-vue', '1'); } catch { /* stockage indisponible : l'intro sera rejouée */ }
  if (params.has('intro')) {
    params.delete('intro');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
  }
  el.cam.inert = false;
  el.cam.removeAttribute('aria-hidden');
  window.scrollTo({ top: 0, behavior: 'instant' });
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash) document.getElementById(hash)?.scrollIntoView({ behavior: 'instant' });
  window.siteHero?.boot();
  window.dispatchEvent(new Event('site:ready'));
  document.getElementById('contenu')?.focus({ preventScroll: true });
  el.status.textContent = 'Site prêt.';
  window.removeEventListener('resize', onResize);
  window.removeEventListener('keydown', onKey);
  dev?.dispose();
  dev = null;
  setTimeout(() => [el.loader, el.skip, el.mac, el.desk, el.top].forEach((e) => e?.remove()), 50);
}

/** « Passer l'intro » ou Échap : on n'enferme jamais le visiteur. */
function skip() {
  if (finished || aborted) return;
  aborted = true;
  if (html.classList.contains('ph-build')) return finish();
  html.classList.add('is-leaving');
  window.siteHero?.boot();
  setTimeout(finish, 420);
}
function onKey(e) { if (e.key === 'Escape') skip(); }

// ─────────────────────────────────────────────────────────────
//  Déroulé
// ─────────────────────────────────────────────────────────────
async function main() {
  el.vscreen.classList.add(`vs-${DEVICE}`);
  el.mac.setAttribute('aria-label', `Introduction : connectez-vous ${AU[DEVICE]}`);
  el.cam.inert = true;
  el.cam.setAttribute('aria-hidden', 'true');
  history.scrollRestoration = 'manual';
  clock();
  setInterval(clock, 5000);
  sizeScreen();
  el.skip.addEventListener('click', skip);
  window.addEventListener('keydown', onKey);

  dev = await load();
  if (aborted) return;
  sizeScreen(); // proportions de la dalle de l'appareil
  window.addEventListener('resize', onResize);
  if (finePointer && !reduced) el.mac.addEventListener('pointermove', onPointer);

  await reveal();
  if (aborted) return;
  el.status.textContent = `Écran de connexion ${DU[DEVICE]} : ${coarse ? 'touchez' : 'cliquez sur'} « Se connecter ».`;
  await waitClick(el.vscreen);
  if (aborted) return;
  await signIn();
  if (aborted) return;
  await enterComputer();
  if (aborted) return;
  el.folder.focus({ preventScroll: true });
  await waitClick(el.folder);
  if (aborted) return;
  await build();
  finish();
}

if (html.classList.contains('intro-on')) {
  main().catch((err) => {
    console.error('[intro]', err);
    finish();
  });
}
