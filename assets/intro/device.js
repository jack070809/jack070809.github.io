// Appareil 3D (three.js, aucun fichier 3D : tout est construit ici), en gris sidéral :
//   MacBook sur ordinateur, iPad sur tablette, iPhone sur téléphone.
//  - setOpen(p)    : apparition (0 → 1) : le couvercle du MacBook s'ouvre, l'iPad / l'iPhone pivote face à nous
//  - setScreen(v)  : la dalle s'allume
//  - setPointer()  : parallaxe à la souris (la caméra tourne légèrement)
//  - onFrame(quad) : à chaque image, les 4 coins de la dalle en pixels ;
//                    intro.js y « colle » l'écran HTML (#vscreen) avec un matrix3d
//  - dive(ms)      : la caméra plonge face à la dalle jusqu'à ce qu'elle couvre tout l'écran
//                    (dive(ms, null, 0.6) : elle s'en rapproche seulement, pour lire la saisie)
import {
  WebGLRenderer, Scene, PerspectiveCamera, PMREMGenerator, RoomEnvironment, ACESFilmicToneMapping,
  Group, Mesh, InstancedMesh, Object3D, Shape, ExtrudeGeometry, ShapeGeometry, PlaneGeometry, BoxGeometry,
  CylinderGeometry, MeshPhysicalMaterial, MeshStandardMaterial, MeshBasicMaterial, DirectionalLight, PointLight,
  CanvasTexture, Vector3, Quaternion, Matrix4,
} from 'three';

const DEG = Math.PI / 180;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

export const DEVICE_NAMES = { mac: 'MacBook', tablet: 'iPad', phone: 'iPhone' };

/**
 * kind : 'mac' | 'tablet' | 'phone' ; portrait : iPad tenu en portrait (fenêtre plus haute que large).
 */
