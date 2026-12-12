// The red fibers from the website's opening scene ("01 The Chaos"), for the
// brand panel on the sign-up page (Rob, 2026-12-09).
//
// This is the SAME look as the website, taken from its 3D engine
// (miodio-llc, components/scene/engine.ts: buildThreads, buildAtmosphere and
// the bloom setup), with only the parts the panel needs:
//   * 340 hair-thin threads in glowing red shades (deep crimson to hot
//     orange-red), tangled in slow waves, with short packets of light
//     traveling along them and random bright sparks;
//   * the deep navy backdrop with its blue glow, the star sky with its faint
//     Milky Way, and the floating specks of dust;
//   * "bloom" (the soft glow around bright light), film-like color (ACES
//     tone mapping), and the soft vignette and fine film grain, as on the site.
// The camera stands as far from the threads as on the site, so the threads
// have the same size, spacing and brightness; the narrower panel simply shows
// less of them from left to right.
// The threads react to the cursor exactly as on the website: "fingers through
// hair" (strand-physics.ts, copied from the site). A thread the cursor's dot
// touches catches on it, bends as it is dragged, slips off and sways back.
// Left out: the task icons and the later scenes.
//
// It uses three.js (a library for drawing 3D with the graphics card). All the
// motion happens in the vertex shader (a small program the graphics card runs
// for every point of every thread), so the computer's main processor does
// almost nothing each frame.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { makeGlassEdgePass } from "./glass-edge";
import { HAIR, STRAND_GLSL, StrandContacts, applyContactParams, feelUniforms } from "./strand-physics";

// The website's camera lens, its distance from the threads, and its scene 01
// settings ("pose 0: Too much").
const FOV = 34;
const CAM_Z = 16;
const POSE = { chaos: 1.25, bright: 1.1 };
// The site's dust: specks spread through a box this big around the camera.
const DUST_R = 30;
// Where the band of threads sits, as a share of the panel's height from the
// top (upper part: the headline and the three points sit below it).
const BAND_AT = 0.27;

// The part of the site's pointer code (POINTER_GLSL in engine.ts) that the
// hair physics needs: the canvas size, an overall strength, and a helper that
// turns a push in screen pixels into a 3D offset at a point's depth.
const POINTER_GLSL = /* glsl */ `
  uniform vec2 uRes;
  uniform float uPtrAmp;
  float gPushLen;
  vec3 ptrWorld(vec4 clip, vec2 push){
    if (clip.w <= 0.0) return vec3(0.0);
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    return (right * push.x + up * push.y) * (2.0 * clip.w / (uRes.y * projectionMatrix[1][1]));
  }
`;

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