export function createDevice({ kind = 'mac', portrait = false, canvas, onFrame = () => {}, reduced = false }) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  scene.environmentIntensity = 0.85;
  room.dispose?.();
  pmrem.dispose();

  const camera = new PerspectiveCamera(28, 1, 1, 2000);
  const m = materials();
  const spec = kind === 'phone' ? buildPhone(m) : kind === 'tablet' ? buildTablet(m, portrait) : buildMac(m);
  scene.add(spec.group);

  // Lumière de l'écran allumé (éclaire le clavier du MacBook)
  const glow = new PointLight('#a9bdff', 0, 70, 2);
  if (spec.glowLocal) {
    glow.position.copy(spec.glowLocal);
    spec.screenParent.add(glow);
  }

  // Ombre de contact (dégradé doux) : la scène est transparente, l'ombre assombrit le fond CSS
  const shadowTex = radialTexture();
  for (const s of spec.shadows) {
    const sh = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: s.o, depthWrite: false }));
    sh.rotation.x = -Math.PI / 2;
    sh.scale.set(s.w, s.d, 1);
    sh.position.set(0, -0.01 - s.o * 0.01, s.z);
    scene.add(sh);
  }

  // Lumières : principale, contre-jour ambré (la couleur du site), appoint bleuté.
  // Le gris sidéral est sombre : on éclaire un peu plus fort que pour un aluminium clair.
  const key = new DirectionalLight('#ffffff', 2);
  key.position.set(-30, 60, 40);
  const rim = new DirectionalLight('#ffb23f', 3);
  rim.position.set(28, 26, -60);
  const fill = new DirectionalLight('#8ea8ff', 1);
  fill.position.set(45, 12, 30);
  scene.add(key, rim, fill);

  // ── État
  let openP = 1, screenV = 0, introK = 1, baseDist = 80;
  const ptr = { x: 0, y: 0 }, cur = { x: 0, y: 0 };
  let dive = null;
  let last = 0, running = false;
  const tmp = new Vector3(), tmp2 = new Vector3(), tmp3 = new Vector3();

  function setOpen(p) {
    openP = clamp(p);
    spec.setOpen(openP);
  }
  setOpen(1);

  function restPose(time, dt) {
    const a = 1 - Math.exp(-dt / 280);
    cur.x += (ptr.x - cur.x) * a;
    cur.y += (ptr.y - cur.y) * a;
    const idle = reduced ? 0 : Math.sin(time / 4200) * 1.4 * DEG;
    const k = easeOut(introK);
    const yaw = cur.x * 9 * DEG + idle - (1 - k) * 14 * DEG;
    const pitch = (spec.pitch + cur.y * 5) * DEG - (1 - k) * 8 * DEG;
    const dist = baseDist * (1 + (1 - k) * 0.3);
    const T = spec.target;
    camera.up.set(0, 1, 0);
    camera.position.set(
      T.x + dist * Math.sin(yaw) * Math.cos(pitch),
      T.y + dist * Math.sin(pitch),
      T.z + dist * Math.cos(yaw) * Math.cos(pitch),
    );
    camera.lookAt(T);
  }

  /** Coins de la dalle dans le monde, centre, normale (vers l'utilisateur) et « haut ». */
  function screenFrame() {
    scene.updateMatrixWorld(true);
    const c = spec.corners.map((v) => v.clone().applyMatrix4(spec.screenParent.matrixWorld));
    const center = new Vector3().addVectors(c[0], c[3]).multiplyScalar(0.5);
    const right = new Vector3().subVectors(c[1], c[0]).normalize();
    const up = new Vector3().subVectors(c[0], c[2]).normalize();
    const normal = new Vector3().crossVectors(right, up).normalize();
    return { c, center, up, normal };
  }

  function quad() {
    const { c, center, normal } = screenFrame();
    camera.updateMatrixWorld();
    if (normal.dot(tmp.subVectors(camera.position, center)) <= 0.01) return null; // dalle vue de dos
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const out = [];
    for (const v of c) {
      tmp2.copy(v).applyMatrix4(camera.matrixWorldInverse);
      if (tmp2.z > -camera.near) return null; // derrière la caméra
      tmp3.copy(v).project(camera);
      out.push({ x: ((tmp3.x + 1) / 2) * w, y: ((1 - tmp3.y) / 2) * h });
    }
    return out;
  }

  /** Pose finale de la plongée : face à la dalle, qui couvre exactement l'écran. */
  function diveTarget(amount = 1, from = null) {
    const { center, up, normal } = screenFrame();
    const t = Math.tan((camera.fov * DEG) / 2);
    const D = spec.display;
    const d = Math.min(D.h / (2 * t), D.w / (2 * t * camera.aspect)) * 0.985;
    const pos = center.clone().addScaledVector(normal, d);
    const q = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(pos, center, up));
    if (amount >= 1 || !from) return { pos, q };
    // à mi-chemin : la caméra se rapproche de l'écran sans y entrer
    return {
      pos: from.pos.clone().lerp(pos, amount),
      q: from.q.clone().slerp(q, amount),
    };
  }
  const pose = () => ({ pos: camera.position.clone(), q: camera.quaternion.clone() });

  function tick(now) {
    const dt = last ? Math.min(now - last, 64) : 16;
    last = now;
    if (dive) {
      const p = clamp((now - dive.t0) / dive.ms);
      const e = easeInOut(p);
      camera.position.lerpVectors(dive.from.pos, dive.to.pos, e);
      camera.quaternion.slerpQuaternions(dive.from.q, dive.to.q, e);
      dive.onProgress?.(p);
      if (p >= 1) { dive.done = true; queueMicrotask(dive.resolve); }
    } else {
      restPose(now, dt);
    }
    glow.intensity = screenV * 140 * openP;
    m.panel.color.setRGB(0.016 + screenV * 0.06, 0.024 + screenV * 0.09, 0.05 + screenV * 0.2);
    renderer.render(scene, camera);
    onFrame(screenV > 0.001 && spec.screenOk(openP) ? quad() : null);
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // distance qui cadre l'appareil (part de la largeur / hauteur de la fenêtre propre à chaque appareil)
    const t = Math.tan((camera.fov * DEG) / 2);
    const f = spec.frac(camera.aspect);
    const dW = spec.fit.w / 2 / (t * camera.aspect * f.w);
    const dH = spec.fit.h / 2 / (t * f.h);
    baseDist = Math.max(dW, dH);
    if (dive) {
      if (dive.amount < 1) { restPose(performance.now(), 16); camera.updateMatrixWorld(); dive.from = pose(); }
      dive.to = diveTarget(dive.amount, dive.from);
      if (dive.done) {
        camera.position.copy(dive.to.pos);
        camera.quaternion.copy(dive.to.q);
      }
    }
  }
  resize();

  /** Positions à l'écran (px) du haut et du pied de l'appareil, caméra au repos, appareil de face. */
  function anchors() {
    const saved = { p: openP, k: introK, x: cur.x, y: cur.y };
    setOpen(1); introK = 1; cur.x = 0; cur.y = 0;
    restPose(0, 16);
    camera.updateMatrixWorld();
    scene.updateMatrixWorld(true);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const px = (v) => { const p = v.clone().project(camera); return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h }; };
    const out = { lidTop: px(spec.top()), hinge: px(spec.base()) };
    setOpen(saved.p); introK = saved.k; cur.x = saved.x; cur.y = saved.y;
    return out;
  }

  // Compile les shaders tout de suite (évite un à-coup à l'apparition)
  restPose(0, 16);
  renderer.compile(scene, camera);
  renderer.render(scene, camera);

  return {
    kind,
    name: DEVICE_NAMES[kind],
    ratio: spec.display.w / spec.display.h,     // largeur / hauteur de la dalle
    radius: spec.display.r / spec.display.w,     // rayon des coins de la dalle, en part de sa largeur
    setOpen,
    setScreen: (v) => { screenV = clamp(v); },
    setIntro: (k) => { introK = clamp(k); },
    setPointer: (x, y) => { ptr.x = clamp(x, -0.5, 0.5); ptr.y = clamp(y, -0.5, 0.5); },
    anchors,
    resize,
    /** Plongée vers l'écran ; amount < 1 s'arrête en chemin (rapprochement pendant la saisie). */
    dive(ms, onProgress, amount = 1) {
      return new Promise((resolve) => {
        camera.updateMatrixWorld();
        const from = pose();
        dive = { t0: performance.now(), ms, onProgress, resolve, amount, from, to: diveTarget(amount, from) };
      });
    },
    start() { if (!running) { running = true; last = 0; renderer.setAnimationLoop(tick); } },
    stop() { running = false; renderer.setAnimationLoop(null); },
    dispose() {
      this.stop();
      scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
      shadowTex.dispose();
      scene.environment?.dispose();
      renderer.dispose();
    },
  };
}

// ─────────────────────────────────────────────────────────────
//  Matériaux (gris sidéral)
// ─────────────────────────────────────────────────────────────
function materials() {
  return {
    alu: new MeshPhysicalMaterial({ color: '#47494d', metalness: 1, roughness: 0.42, clearcoat: 0.18, clearcoatRoughness: 0.5 }),
    aluEdge: new MeshPhysicalMaterial({ color: '#37393d', metalness: 1, roughness: 0.42 }),
    pad: new MeshPhysicalMaterial({ color: '#515358', metalness: 0.85, roughness: 0.22, clearcoat: 0.6, clearcoatRoughness: 0.2 }),
    frame: new MeshPhysicalMaterial({ color: '#4d4f54', metalness: 1, roughness: 0.28, clearcoat: 0.3, clearcoatRoughness: 0.3 }),
    backGlass: new MeshPhysicalMaterial({ color: '#303236', metalness: 0.25, roughness: 0.55, clearcoat: 0.7, clearcoatRoughness: 0.35 }),
    key: new MeshStandardMaterial({ color: '#0e0f12', roughness: 0.6, metalness: 0.15 }),
    // verre noir de l'écran : non éclairé (les sources très vives du décor le blanchissaient)
    glass: new MeshBasicMaterial({ color: '#050609' }),
    panel: new MeshBasicMaterial({ color: '#04060c', toneMapped: false }),
    dark: new MeshStandardMaterial({ color: '#1d1f23', metalness: 0.85, roughness: 0.4 }),
    lens: new MeshPhysicalMaterial({ color: '#05060a', metalness: 0.2, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.02 }),
  };
}