export class FiberScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 500);
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private threads: THREE.LineSegments<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private atmosphere: THREE.Mesh;
  private stars: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private dust: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private grain: ShaderPass;
  private glass: ShaderPass; // the form panel's glass (glass-edge.ts), drawn last
  // --- the cursor ("fingers through hair") ---
  private seeds: number[][] = []; // each thread's four random numbers (the same ones its shader gets)
  private contacts!: StrandContacts; // what the cursor is doing to each thread
  private feelU = feelUniforms();
  private pointer = { x: 0, y: 0, on: false }; // the cursor, px from the panel's center (y up)
  private last = { x: 0, y: 0, ok: false }; // where it was one frame ago
  private nearU!: Float32Array; // per thread: the spot nearest the cursor last frame (0..1), to start the search from
  private time = 0; // the scene clock (seconds), the same one the shaders get
  private feelT0 = 0; // when the hair physics' own clock last restarted
  private psm = new THREE.Matrix4(); // camera projection x view (scratch)
  private v3 = new THREE.Vector3(); // scratch
  private scrX = 0;
  private scrY = 0;
  private scrW = 1;
  private readonly right = new THREE.Vector3(1, 0, 0); // the camera's right and up (it never turns)
  private readonly up = new THREE.Vector3(0, 1, 0);
  private width = 0;
  private height = 0;
  /**
   * True when the computer has no real graphics card and draws 3D with the
   * main processor instead ("software rendering"). Moving fibers would make
   * the whole page slow there, so the panel shows one still frame instead.
   */
  readonly software: boolean;

  constructor(canvas: HTMLCanvasElement) {
    // Renderer: film-like tone mapping, as on the site.
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, powerPreference: "high-performance", alpha: false,
      // Keep each finished frame readable, so the liquid glass on the form can
      // copy the moving fibers that sit behind it (see auth-glass.tsx).
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.background = new THREE.Color("#040a1c"); // deep navy (Rob's palette)
    // Ask the browser which graphics device it uses (not every browser says).
    const gl = this.renderer.getContext();
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const device = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    this.software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(device);

    this.camera.position.set(0, 0, CAM_Z);
    this.atmosphere = this.buildAtmosphere();
    [this.stars, this.sky] = this.buildStars();
    this.dust = this.buildDust();
    this.threads = this.buildThreads();

    // Post-processing: draw the scene, add the glow, then convert the colors for the screen.
    this.composer = new EffectComposer(
      this.renderer,
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
    );
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.7, 0.5, 0.32); // the site's glow settings
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    // A soft vignette (darker corners, like a lens) and a fine film grain so smooth gradients never band.
    this.grain = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, t: { value: 0 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform float t; varying vec2 vUv;
        float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + t) * 43758.5453); }
        void main(){
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          vec2 q = vUv - 0.5;
          c *= 1.0 - dot(q, q) * 0.85;
          c += (h(vUv * 1000.0) - 0.5) * 0.016;
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    this.composer.addPass(this.grain);
    // Last: the form panel's glass sheet over the right side (off until setPanel is called).
    this.glass = makeGlassEdgePass();
    this.composer.addPass(this.glass);
  }

  /**
   * Where the glass form panel starts (CSS px from the left; null = no panel),
   * the page colour it is tinted with, and whether the light theme is showing.
   */
  setPanel(edgeX: number | null, color: string, light: boolean) {
    const u = this.glass.uniforms;
    u.uEdge.value = edgeX ?? -1;
    u.uBody.value.set(color);
    u.uLightMode.value = light ? 1 : 0;
  }

  /** Match the drawing to the panel's size on screen. */
  resize(width: number, height: number) {
    if (width < 1 || height < 1) return;
    this.width = width;
    this.height = height;
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    // How much of the world the panel shows (half height and half width, at the threads' depth).
    const halfH = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * CAM_Z;
    const u = this.threads.material.uniforms;
    u.uHalfW.value = halfH * aspect;
    u.uY.value = (1 - 2 * BAND_AT) * halfH; // the band's height on screen
    u.uRes.value.set(width, height);
    this.glass.uniforms.uRes.value.set(width, height);
    this.renderer.setSize(width, height, false);
    this.composer.setSize(width, height);
    this.bloom.resolution.set(width / 2, height / 2);
  }

  /** Draw one frame at time t (seconds). */
  render(t: number) {
    if (!this.width) return;
    const dt = Math.min(0.1, Math.max(0, t - this.time));
    this.time = t;
    this.threads.material.uniforms.uTime.value = t;
    this.stepHair(dt);
    this.stars.material.uniforms.uTime.value = t;
    this.dust.material.uniforms.uTime.value = t;
    this.grain.uniforms.t.value = t % 100;
    this.composer.render();
  }

  /** The cursor moved: x, y in px from the panel's top-left corner. */
  setPointer(x: number, y: number) {
    this.pointer.x = x - this.width / 2;
    this.pointer.y = this.height / 2 - y;
    this.pointer.on = true;
    this.glass.uniforms.uPtr.value.set(x, this.height - y, 1); // the glass edge's highlight follows the cursor
  }

  /** The cursor left the panel (or the window): every thread it holds lets go softly. */
  clearPointer() {
    this.pointer.on = false;
    this.glass.uniforms.uPtr.value.z = 0;
  }

  /**
   * Once per frame (the site's stepFeel, hair only): measure every thread
   * against the cursor, then let StrandContacts decide which are caught,
   * dragged, slipping off or swinging back.
   */
  private stepHair(dt: number) {
    const sc = this.contacts;
    // The physics' own clock restarts now and then while nothing moves (shaders count time with
    // about 7 digits, so a clock that never restarts gets coarse after many minutes).
    if (this.time - this.feelT0 > 600 && sc.heldCount === 0 && this.time - this.feelT0 > sc.busyUntil + 1) {
      this.feelT0 = this.time;
      sc.reset();
    }
    const now = this.time - this.feelT0;
    this.feelU.uPtrTime.value = now;
    const { x: cx, y: cy, on } = this.pointer;
    const had = this.last.ok && on;
    const move = had ? Math.hypot(cx - this.last.x, cy - this.last.y) : 0;
    applyContactParams(this.feelU, HAIR);
    this.measure(on, cx, cy);
    sc.step(now, dt, move, this.height, this.right, this.up, HAIR, on);
    this.last.x = cx;
    this.last.y = cy;
    this.last.ok = on;
  }

  /** Where a thread rests at u (0..1 along it) when the cursor leaves it alone. The same math as its shader. */
  private threadRest(seed: number[], u: number, out: THREE.Vector3) {
    const tu = this.threads.material.uniforms;
    const t = this.time;
    const W = Math.max(13, tu.uHalfW.value * 1.3);
    const xl = -W + 2 * W * u;
    const ph = seed[0] * 6.283;
    const ph2 = seed[1] * 6.283;
    const amp = tu.uChaos.value * 0.8;
    const y = tu.uY.value + (seed[0] - 0.5) * 3.8 + (Math.sin(xl * 0.55 + ph + t * 0.25) * 1.25 + Math.sin(xl * 1.3 + ph2 - t * 0.4) * 0.5) * amp;
    const z = (seed[1] - 0.5) * 6.0 + Math.cos(xl * 0.45 + ph2 + t * 0.2) * 1.4 * amp;
    return out.set(xl, y, z);
  }

  /** The same resting point on screen: px from the center (y up) into scrX / scrY, depth into scrW. */
  private threadScreen(seed: number[], u: number) {
    const p = this.threadRest(seed, u, this.v3);
    const m = this.psm.elements;
    const w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
    this.scrW = w;
    this.scrX = ((m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / w) * this.width * 0.5;
    this.scrY = ((m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / w) * this.height * 0.5;
  }

  /**
   * The site's threadContacts(): measure every thread against the cursor (cx, cy in px from the
   * center, y up) and hand the answers to StrandContacts.
   *   A free thread   : find its point straight above or below the cursor (threads run left to
   *                     right, so there is one), then how far the thread passes from the cursor.
   *   A hooked thread : measure at the spot where it is hooked.
   */
  private measure(on: boolean, cx: number, cy: number) {
    const sc = this.contacts;
    if (!on) {
      sc.d.fill(NaN);
      return;
    }
    this.camera.updateMatrixWorld();
    this.psm.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const W = Math.max(13, this.threads.material.uniforms.uHalfW.value * 1.3);
    const toWorld = 2 / (this.height * this.camera.projectionMatrix.elements[5]); // x depth = world units per px
    const DU = 0.0012; // a small step along the thread, to see which way it runs
    sc.lo = -W + 1;
    sc.hi = W - 1;
    for (let i = 0; i < sc.n; i++) {
      const seed = this.seeds[i];
      if (sc.held[i]) {
        const u = (sc.hookedSpot(i) + W) / (2 * W);
        this.threadScreen(seed, u);
        const x0 = this.scrX;
        const y0 = this.scrY;
        const w0 = this.scrW;
        this.threadScreen(seed, u + DU);
        const tx = this.scrX - x0;
        const ty = this.scrY - y0;
        const L = Math.hypot(tx, ty) || 1e-6;
        sc.nx[i] = -ty / L;
        sc.ny[i] = tx / L;
        sc.ex[i] = cx - x0;
        sc.ey[i] = cy - y0;
        sc.pxq[i] = L / (DU * 2 * W);
        sc.d[i] = 0;
        sc.tw[i] = w0 * toWorld;
        continue;
      }
      // Newton's method: slide u until the thread is straight above / below the cursor.
      let u = this.nearU[i];
      let x0 = 0;
      let y0 = 0;
      let w0 = 1;
      let tx = 1;
      let ty = 0;
      let found = false;
      for (let it = 0; it < 4; it++) {
        this.threadScreen(seed, u);
        x0 = this.scrX;
        y0 = this.scrY;
        w0 = this.scrW;
        this.threadScreen(seed, u + DU);
        tx = this.scrX - x0;
        ty = this.scrY - y0;
        const err = cx - x0;
        if (Math.abs(err) < 0.6) {
          found = true;
          break;
        }
        if (tx < 1e-4) break;
        u = Math.min(1.05, Math.max(-0.05, u + Math.max(-0.3, Math.min(0.3, (err / tx) * DU))));
      }
      this.nearU[i] = Math.min(1, Math.max(0, u));
      if (!found) {
        sc.d[i] = NaN;
        continue;
      }
      // Walk along the thread to its point nearest the cursor (twice, so a curve is followed).
      for (let it = 0; it < 2; it++) {
        const L = Math.hypot(tx, ty) || 1e-6;
        const along = ((cx - x0) * tx + (cy - y0) * ty) / L;
        u += Math.max(-0.03, Math.min(0.03, (along / L) * DU));
        this.threadScreen(seed, u);
        x0 = this.scrX;
        y0 = this.scrY;
        w0 = this.scrW;
        this.threadScreen(seed, u + DU);
        tx = this.scrX - x0;
        ty = this.scrY - y0;
      }
      const L = Math.hypot(tx, ty) || 1e-6;
      const ux = tx / L;
      const uy = ty / L;
      const rx = cx - x0;
      const ry = cy - y0;
      if (Math.abs(rx * ux + ry * uy) > 6 || u < 0.02 || u > 0.98) {
        sc.d[i] = NaN;
        continue;
      }
      sc.nx[i] = -uy;
      sc.ny[i] = ux;
      sc.d[i] = -(rx * sc.nx[i] + ry * sc.ny[i]); // how far the thread passes from the cursor, sideways
      sc.q[i] = -W + 2 * W * u;
      sc.tw[i] = w0 * toWorld;
    }
  }

  dispose() {
    this.contacts.dispose();
    for (const o of [this.threads, this.stars, this.sky, this.dust, this.atmosphere] as THREE.Mesh[]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    this.composer.dispose();
    this.renderer.dispose();
  }

  /** A large soft backdrop: deep indigo glow, never flat black (the site's buildAtmosphere). */
  private buildAtmosphere() {
    const mat = new THREE.ShaderMaterial({
      depthWrite: false,
      vertexShader: QUAD_VERT,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        void main(){
          vec2 p = vUv - vec2(0.55, 0.42);
          float g = exp(-dot(p * vec2(1.4, 2.2), p * vec2(1.4, 2.2)) * 8.0);
          float side = exp(-length(vUv - vec2(0.18, 0.7)) * 6.0);
          vec3 c = vec3(0.0016, 0.0045, 0.016);                        // deep navy base
          c += vec3(0.002, 0.026, 0.13) * g;                            // the bright blue glow behind the center (the site's tint at scene 01)
          c += vec3(0.001, 0.008, 0.04) * side;                         // a softer glow on the left
          c *= 1.0 - 0.35 * smoothstep(0.35, 0.75, length(vUv - 0.5));  // darker toward the corners
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(120, 80), mat);
    mesh.position.set(0, 0, CAM_Z - 56); // as on the site: 56 units in front of the camera
    mesh.renderOrder = -10;
    this.scene.add(mesh);
    return mesh;
  }

  /**
   * DEEP SPACE (the site's buildStars): thousands of stars all around, more
   * of them along a faint Milky Way band, with real star brightness (very
   * many faint, a few bright) and real star colors (blue-white to orange),
   * plus the Milky Way's soft glow with dark dust lanes, kept very faint.
   */
  private buildStars(): [THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>, THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>] {
    const N = 26000;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const sz = new Float32Array(N);
    const tw = new Float32Array(N);
    // The Milky Way's plane: a great circle tilted across the sky (the same tilt as on the site).
    const pole = new THREE.Vector3(0.3, 0.25, -1).normalize().cross(new THREE.Vector3(1, 0.35, 0.2).normalize()).normalize();
    const a1 = new THREE.Vector3(1, 0, 0).cross(pole).normalize();
    const a2 = pole.clone().cross(a1);
    const palette = [
      [0.12, [0.66, 0.77, 1.0]], // hot blue-white
      [0.47, [0.86, 0.91, 1.0]], // white with a cool tint
      [0.77, [1.0, 1.0, 1.0]], // white
      [0.93, [1.0, 0.93, 0.8]], // pale yellow (sun-like)
      [1.01, [1.0, 0.78, 0.58]], // orange giants
    ] as const;
    const v = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      if (Math.random() < 0.3) {
        // Along the band: a random longitude, a latitude bunched close to the plane.
        const lon = Math.random() * Math.PI * 2;
        const g = (Math.random() + Math.random() + Math.random() - 1.5) * 0.22;
        v.copy(a1).multiplyScalar(Math.cos(lon)).addScaledVector(a2, Math.sin(lon)).addScaledVector(pole, Math.sin(g)).normalize();
      } else {
        // Anywhere on the sky (even spread over a sphere).
        const z = Math.random() * 2 - 1;
        const th = Math.random() * Math.PI * 2;
        const r = Math.sqrt(1 - z * z);
        v.set(r * Math.cos(th), z, r * Math.sin(th));
      }
      pos.set([v.x * 420, v.y * 420, v.z * 420], i * 3);
      const b = 0.1 + 0.9 * Math.pow(Math.random(), 8); // most stars faint, a handful bright
      const pick = Math.random();
      const c = palette.find(([p]) => pick < p)![1];
      col.set([c[0] * b, c[1] * b, c[2] * b], i * 3);
      sz[i] = 2.2 + b * 6; // brighter stars get a bigger soft halo
      tw[i] = Math.random() * 100;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.setAttribute("sz", new THREE.BufferAttribute(sz, 1));
    g.setAttribute("tw", new THREE.BufferAttribute(tw, 1));
    const m = new THREE.ShaderMaterial({
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uPR: { value: this.renderer.getPixelRatio() } },
      vertexShader: /* glsl */ `
        attribute vec3 color; attribute float sz, tw; uniform float uTime, uPR; varying vec3 vC;
        void main(){
          // A barely-there shimmer (the light of very distant stars is never perfectly steady).
          vC = color * (0.9 + 0.1 * sin(uTime * (0.6 + fract(tw) * 1.4) + tw));
          gl_PointSize = sz * uPR;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w * 0.9999; // always at the very back
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vC;
        void main(){
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float a = exp(-r * r * 22.0) + 0.12 * exp(-r * r * 4.0); // a sharp core and a soft glow
          gl_FragColor = vec4(vC * a * 1.6, 1.0);
        }`,
    });
    const stars = new THREE.Points(g, m);
    stars.frustumCulled = false;
    stars.renderOrder = -8;
    stars.position.copy(this.camera.position); // centered on the camera, so the sky is infinitely far away
    this.scene.add(stars);

    // The Milky Way glow: a huge sphere around the camera, drawn from the inside.
    const skyMat = new THREE.ShaderMaterial({
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      uniforms: { uPole: { value: pole } },
      vertexShader: /* glsl */ `
        varying vec3 vD;
        void main(){
          vD = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w * 0.9999;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uPole; varying vec3 vD;
        float h(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float n3(vec3 p){
          vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a * n3(p); p *= 2.03; a *= 0.5; } return s; }
        void main(){
          vec3 d = normalize(vD);
          float lat = dot(d, uPole);                         // 0 on the band's center line
          float band = exp(-lat * lat / 0.035);
          float clouds = fbm(d * 4.0) * 0.7 + fbm(d * 11.0) * 0.3;
          float dust = smoothstep(0.45, 0.75, fbm(d * 7.0 + 3.0)) * exp(-lat * lat / 0.006); // dark lanes along the middle
          float glow = band * smoothstep(0.25, 0.85, clouds) * (1.0 - 0.75 * dust);
          vec3 c = mix(vec3(0.10, 0.16, 0.32), vec3(0.30, 0.30, 0.36), clouds) * glow * 0.16;
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(440, 48, 32), skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -9;
    sky.position.copy(this.camera.position);
    this.scene.add(sky);
    return [stars, sky];
  }

  /** Floating specks of dust in the air around the camera, a few of them big soft out-of-focus dots (the site's buildDust). */
  private buildDust() {
    const N = 1800;
    const p = new Float32Array(N * 3);
    const sz = new Float32Array(N);
    const br = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      p.set([(Math.random() * 2 - 1) * DUST_R, (Math.random() * 2 - 1) * DUST_R, (Math.random() * 2 - 1) * DUST_R], i * 3);
      const bokeh = Math.random() < 0.015;
      sz[i] = bokeh ? 20 + Math.random() * 30 : 0.8 + Math.random() * 1.8;
      br[i] = bokeh ? 0.035 : 0.12 + Math.random() * 0.35;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(p, 3));
    g.setAttribute("sz", new THREE.BufferAttribute(sz, 1));
    g.setAttribute("br", new THREE.BufferAttribute(br, 1));
    const m = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uPR: { value: this.renderer.getPixelRatio() } },
      vertexShader: /* glsl */ `
        attribute float sz, br; uniform float uTime, uPR; varying float vB;
        const float R = ${DUST_R.toFixed(1)};
        void main(){
          // The dust fills a box around the camera and drifts very slowly.
          vec3 q = mod(position - cameraPosition + R, 2.0 * R) - R;
          vec3 p = cameraPosition + q;
          p.x += sin(uTime * 0.2 + position.y * 1.3) * 0.08;
          p.y += sin(uTime * 0.15 + position.x) * 0.06;
          float d = length(q);
          // Fade out toward the edge of the box and right at the lens (too close to focus).
          vB = br * (0.8 + 0.2 * sin(uTime * 1.3 + position.x * 3.0)) * (1.0 - smoothstep(0.6 * R, R, d)) * smoothstep(0.4, 2.0, d);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          gl_PointSize = sz * uPR * (10.0 / -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vB;
        void main(){
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.0, d); a *= a;
          gl_FragColor = vec4(vec3(0.8, 0.9, 1.0) * a * vB * 1.1, 1.0);
        }`,
    });
    const pts = new THREE.Points(g, m);
    pts.frustumCulled = false;
    this.scene.add(pts);
    return pts;
  }

  /**
   * THE THREADS (the site's buildThreads, scene 01 only): hundreds of thin
   * lines across the panel. Each point knows how far along its line it is
   * (aU, 0 = left end, 1 = right end) and its line's four random numbers
   * (aSeed), which make every line's shape, shade and rhythm its own.
   */
  private buildThreads() {
    const LINES = 340; // the site's density
    const SEGS = 170;
    const count = LINES * SEGS * 2;
    const aU = new Float32Array(count);
    const aSeed = new Float32Array(count * 4);
    const aLine = new Float32Array(count); // which thread this point belongs to (its column in the cursor record)
    let ui = 0;
    let si = 0;
    for (let l = 0; l < LINES; l++) {
      const seed = [Math.random(), Math.random(), Math.random(), (l % 14) + Math.random() * 0.5];
      this.seeds.push(seed); // remembered so the CPU can find each thread under the cursor
      for (let s = 0; s < SEGS; s++) {
        for (const k of [0, 1]) {
          aLine[ui] = l;
          aU[ui++] = (s + k) / SEGS;
          aSeed.set(seed, si);
          si += 4;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute("aU", new THREE.BufferAttribute(aU, 1));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(aSeed, 4));
    geo.setAttribute("aLine", new THREE.BufferAttribute(aLine, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    // The cursor's record for every thread (fingers through hair).
    this.contacts = new StrandContacts(LINES, Float32Array.from(this.seeds, (sd) => sd[2]));
    this.nearU = new Float32Array(LINES).fill(0.5);
    this.feelU.uFeel.value = 1; // 1 = strands the cursor touches (hair)
    applyContactParams(this.feelU, HAIR);

    const mat = new THREE.ShaderMaterial({
      depthWrite: false,
      blending: THREE.AdditiveBlending, // overlapping threads add up, like light
      uniforms: {
        uTime: { value: 0 },
        uHalfW: { value: 10 },
        uY: { value: 0 },
        uChaos: { value: POSE.chaos },
        uBright: { value: POSE.bright },
        uRes: { value: new THREE.Vector2(1, 1) },
        uPtrAmp: { value: 1 },
        ...this.feelU, // the hair physics' shared settings (strand-physics.ts)
        uStrandTex: { value: this.contacts.tex },
        uStrandDim: { value: this.contacts.dim },
        uWarp: { value: new THREE.Vector2(0.82, 1.1) }, // the site's values
      },
      vertexShader: /* glsl */ `
        attribute float aU; attribute vec4 aSeed; attribute float aLine;
        uniform float uTime, uHalfW, uY, uChaos, uBright;
        ${POINTER_GLSL}
        ${STRAND_GLSL}
        varying vec3 vColor; varying float vU, vHero, vA; varying vec4 vS;
        void main(){
          float u = aU;
          float W = max(13.0, uHalfW * 1.3);
          float xl = mix(-W, W, u);               // x across the view
          // A thread hooked on the cursor gathers its points at the bend, so the bend is drawn smoothly.
          xl = strandWarp(aLine, xl);
          u = (xl + W) / (2.0 * W);
          float t = uTime;
          float ph = aSeed.x * 6.283, ph2 = aSeed.y * 6.283;
          float amp = uChaos * 0.8;               // how wild the waves are (scene 01: a dense tangle)
          float y = uY + (aSeed.x - 0.5) * 3.8 + (sin(xl * 0.55 + ph + t * 0.25) * 1.25 + sin(xl * 1.3 + ph2 - t * 0.4) * 0.5) * amp;
          float z = (aSeed.y - 0.5) * 6.0 + cos(xl * 0.45 + ph2 + t * 0.2) * 1.4 * amp;
          // Red = the chaos of too many tasks. Each thread has its own shade, deep crimson to hot orange-red.
          vColor = mix(vec3(1.0, 0.07, 0.05), vec3(1.0, 0.32, 0.08), aSeed.z) * mix(0.75, 1.25, aSeed.y);
          vU = u; vS = aSeed;
          vHero = step(0.43, fract(aSeed.w)); // about 1 in 7 threads is a brighter "hero" strand
          // Fingers through hair: each thread bends from its own record of what the cursor did to it.
          vec3 wp = vec3(xl, y, z);
          vec4 clip = projectionMatrix * viewMatrix * vec4(wp, 1.0);
          wp += feelOffset(clip, 0.0, aLine, xl, aSeed.z);
          vA = uBright * (1.0 + gPushLen * 1.4);  // a strand the cursor stirs glows a little brighter (as on the site)
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vColor; varying float vU, vHero, vA; varying vec4 vS;
        void main(){
          // A short packet of light that travels slowly along each thread.
          float q = fract(vU * 2.0 - uTime * (0.08 + vS.z * 0.08) + vHero * 0.5 + vS.x);
          float pulse = smoothstep(0.0, 0.02, q) * smoothstep(0.1, 0.02, q);
          float edge = smoothstep(0.0, 0.1, vU) * smoothstep(1.0, 0.9, vU);
          float a = (0.04 + vHero * 0.08 + pulse * (0.4 + vHero * 0.5)) * edge * vA;
          // Random sparks: a short, very bright flash at a random spot, now and then.
          float cell = floor(uTime * 7.0 + vS.y * 13.0);
          float h1 = fract(sin(cell * 12.9898 + vS.x * 78.233) * 43758.55);
          float h2 = fract(sin(cell * 39.346 + vS.y * 11.135) * 24634.63);
          float spark = step(0.975, h1) * exp(-pow((vU - h2) * 45.0, 2.0)) * edge;
          vec3 col = mix(vColor * (1.0 + pulse * 0.8), vec3(1.0, 0.75, 0.45) * 3.0, spark);
          gl_FragColor = vec4(col * (a + spark * 0.8 * vA), 1.0);
        }`,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    this.scene.add(lines);
    return lines;
  }
}