// ─────────────────────────────────────────────────────────────
//  MacBook (13 pouces) : base + clavier + trackpad + couvercle qui s'ouvre
// ─────────────────────────────────────────────────────────────
function buildMac(m) {
  const BASE = { w: 30.4, d: 21.5, h: 0.62, r: 0.95 };
  const LID = { d: 21.2, t: 0.42 };
  const D = { w: 28.6, h: 17.875, r: 0.3, top: 0.7 }; // dalle 16:10, à 0,7 cm du haut du couvercle
  const OPEN = 108;
  const PIVOT = new Vector3(0, BASE.h + 0.12, -BASE.d / 2 + 0.6);

  const group = new Group();
  group.add(new Mesh(slab(BASE.w, BASE.d, BASE.h, BASE.r), m.alu));

  // Clavier : 76 touches en une seule InstancedMesh
  const keys = keyboardLayout(BASE);
  const keyMesh = new InstancedMesh(new BoxGeometry(1, 1, 1), m.key, keys.length);
  const o = new Object3D();
  keys.forEach((k, i) => {
    o.position.set(k.x, BASE.h + 0.045, k.z);
    o.scale.set(k.w, 0.09, k.d);
    o.updateMatrix();
    keyMesh.setMatrixAt(i, o.matrix);
  });
  group.add(keyMesh);

  // Trackpad avec un liseré plus sombre
  const padEdge = flat(roundedRect(14.4, 8.8, 0.62), m.aluEdge);
  padEdge.position.set(0, BASE.h + 0.002, 6.15);
  const padTop = flat(roundedRect(14.2, 8.6, 0.55), m.pad);
  padTop.position.set(0, BASE.h + 0.004, 6.15);
  group.add(padEdge, padTop);

  // Charnière
  const hinge = new Mesh(new CylinderGeometry(0.36, 0.36, 25.6, 28), m.dark);
  hinge.rotation.z = Math.PI / 2;
  hinge.position.set(0, BASE.h - 0.02, PIVOT.z - 0.15);
  group.add(hinge);

  // Couvercle : pivote autour de la charnière (repère local : +z vers le haut de l'écran,
  // la face « écran » regarde -y quand le couvercle est fermé)
  const lid = new Group();
  lid.position.copy(PIVOT);
  group.add(lid);
  const shell = slab(BASE.w, LID.d, LID.t, BASE.r);
  shell.translate(0, 0, LID.d / 2);
  lid.add(new Mesh(shell, m.alu));
  const bezel = new ShapeGeometry(roundedRect(BASE.w - 0.24, LID.d - 0.24, BASE.r - 0.1), 24);
  bezel.rotateX(Math.PI / 2);
  bezel.translate(0, -0.006, LID.d / 2);
  lid.add(new Mesh(bezel, m.glass));
  const zc = LID.d - D.top - D.h / 2; // centre de la dalle
  const display = new PlaneGeometry(D.w, D.h);
  display.rotateX(Math.PI / 2);
  display.translate(0, -0.012, zc);
  lid.add(new Mesh(display, m.panel));
  const yS = -0.014;
  const corners = [
    new Vector3(-D.w / 2, yS, zc + D.h / 2),
    new Vector3(D.w / 2, yS, zc + D.h / 2),
    new Vector3(-D.w / 2, yS, zc - D.h / 2),
    new Vector3(D.w / 2, yS, zc - D.h / 2),
  ];

  return {
    group, screenParent: lid, corners, display: D,
    target: new Vector3(0, 9.6, -5), pitch: 16,
    fit: { w: BASE.w, h: 26 },
    frac: (a) => ({ w: a < 0.8 ? 0.86 : a < 1.25 ? 0.64 : 0.43, h: 0.52 }),
    glowLocal: new Vector3(0, -7.5, 1.2), // devant le bas de l'écran : éclaire le clavier, pas le cadre
    shadows: [{ w: 52, d: 40, z: -1, o: 0.75 }, { w: 36, d: 27, z: 0, o: 0.9 }],
    setOpen: (p) => { lid.rotation.x = -p * OPEN * DEG; },
    screenOk: (p) => p > 0.55,
    top: () => new Vector3(0, 0, LID.d).applyMatrix4(lid.matrixWorld),
    base: () => PIVOT.clone(),
  };
}

// ─────────────────────────────────────────────────────────────
//  iPhone et iPad : une « ardoise » debout, légèrement inclinée vers l'arrière,
//  avec son bloc photo au dos (visible pendant qu'elle pivote à l'apparition)
// ─────────────────────────────────────────────────────────────
function buildPhone(m) {
  const w = 7.15, h = 14.75, d = 0.83, bezel = 0.27;
  const D = { w: w - 2 * bezel, h: h - 2 * bezel, r: 0.95, y: h / 2 };
  const spec = buildSlate(m, {
    w, h, d, r: 1.15, bevel: 0.2, lean: 5, shell: m.frame, back: m.backGlass, display: D,
    camera: { size: 3.6, r: 0.95, depth: 0.12, inset: 0.42, mat: m.backGlass, lenses: [[-0.88, 0.88, 0.62], [-0.88, -0.88, 0.62], [0.92, 0, 0.62]] },
    buttons: [[-1, h * 0.79, 0.75], [-1, h * 0.7, 1.35], [-1, h * 0.6, 1.35], [1, h * 0.68, 2.2]],
  });
  return {
    ...spec,
    target: new Vector3(0, h / 2 + 0.2, -0.4), pitch: 6,
    fit: { w: w * 1.05, h: h * 1.03 },
    frac: (a) => (a < 0.8 ? { w: 0.6, h: 0.62 } : { w: 0.4, h: 0.68 }),
    shadows: [{ w: w * 1.9, d: 9, z: -0.6, o: 0.55 }, { w: w * 1.2, d: 2.4, z: -0.2, o: 0.85 }],
  };
}

function buildTablet(m, portrait) {
  const L = 24.76, S = 17.85, d = 0.61, bezel = 0.95, lean = 10;
  const w = portrait ? S : L, h = portrait ? L : S;
  const D = { w: w - 2 * bezel, h: h - 2 * bezel, r: 0.85, y: h / 2 };
  const spec = buildSlate(m, {
    w, h, d, r: 1.3, bevel: 0.16, lean, shell: m.alu, back: null, display: D, frontCamera: true,
    camera: { size: 2.1, r: 0.62, depth: 0.1, inset: 0.75, mat: m.alu, lenses: [[0, 0, 0.52]] },
    buttons: [[0, h, 2.2, 'top'], [1, h * 0.8, 1.6], [1, h * 0.7, 1.6]],
  });
  return {
    ...spec,
    target: new Vector3(0, (h / 2) * Math.cos(lean * DEG), -(h / 2) * Math.sin(lean * DEG)), pitch: 9,
    fit: { w: w * 1.04, h: h * 1.04 },
    frac: (a) => (a < 0.8 ? { w: 0.74, h: 0.58 } : a < 1.25 ? { w: 0.66, h: 0.58 } : { w: 0.56, h: 0.6 }),
    shadows: [{ w: w * 1.5, d: 12, z: -1.5, o: 0.55 }, { w: w * 1.08, d: 2.6, z: -0.3, o: 0.85 }],
  };
}

/** Ardoise debout (pied en y = 0), écran vers +z, inclinée de `lean` degrés vers l'arrière. */
function buildSlate(m, o) {
  const group = new Group(); // pivote sur lui-même pendant l'apparition
  const body = new Group();  // incliné vers l'arrière
  body.rotation.x = -o.lean * DEG;
  group.add(body);
  const add = (geo, mat) => body.add(new Mesh(geo, mat));

  // Coque (les arêtes arrondies font le cadre)
  const b = o.bevel;
  const shell = new ExtrudeGeometry(roundedRect(o.w - 2 * b, o.h - 2 * b, o.r - b), {
    depth: o.d - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 6, curveSegments: 28,
  });
  shell.translate(0, o.h / 2, -o.d / 2 + b);
  add(shell, o.shell);

  // Verre avant noir, puis la dalle (aux coins arrondis, comme l'écran HTML posé dessus)
  const front = new ShapeGeometry(roundedRect(o.w - 0.1, o.h - 0.1, o.r - 0.05), 28);
  front.translate(0, o.h / 2, o.d / 2 + 0.002);
  add(front, m.glass);
  const D = o.display;
  const disp = new ShapeGeometry(roundedRect(D.w, D.h, D.r), 20);
  disp.translate(0, D.y, o.d / 2 + 0.004);
  add(disp, m.panel);
  const zf = o.d / 2 + 0.006;
  const corners = [
    new Vector3(-D.w / 2, D.y + D.h / 2, zf),
    new Vector3(D.w / 2, D.y + D.h / 2, zf),
    new Vector3(-D.w / 2, D.y - D.h / 2, zf),
    new Vector3(D.w / 2, D.y - D.h / 2, zf),
  ];
  if (o.frontCamera) {
    const dot = new CylinderGeometry(0.13, 0.13, 0.02, 20);
    dot.rotateX(Math.PI / 2);
    dot.translate(0, D.y + D.h / 2 + (o.h - D.y - D.h / 2) / 2, o.d / 2 + 0.004);
    add(dot, m.lens);
  }

  // Dos en verre dépoli (iPhone) ; l'iPad garde son dos en aluminium
  if (o.back) {
    const back = new ShapeGeometry(roundedRect(o.w - 0.32, o.h - 0.32, o.r - 0.14), 28);
    back.rotateY(Math.PI);
    back.translate(0, o.h / 2, -o.d / 2 - 0.002);
    add(back, o.back);
  }

  // Bloc photo, en haut à gauche vu de dos
  const c = o.camera;
  const bump = new ExtrudeGeometry(roundedRect(c.size, c.size, c.r), {
    depth: c.depth, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3, curveSegments: 16,
  });
  bump.rotateY(Math.PI);
  const cx = o.w / 2 - c.inset - c.size / 2, cy = o.h - c.inset - c.size / 2;
  bump.translate(cx, cy, -o.d / 2);
  add(bump, c.mat);
  for (const [lx, ly, lr] of c.lenses) {
    const ring = new CylinderGeometry(lr, lr, 0.16, 32);
    ring.rotateX(Math.PI / 2);
    ring.translate(cx + lx, cy + ly, -o.d / 2 - c.depth - 0.06);
    add(ring, m.dark);
    const glass = new CylinderGeometry(lr * 0.7, lr * 0.7, 0.17, 32);
    glass.rotateX(Math.PI / 2);
    glass.translate(cx + lx, cy + ly, -o.d / 2 - c.depth - 0.065);
    add(glass, m.lens);
  }

  // Boutons sur la tranche
  for (const [side, y, len, edge] of o.buttons) {
    const g = edge === 'top' ? new BoxGeometry(len, 0.12, 0.3) : new BoxGeometry(0.12, len, 0.3);
    if (edge === 'top') g.translate(o.w * 0.3, o.h + 0.03, 0);
    else g.translate(side * (o.w / 2 + 0.03), y, 0);
    add(g, m.aluEdge); // plus sombre que la coque : sinon ils ressortent presque blancs
  }

  const lift = o.h * 0.06;
  return {
    group, screenParent: body, corners, display: D,
    setOpen: (p) => { group.rotation.y = -(1 - p) * 2.5; group.position.y = (1 - p) * lift; },
    screenOk: (p) => p > 0.3,
    top: () => new Vector3(0, o.h, 0).applyMatrix4(body.matrixWorld),
    base: () => new Vector3(0, 0, 0).applyMatrix4(group.matrixWorld),
  };
}

// ─────────────────────────────────────────────────────────────
//  Géométrie
// ─────────────────────────────────────────────────────────────

function roundedRect(w, h, r) {
  const s = new Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

/** Dalle à plat (plan XZ), épaisseur h vers +Y, angles arrondis r, arêtes adoucies. */
function slab(w, d, h, r, b = 0.13) {
  const g = new ExtrudeGeometry(roundedRect(w - 2 * b, d - 2 * b, r - b), {
    depth: h - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 5, curveSegments: 20,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, b, 0);
  return g;
}

/** Forme posée à plat, face vers le haut. */
function flat(shape, mat) {
  const g = new ShapeGeometry(shape, 20);
  g.rotateX(-Math.PI / 2);
  return new Mesh(g, mat);
}

/** Disposition simplifiée d'un clavier de portable (largeurs en unités de touche). */
function keyboardLayout(BASE) {
  const U = 1.86, GAP = 0.19, ROW0 = 1.0;
  const rows = [
    { h: ROW0, keys: Array(14).fill(14.5 / 14) },
    { h: U, keys: [...Array(13).fill(1), 1.5] },
    { h: U, keys: [1.5, ...Array(13).fill(1)] },
    { h: U, keys: [1.75, ...Array(11).fill(1), 1.75] },
    { h: U, keys: [2.25, ...Array(10).fill(1), 2.25] },
    { h: U, keys: [1, 1, 1, 1.25, 5, 1.25, 1, 'arrows'] },
  ];
  const width = 14.5 * U;
  const out = [];
  let z = -BASE.d / 2 + 1.3;
  for (const row of rows) {
    let x = -width / 2;
    for (const k of row.keys) {
      if (k === 'arrows') {
        const kw = U - GAP, half = (row.h - GAP * 1.5) / 2;
        out.push({ x: x + U / 2, z: z + row.h / 2, w: kw, d: row.h - GAP });
        out.push({ x: x + U * 1.5, z: z + GAP / 2 + half / 2, w: kw, d: half });
        out.push({ x: x + U * 1.5, z: z + row.h - GAP / 2 - half / 2, w: kw, d: half });
        out.push({ x: x + U * 2.5, z: z + row.h / 2, w: kw, d: row.h - GAP });
        x += 3 * U;
        continue;
      }
      out.push({ x: x + (k * U) / 2, z: z + row.h / 2, w: k * U - GAP, d: row.h - GAP });
      x += k * U;
    }
    z += row.h;
  }
  return out;
}

/** Dégradé radial noir → transparent, pour l'ombre de contact. */
function radialTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,0.8)');
  grad.addColorStop(0.45, 'rgba(0,0,0,0.5)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}
