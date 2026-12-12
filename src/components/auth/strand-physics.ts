// COPIED from the website's 3D engine (miodio-llc, components/scene/strandPhysics.ts,
// December 11, 2026) so the sign-in and sign-up fibers react to the cursor
// exactly like the website's ("fingers through hair", Rob's pick on
// December 8, 2026). Only the water simulation at the end of that file is
// left out. If the website's version changes, copy it here again.
/**
 * strandPhysics.ts
 * ----------------
 * How the glowing strands react to the cursor. Three new "feels" are on trial (Rob is choosing one):
 *
 *   hair  : "Fingers through hair". Only strands the cursor's dot actually touches move. A touched strand
 *           catches on the dot, bends into a V as it is dragged, gathers with the others right at the dot,
 *           slips off (one strand at a time) and sways back to where it belongs.
 *   harp  : "Plucked harp strings". The same contact rules, but every strand is tight: it only
 *           stretches a little before it springs free, then it shivers along its length while a
 *           pulse of light races down it both ways.
 *   water : "Hand through water". A small fluid simulation. The moving cursor drags the water with
 *           it, the water curls into swirls behind it, and the strands are carried along and ease back.
 *
 * ("classic" is the site's original soft push around the cursor. It stays the default until Rob picks.)
 *
 * How hair and harp work
 * ----------------------
 * The graphics card draws the strands, but it has no memory. So the CPU keeps a tiny record for every
 * strand (StrandContacts): is it hooked on the cursor, where, how far has it been pulled, and the last
 * few times it slipped off (up to six). That record is sent to the graphics card as a small texture with one
 * column per strand. Each strand's shader reads its own column and bends the strand from it
 * (STRAND_GLSL below). A strand nobody touched reads "nothing" and does not move at all.
 *
 * How water works
 * ---------------
 * FlowField is a classic "stable fluids" solver on a coarse grid that covers the screen. It keeps the
 * water's speed in every cell, plus how far the water has carried the strands at that spot. The
 * strands' shaders look up that "carried" amount at their own place on screen.
 */
import * as THREE from "three";

/**
 * The feels. The site uses "hair" (Rob's pick, 2026-12-08). The others are kept for testing only.
 */
export type Feel = "classic" | "hair" | "harp" | "water";

/** The number the shaders use for each feel (uFeel). Hair and harp share the same shader path. */
export const FEEL_ID: Record<Feel, number> = { classic: 0, hair: 1, harp: 1, water: 2 };

/* ------------------------------------------------------------------ */
/*  Settings for the two contact feels                                 */
/* ------------------------------------------------------------------ */

export type ContactParams = {
  /** The cursor acts like a fingertip this big (its radius in px; the cursor's dot is 3 px, its ring 15 px). */
  radius: number;
  /** Strands gathered against the cursor lie side by side, this far apart (px). */
  spacing: number;
  /** A strand slips off once it has been dragged between slipMin and slipMax off its resting line (fractions of the screen height). */
  slipMin: number;
  slipMax: number;
  /** 1 = every distance in that range is as likely; higher = most strands slip off early and only a few hang on. */
  slipSkew: number;
  /** A fast cursor can't hold on to a strand for as long: at this cursor speed (screen heights per second) strands slip off after half the distance. */
  slipSpeed: number;
  /** Seconds. A strand held still slowly works itself loose, so a parked cursor sheds its strands one by one. */
  creep: number;
  /** How quickly a caught strand follows the cursor (1/s). Lower = heavier, lazier strands. */
  track: number;
  /** How quickly the spot where a strand is hooked slides along it to stay with the cursor (1/s). The strand slides freely over the fingertip, so this is fast. */
  slide: number;
  /** A strand has weight: the cursor can't move it faster than this (screen heights per second)... */
  maxSpeed: number;
  /** ...and it needs this long to get up to that speed (seconds; 0 = at once). */
  accel: number;
  /**
   * A strand that slips off while still moving carries that speed on for a moment, then swings back.
   * How quickly it loses that speed (1/s): higher = it stops sooner. (So nothing ever stops dead, and nothing flies off.)
   */
  fling: number;
  /** true = a strand that drifts into a resting cursor catches on it too (false = only a moving cursor catches strands). */
  catchStill: boolean;
  /**
   * true = a held strand stays pressed against the cursor: it is too light to coast on out ahead of it by itself
   * once the cursor slows or stops (it only keeps the speed that takes it back toward its own line).
   * false = it carries its speed on and swings out ahead for a moment.
   */
  stick: boolean;
  /** A held strand the cursor is no longer touching is let go (it swings back by itself) once the cursor has moved this far along it (px). */
  letGo: number;
  /** Seconds before a strand let go that way can be caught again (-1 = the same wait as after a slip-off). */
  regrab: number;
  /** true = the strand is tight between its two ends, so the whole strand bends in two straight arms (a harp string). false = a soft drape around the cursor that melts back into the strand (hair). */
  anchored: boolean;
  /** (not anchored) How far along the strand the drape reaches, with no pull (world units)... */
  widthBase: number;
  /** ...plus this much per world unit of pull, so the drape opens wider the further it is dragged. */
  widthPerPull: number;
  /** How rounded the tip of the bend is while the cursor holds it (world units; think of the size of the fingertip). */
  apex: number;
  /** Once the strand is let go the bend relaxes: how much rounder its tip gets (world units), how quickly (seconds)... */
  apexGrow: number;
  apexTime: number;
  /** ...and how much further it spreads out along the strand (0.3 = 30% wider). */
  widen: number;
  /** A strand left alone swings back to its line: how fast it swings (radians per second)... */
  omega: number;
  /** ...how quickly that swing dies away (1/s)... */
  damp: number;
  /** ...and, after it slips off, how fast the "letting go" runs outward along the strand (world units per second). */
  speed: number;
  /** 0..1: how different one strand's swing is from the next (fine strands flick, heavy ones roll). */
  vary: number;
  /** Seconds a slip-off is remembered. */
  life: number;
  /** 0..1: brightness of the pulse of light that races along a strand when it slips off. */
  pulse: number;
  /** That pulse's speed (world units per second), length (world units) and fade (1/s). */
  pulseSpeed: number;
  pulseLen: number;
  pulseFade: number;
  /** 0..1: a small bump that keeps running along the strand after it slips off, and how fast it runs (world units per second). */
  ripple: number;
  rippleSpeed: number;
  /** How much brighter a strand glows while it is bent. */
  glow: number;
};

/**
 * Hair as first shown to Rob (2026-12-07). The cursor grabbed a strand as soon as its ring (14 px) reached it,
 * and every strand it had already gathered widened that reach by another 1.3 px. Measured on 2026-12-08:
 * strands were grabbed up to 80 px ahead of the dot when moving slowly, and up to 160 px at normal hand speed
 * (Rob: "the reaction happens too soon, before the mouse closes in"). HAIR below fixes that.
 * HAIR is these settings plus a few changes. (To see the first version again, make HAIR equal to HAIR_FIRST.)
 */
export const HAIR_FIRST: ContactParams = {
  radius: 14,
  spacing: 1.3,
  slipMin: 0.02,
  slipMax: 0.26,
  slipSkew: 1.6,
  slipSpeed: 2.9,
  creep: 1.2,
  track: 34,
  slide: 60,
  maxSpeed: 3.2,
  accel: 0.025,
  fling: 12,
  catchStill: true,
  stick: false,
  letGo: 48,
  regrab: -1,
  anchored: false,
  widthBase: 0.45,
  widthPerPull: 0.9,
  apex: 0.16,
  apexGrow: 0.9,
  apexTime: 0.12,
  widen: 0.3,
  omega: 9,
  damp: 4.6,
  speed: 60,
  vary: 0.3,
  life: 1.5,
  pulse: 0,
  pulseSpeed: 30,
  pulseLen: 1.2,
  pulseFade: 3,
  ripple: 0.08,
  rippleSpeed: 14,
  glow: 1.2,
};

/**
 * "Fingers through hair", fixed so nothing moves before the cursor's dot reaches it (Rob's OK, 2026-12-07).
 * Everything else (the drape, the slip-off, the swing back) is exactly HAIR_FIRST.
 */
export const HAIR: ContactParams = {
  ...HAIR_FIRST,
  radius: 4, // a strand is grabbed only when the dot itself (3 px across the middle, plus half a strand) touches it
  spacing: 0, // the strands it gathers stay packed at the dot, instead of stacking up out ahead of it
  track: 1000, // the bend's tip stays right at the dot as it moves (no lagging behind, no running ahead)...
  slide: 400, // ...also when the dot runs along the strand
  apex: 0.06, // a tighter tip that wraps around the small dot, not the wider ring
  stick: true, // once the dot slows or stops, the strand stops with it (it never coasts on out ahead of the dot)
  letGo: 6, // when the dot leaves a strand and moves on along it, the strand swings back by itself right away...
  regrab: 0.05, // ...and can be caught again wherever the dot touches it next
};

export const HARP: ContactParams = {
  radius: 6,
  spacing: 0,
  slipMin: 0.026,
  slipMax: 0.05,
  slipSkew: 1,
  slipSpeed: 1e6,
  creep: 0.5,
  track: 70,
  slide: 60,
  maxSpeed: 2.2,
  accel: 0.05,
  fling: 30,
  catchStill: false,
  stick: false,
  letGo: 48,
  regrab: -1,
  anchored: true,
  widthBase: 8.5,
  widthPerPull: 0,
  apex: 0.1,
  apexGrow: 0.9,
  apexTime: 0.25,
  widen: 0,
  omega: 31,
  damp: 2.3,
  speed: 36,
  vary: 0.35,
  life: 2.8,
  pulse: 1,
  pulseSpeed: 44,
  pulseLen: 1.3,
  pulseFade: 2.2,
  ripple: 0.25,
  rippleSpeed: 36,
  glow: 1.2,
};

/** The feels where strands catch on the cursor one by one, and the settings each one uses. */
export const CONTACT_FEELS: Partial<Record<Feel, ContactParams>> = { hair: HAIR, harp: HARP };

/* ------------------------------------------------------------------ */
/*  Shader code shared by every strand                                  */
/* ------------------------------------------------------------------ */

/** Rows in the per-strand texture: 2 for "hooked on the cursor right now" + 2 for each remembered slip-off. */
const EVENTS = 6;
const ROWS = 2 + EVENTS * 2;
/** A slip-off's pulse of light is at full strength when the strand was pulled at least this far (world units). */
const PULSE_REF = 0.3;

/**
 * GLSL for the new feels. It expects, already declared by the shader that includes it:
 * uRes, uPtrAmp, gPushLen and ptrWorld() (see POINTER_GLSL in engine.ts).
 */
export const STRAND_GLSL = /* glsl */ `
  uniform int uFeel;                 // 0 = classic, 1 = strands the cursor touches (hair / harp), 2 = water
  uniform float uPtrTime;            // the scene's clock (seconds)
  uniform sampler2D uStrandTex;      // one column per strand: what the cursor is doing to it (StrandContacts)
  uniform vec2 uStrandDim;           // that texture's size (strands, rows)
  uniform vec2 uWarp;                // how strongly a strand's points gather at its bend (0..1), and over what length (world units)
  uniform vec4 uRing;                // a strand's swing: speed, how fast it dies, how fast a slip-off runs along the strand, strand-to-strand variety
  uniform vec4 uGlow;                // light pulse: speed, length, fade. w = size of the bump that keeps travelling
  uniform vec4 uShape;               // roundness of a bend's tip, how much rounder it gets once let go, seconds a slip-off is remembered, glow of a bent strand
  uniform vec4 uSoft;                // once let go: how quickly the bend relaxes (seconds), how much wider it gets, speed of the small bump that keeps travelling, how quickly it loses the speed it had (1/s)
  uniform float uPulse;              // brightness of the light pulse (0 = none)
  uniform float uProfile;            // the bend's shape: 1 = a soft drape (hair), 0 = two straight arms (a tight string)
  uniform sampler2D uFlowTex;        // water: xy = how far the flow has carried this spot of the screen (px), z = how fast it is moving
  uniform vec2 uFlowDim;             // that grid's size
  float gPulse;                      // the light pulse on this point of the strand (0..1)

  vec4 strandRow(float line, float row){
    return texture2D(uStrandTex, vec2((line + 0.5) / uStrandDim.x, (row + 0.5) / uStrandDim.y));
  }

  // A strand hooked on the cursor bends sharply at one spot. To draw that bend smoothly, the strand's
  // points slide along it and gather at the bend (many short pieces there, slightly longer ones elsewhere).
  //   q = a point's place along the strand. Returns its new place.
  float strandWarp(float line, float q){
    vec4 h0 = strandRow(line, 0.0);
    float on = 1.0 - smoothstep(0.25, 0.7, uPtrTime - h0.z);   // (it eases off after the strand is let go)
    float t = q - h0.x;
    return h0.x + t * (1.0 - uWarp.x * on * exp(-t * t / (uWarp.y * uWarp.y)));
  }

  // The shape of a strand hooked on the cursor (1 at the tip, 0 far away), with the tip rounded like a fingertip.
  //   dq = distance along the strand from the tip, hw = how far the bend reaches on this side, a = roundness of the tip
  // Hair (uProfile = 1): a soft drape whose arms curve and melt back into the strand. This is the shape a
  //   real strand takes when every bit of it is gently held to its own line and one point is pulled aside.
  // Harp (uProfile = 0): a tight string, so two straight arms run from the tip to the string's ends.
  float tent(float dq, float hw, float a){
    float r = sqrt(dq * dq + a * a) - a;
    if (uProfile > 0.5) return exp(-r / hw) * (1.0 - smoothstep(4.0, 6.0, abs(dq) / hw));
    float f = 1.0 - r / (sqrt(hw * hw + a * a) - a);
    float y = (f + sqrt(f * f + 0.0144)) / 2.007174;                              // soften the feet
    return y * (1.0 - smoothstep(1.5, 2.6, abs(dq) / hw));
  }

  // One past slip-off: how much of its pull is left, dq along the strand from where it slipped, tau seconds later.
  float ringAmount(float dq, float tau, float hw, float k, float vary){
    float ta = tau - abs(dq) / uRing.z;                 // the "letting go" runs outward along the strand
    float w = uRing.x * vary, g = uRing.y * vary, kr = uRing.y / uRing.x;
    float osc = 1.0;                                    // (it has not arrived here yet: still held in the V)
    if (ta > 0.0) osc = exp(-g * ta) * (cos(w * ta) + kr * sin(w * ta));   // let go: a swing that dies away
    // If the strand was still moving when it slipped off, every point of it carries on at exactly the speed
    // it had, and loses that speed within a moment (k = that speed divided by the pull, 1/s). So nothing stops dead.
    osc += k * tau * exp(-uSoft.w * tau);
    // Once let go, the bend relaxes: its tip rounds off and it spreads out a little along the strand.
    float relax = 1.0 - exp(-tau / uSoft.x);            // 0 at the moment it slips off, 1 once relaxed
    float amt = tent(dq, hw * (1.0 + uSoft.y * relax), uShape.x + uShape.y * relax) * osc;
    // A small bump keeps running along the strand, out past the ends of the bend.
    float pd = (abs(dq) - uSoft.z * tau) / 0.9;
    amt += uGlow.w * exp(-pd * pd) * smoothstep(0.0, 0.12, tau) * exp(-tau * 1.7);
    return amt * (1.0 - smoothstep(uShape.z - 0.4, uShape.z, tau));
  }

  // Hair / harp: how far this point of the strand is bent (world units).
  //   line = which strand, q = this point's place along it (world units), sv = the strand's own "weight" (0..1)
  vec3 strandDisp(float line, float q, float sv){
    vec4 h0 = strandRow(line, 0.0);                     // where the cursor holds it, how far the bend reaches (left), when it was let go, "busy until"
    if (uPtrTime > h0.w) return vec3(0.0);              // nobody has touched this strand lately
    vec4 h1 = strandRow(line, 1.0);                     // how far the cursor has pulled it, how far the bend reaches (right)
    float dq = q - h0.x;
    vec3 d = h1.xyz * tent(dq, max(dq < 0.0 ? h0.y : h1.w, 1e-3), uShape.x);
    float vary = mix(1.0 - uRing.w, 1.0 + uRing.w, sv);
    for (int e = 0; e < ${EVENTS}; e++) {
      vec4 e0 = strandRow(line, 2.0 + float(e) * 2.0);  // where it slipped off, when, the bend's reach (left), its starting swing
      float tau = uPtrTime - e0.y;
      if (tau < 0.0 || tau > uShape.z) continue;
      vec4 e1 = strandRow(line, 3.0 + float(e) * 2.0);  // how far it was pulled when it slipped, the bend's reach (right)
      dq = q - e0.x;
      d += e1.xyz * ringAmount(dq, tau, max(dq < 0.0 ? e0.z : e1.w, 1e-3), e0.w, vary);
      float pd = (abs(dq) - uGlow.x * tau) / uGlow.y;   // the pulse of light races away both ways
      gPulse += uPulse * clamp(length(e1.xyz) / ${PULSE_REF.toFixed(2)}, 0.3, 1.0) * exp(-pd * pd) * exp(-tau * uGlow.z);
    }
    gPushLen = clamp(length(d) * uShape.w, 0.0, 1.0);
    return d;
  }

  // Water: how far the flow has carried this spot of the screen (px).
  vec2 flowPush(vec4 clip){
    if (clip.w <= 0.0) return vec2(0.0);
    vec2 g = (clip.xy / clip.w * 0.5 + 0.5) * uFlowDim - 0.5;
    vec2 i0 = floor(g), fr = g - i0;
    vec4 a = texture2D(uFlowTex, (i0 + vec2(0.5, 0.5)) / uFlowDim);
    vec4 b = texture2D(uFlowTex, (i0 + vec2(1.5, 0.5)) / uFlowDim);
    vec4 c = texture2D(uFlowTex, (i0 + vec2(0.5, 1.5)) / uFlowDim);
    vec4 d = texture2D(uFlowTex, (i0 + vec2(1.5, 1.5)) / uFlowDim);
    vec4 t = mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
    gPushLen = clamp(t.z, 0.0, 1.0);
    return t.xy;
  }

  // The new feels in one call. Returns the strand's world-space offset at this point.
  //   clip = the point's place on screen, pin = 1 right under a task bead (it must not run from the cursor)
  vec3 feelOffset(vec4 clip, float pin, float line, float q, float sv){
    gPulse = 0.0;
    gPushLen = 0.0;
    if (uFeel == 1) return strandDisp(line, q, sv) * uPtrAmp * (1.0 - pin);
    vec2 push = flowPush(clip) * uPtrAmp * (1.0 - pin) * mix(0.72, 1.18, sv);   // fine strands drift further than heavy ones
    return ptrWorld(clip, push);
  }
`;

/** Uniforms that go with STRAND_GLSL and are the same for every strand material. (uStrandTex, uStrandDim and uWarp are each material's own.) */
export const feelUniforms = () => ({
  uFeel: { value: 0 },
  uPtrTime: { value: 0 },
  uRing: { value: new THREE.Vector4(10, 3.4, 16, 0.3) },
  uGlow: { value: new THREE.Vector4(30, 1.2, 3, 0.1) },
  uShape: { value: new THREE.Vector4(0.14, 0.9, 2.4, 0.9) },
  uSoft: { value: new THREE.Vector4(0.12, 0.3, 14, 30) },
  uPulse: { value: 0 },
  uProfile: { value: 1 },
  uFlowTex: { value: null as THREE.Texture | null },
  uFlowDim: { value: new THREE.Vector2(1, 1) },
});

/** Copy one feel's settings into those uniforms. */
export function applyContactParams(U: ReturnType<typeof feelUniforms>, P: ContactParams) {
  U.uRing.value.set(P.omega, P.damp, P.speed, P.vary);
  U.uGlow.value.set(P.pulseSpeed, P.pulseLen, P.pulseFade, P.ripple);
  U.uShape.value.set(P.apex, P.apexGrow, P.life, P.glow);
  U.uSoft.value.set(P.apexTime, P.widen, P.rippleSpeed, P.fling);
  U.uPulse.value = P.pulse;
  U.uProfile.value = P.anchored ? 0 : 1;
}

/* ------------------------------------------------------------------ */
/*  Small helpers (the same math as the shader, for the CPU)            */
/* ------------------------------------------------------------------ */

const sstep01 = (t: number) => {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x * x * (3 - 2 * x);
};

/** Same as tent() in STRAND_GLSL (drape = the soft hair shape, otherwise the tight string's straight arms). */
function tent(dq: number, hw: number, a: number, drape: boolean) {
  const r = Math.sqrt(dq * dq + a * a) - a;
  if (drape) return Math.exp(-r / hw) * (1 - sstep01((Math.abs(dq) / hw - 4) / 2));
  const f = 1 - r / (Math.sqrt(hw * hw + a * a) - a);
  const y = (f + Math.sqrt(f * f + 0.0144)) / 2.007174;
  return y * (1 - sstep01((Math.abs(dq) / hw - 1.5) / 1.1));
}

/* ------------------------------------------------------------------ */
/*  StrandContacts: what the cursor is doing to each strand             */
/* ------------------------------------------------------------------ */

/**
 * One of these per set of strands (the page threads, the riding fibers).
 *
 * Every frame the engine measures each strand against the cursor and fills in the arrays below
 * (see "filled in by the engine"). Then step() decides what happens:
 *   - A free strand is CAUGHT when the cursor (or the bunch of strands already on it) reaches it,
 *     or when a fast cursor jumped clean over it between two frames.
 *   - A caught strand can't pass through the cursor, so the cursor pushes it along. Left to itself
 *     it springs back toward its own line, like a real strand would.
 *   - Once the cursor has gone far enough past the strand's resting line, the strand SLIPS OFF.
 *     From then on it swings back by itself, the "letting go" running outward along the strand
 *     (the shader plays that from the stored slip-off).
 *   - If the cursor backs away instead, the strand follows it home and settles.
 */
export class StrandContacts {
  /** Number of strands. */
  readonly n: number;
  /** The per-strand texture the shaders read (uStrandTex). */
  readonly tex: THREE.DataTexture;
  readonly dim: THREE.Vector2;

  // --- filled in by the engine every frame, one entry per strand ---
  /**
   * Where along the strand the cursor is (the strand's own measure, world units).
   * For a FREE strand the engine writes it. For a HOOKED strand this class owns it: it is the spot
   * where the strand is hooked. The engine asks hookedSpot(i) for it and measures ex / ey / nx / ny / pxq / tw there.
   */
  readonly q: Float32Array;
  /** FREE strands: how far the strand's resting line is from the cursor, measured sideways from the strand, in px (+ = the strand is on its "nx, ny" side of the cursor). NaN = can't tell this frame. (For a hooked strand the engine only writes NaN here to say "let go"; step() works the distance out itself.) */
  readonly d: Float32Array;
  /** HOOKED strands: from the hooked spot's resting place to the cursor, in px (y up). */
  readonly ex: Float32Array;
  readonly ey: Float32Array;
  /** HOOKED strands: screen px per unit of q at the hooked spot (to turn "px along the strand" into q). */
  readonly pxq: Float32Array;
  /** The strand's sideways direction on screen at that spot (a unit vector, y up). For a hooked strand step() turns it gently, so the bend never snaps round. */
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  /** World units per screen pixel at that depth. */
  readonly tw: Float32Array;
  /** The stretch of strand that can bend at all: its two ends (same measure as q). Used by tight strings (anchored). */
  lo = -1e9;
  hi = 1e9;
  /**
   * For a strand that carries a task bead (the bead never moves, so the strand is pinned there): the bend
   * may reach no further than this along the strand to the left / right of the hooked spot (world units),
   * and the strand slips off once pulled this far (px). Infinity = no limit. The engine fills these in every frame.
   */
  readonly capL: Float32Array;
  readonly capR: Float32Array;
  readonly maxPull: Float32Array;
  /**
   * How much wider than usual the strand's bend reaches along it (1 = as set in the feel). A strand that
   * runs away from the camera is seen end-on, so a bend of the usual length would look like a sharp
   * needle on screen. The engine widens it there, so every bend looks just as soft on screen.
   */
  readonly stretch: Float32Array;
  /** 1 = hooked on the cursor right now (read by the engine, see q). */
  readonly held: Uint8Array;

  private data: Float32Array;
  private sv: Float32Array; // 0..1 per strand: its "weight" (varies the swing; same number the shader gets)
  private side: Int8Array; // which side of the cursor it is hooked on (+1 / -1, along its sideways direction)
  private rank: Float32Array; // its place in the bunch (0 = right against the cursor), smoothed
  private x: Float32Array; // how far it is pushed off its resting line right now (px, toward its side)...
  private v: Float32Array; // ...and how fast that is changing (px/s)
  private slip: Float32Array; // how far past its line this strand lets itself be dragged (px)
  private crossT: Float32Array; // when the cursor crossed its resting line (-1 = it has not)
  private age: Uint16Array; // frames since it was caught
  private cool: Float32Array; // just slipped off: it can't be caught again before this time
  private prevD: Float32Array; // last frame's distance to the cursor (to spot a fast cursor jumping over the strand)
  private prevQ: Float32Array; // last frame's q
  private sx: Float32Array; // a hooked strand's sideways direction, turned gently (see nx, ny)
  private sy: Float32Array;
  private slideBy: Float32Array; // how far the hooked spot will slide along the strand before the next measurement
  private pile: [number[], number[]] = [[], []]; // strands hooked on each side, first caught first
  private ring = new THREE.Vector3(); // scratch
  private speed = 0; // how fast the cursor is moving (px per second, smoothed)
  /** How many strands are hooked on the cursor right now (for the engine: keep drawing). */
  heldCount = 0;
  /** The scene time until which some strand is still swinging. */
  busyUntil = -1;
  /** For testing: the largest swing (world units still left in it) that ever had to be cut short to make room for a new slip-off. */
  worstCut = 0;

  constructor(n: number, sv: Float32Array) {
    this.n = n;
    this.sv = sv;
    this.q = new Float32Array(n);
    this.d = new Float32Array(n).fill(NaN);
    this.ex = new Float32Array(n);
    this.ey = new Float32Array(n);
    this.pxq = new Float32Array(n).fill(1);
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.slideBy = new Float32Array(n);
    this.nx = new Float32Array(n);
    this.ny = new Float32Array(n);
    this.tw = new Float32Array(n);
    this.capL = new Float32Array(n).fill(Infinity);
    this.capR = new Float32Array(n).fill(Infinity);
    this.maxPull = new Float32Array(n).fill(Infinity);
    this.stretch = new Float32Array(n).fill(1);
    this.held = new Uint8Array(n);
    this.side = new Int8Array(n);
    this.rank = new Float32Array(n);
    this.x = new Float32Array(n);
    this.v = new Float32Array(n);
    this.slip = new Float32Array(n);
    this.crossT = new Float32Array(n).fill(-1);
    this.age = new Uint16Array(n);
    this.cool = new Float32Array(n).fill(-1);
    this.prevD = new Float32Array(n).fill(NaN);
    this.prevQ = new Float32Array(n);
    this.data = new Float32Array(n * ROWS * 4);
    this.clearData();
    this.tex = new THREE.DataTexture(this.data, n, ROWS, THREE.RGBAFormat, THREE.FloatType);
    this.tex.minFilter = this.tex.magFilter = THREE.NearestFilter;
    this.tex.needsUpdate = true;
    this.dim = new THREE.Vector2(n, ROWS);
  }

  /*
   * What the texture holds for each strand (one column, ROWS texels):
   *   row 0        : hooked spot q, the bend's reach to the left, when it was let go (far future = hooked now), "busy until"
   *   row 1        : how far it is pulled (world x, y, z), the bend's reach to the right
   *   row 2 + 2e   : slip-off e: where (q), when, the bend's reach to the left, its starting swing
   *   row 3 + 2e   : slip-off e: how far it was pulled (world x, y, z), the bend's reach to the right
   */
  private clearData() {
    this.data.fill(0);
    for (let i = 0; i < this.n; i++) {
      const h0 = this.at(0, i);
      this.data[h0 + 1] = 1; // reach (never 0)
      this.data[h0 + 2] = -1e9; // let go long ago
      this.data[h0 + 3] = -1; // not busy
      this.data[this.at(1, i) + 3] = 1;
      for (let e = 0; e < EVENTS; e++) {
        this.data[this.at(2 + e * 2, i) + 1] = 1e9; // no slip-off yet (a time far in the future: the shader skips it)
        this.data[this.at(2 + e * 2, i) + 2] = 1;
        this.data[this.at(3 + e * 2, i) + 3] = 1;
      }
    }
  }

  /** Forget everything (switching feel, or motion turned off). */
  reset() {
    this.held.fill(0);
    this.x.fill(0);
    this.v.fill(0);
    this.cool.fill(-1);
    this.prevD.fill(NaN);
    this.crossT.fill(-1);
    this.pile[0].length = 0;
    this.pile[1].length = 0;
    this.heldCount = 0;
    this.busyUntil = -1;
    this.speed = 0;
    this.clearData();
    this.tex.needsUpdate = true;
  }

  /** Index into data for (row, strand). */
  private at(row: number, i: number) {
    return (row * this.n + i) * 4;
  }

  /**
   * For the engine, once per frame for each hooked strand, BEFORE it measures: where the strand is
   * hooked now. (The spot slides along the strand to stay with the cursor. Sliding it here, right
   * before measuring, keeps the spot and its measurements in step with each other.)
   */
  hookedSpot(i: number) {
    this.q[i] += this.slideBy[i];
    this.slideBy[i] = 0;
    return this.q[i];
  }

  /**
   * How far the strand's past slip-offs are still displacing it at q (world units), into this.ring.
   * The same math as ringAmount() in the shader, so the cursor meets a swinging strand exactly where it is drawn.
   */
  private ringAt(i: number, qv: number, time: number, P: ContactParams) {
    const out = this.ring.set(0, 0, 0);
    const D = this.data;
    const vary = 1 - P.vary + 2 * P.vary * this.sv[i];
    for (let e = 0; e < EVENTS; e++) {
      const a = this.at(2 + e * 2, i);
      const tau = time - D[a + 1];
      if (tau < 0 || tau > P.life) continue;
      const b = this.at(3 + e * 2, i);
      const dq = qv - D[a];
      const hw = Math.max(dq < 0 ? D[a + 2] : D[b + 3], 1e-3);
      const ta = tau - Math.abs(dq) / P.speed;
      const w = P.omega * vary;
      const g = P.damp * vary;
      const kr = P.damp / P.omega;
      let osc = 1;
      if (ta > 0) osc = Math.exp(-g * ta) * (Math.cos(w * ta) + kr * Math.sin(w * ta));
      osc += D[a + 3] * tau * Math.exp(-P.fling * tau); // (the speed it still had, carried on for a moment)
      const relax = 1 - Math.exp(-tau / P.apexTime);
      let amt = tent(dq, hw * (1 + P.widen * relax), P.apex + P.apexGrow * relax, !P.anchored) * osc;
      const pd = (Math.abs(dq) - P.rippleSpeed * tau) / 0.9;
      amt += P.ripple * Math.exp(-pd * pd) * sstep01(tau / 0.12) * Math.exp(-tau * 1.7);
      amt *= 1 - sstep01((tau - (P.life - 0.4)) / 0.4);
      out.x += D[b] * amt;
      out.y += D[b + 1] * amt;
      out.z += D[b + 2] * amt;
    }
    return out;
  }

  /** How far (px, along the strand's sideways direction) its past slip-offs displace strand i at q right now. */
  private ringPx(i: number, qv: number, time: number, P: ContactParams, right: THREE.Vector3, up: THREE.Vector3) {
    if (time > this.data[this.at(0, i) + 3]) return 0; // not swinging
    const r = this.ringAt(i, qv, time, P);
    const nx = this.nx[i];
    const ny = this.ny[i];
    return (r.x * (right.x * nx + up.x * ny) + r.y * (right.y * nx + up.y * ny) + r.z * (right.z * nx + up.z * ny)) / Math.max(this.tw[i], 1e-9);
  }

  /**
   * For testing: how far strand i is displaced at q right now (world units), exactly as the shader draws it
   * (the bend the cursor holds it in, plus every remembered slip-off).
   */
  shapeAt(i: number, qv: number, time: number, P: ContactParams, out: THREE.Vector3) {
    time = Math.fround(time);
    const D = this.data;
    const h0 = this.at(0, i);
    if (time > D[h0 + 3]) return out.set(0, 0, 0);
    const h1 = this.at(1, i);
    const dq = qv - D[h0];
    const th = tent(dq, Math.max(dq < 0 ? D[h0 + 1] : D[h1 + 3], 1e-3), P.apex, !P.anchored);
    const r = this.ringAt(i, qv, time, P);
    return out.set(D[h1] * th + r.x, D[h1 + 1] * th + r.y, D[h1 + 2] * th + r.z);
  }

  /** How far strand i's bend reaches along the strand on each side of q, for a pull of `pull` world units. */
  private reach(i: number, qv: number, pull: number, P: ContactParams, out: [number, number]) {
    if (P.anchored && this.lo > -1e8) {
      out[0] = Math.max(qv - this.lo, 1);
      out[1] = Math.max(this.hi - qv, 1);
    } else out[0] = out[1] = (P.widthBase + P.widthPerPull * Math.abs(pull)) * this.stretch[i];
    // (A strand pinned by a task bead: the bend dies away before it gets to the bead.)
    if (out[0] > this.capL[i]) out[0] = this.capL[i];
    if (out[1] > this.capR[i]) out[1] = this.capR[i];
    return out;
  }
  private hw: [number, number] = [1, 1];

  /** Take strand i off the cursor (no swing recorded here; see release()). */
  private unhold(i: number, time: number, P: ContactParams) {
    this.held[i] = 0;
    this.x[i] = 0;
    this.v[i] = 0;
    this.crossT[i] = -1;
    const list = this.pile[this.side[i] > 0 ? 1 : 0];
    const k = list.indexOf(i);
    if (k >= 0) list.splice(k, 1);
    this.heldCount--;
    const D = this.data;
    const h0 = this.at(0, i);
    const h1 = this.at(1, i);
    D[h1] = D[h1 + 1] = D[h1 + 2] = 0;
    D[h0 + 2] = time; // let go now (the shader eases the gathered points back out)
    // The shader may stop looking at this strand once its last slip-off has faded.
    let until = time + 0.8;
    for (let e = 0; e < EVENTS; e++) {
      const t0 = D[this.at(2 + e * 2, i) + 1];
      if (t0 < 1e8) until = Math.max(until, t0 + P.life);
    }
    D[h0 + 3] = until;
  }

  /** Strand i slips off the cursor: remember where, when and how far it was pulled, so it can swing back. */
  private release(i: number, time: number, P: ContactParams, right: THREE.Vector3, up: THREE.Vector3, letGo = false) {
    const x0 = this.x[i]; // px
    const v0 = this.v[i]; // px/s
    const s = this.side[i];
    const D = this.data;
    if (Math.abs(x0) > 0.4 || Math.abs(v0) > 20) {
      // Use a free slot, else the slip-off that has faded the most.
      let slot = 0;
      let best = Infinity;
      for (let e = 0; e < EVENTS; e++) {
        const t0 = D[this.at(2 + e * 2, i) + 1];
        if (t0 > 1e8 || time - t0 > P.life) {
          slot = e;
          best = Infinity; // (a free slot: nothing is cut short)
          break;
        }
        const b = this.at(3 + e * 2, i);
        const left = Math.hypot(D[b], D[b + 1], D[b + 2]) * Math.exp(-P.damp * (time - t0));
        if (left < best) {
          best = left;
          slot = e;
        }
      }
      if (best < Infinity && best > this.worstCut) this.worstCut = best;
      const a = this.at(2 + slot * 2, i);
      const b = this.at(3 + slot * 2, i);
      const tw = this.tw[i];
      const vary = 1 - P.vary + 2 * P.vary * this.sv[i];
      // (A strand let go just as it passes through its own line has speed but no pull: give it a tiny pull to swing from.)
      const xr = Math.abs(x0) >= 2 ? x0 : x0 < 0 || (x0 === 0 && v0 < 0) ? -2 : 2;
      const pull = xr * tw * s; // world units, signed along the strand's sideways direction
      const nx = this.nx[i];
      const ny = this.ny[i];
      const hw = this.reach(i, this.q[i], pull, P, this.hw);
      D[a] = this.q[i];
      D[a + 1] = time;
      D[a + 2] = hw[0];
      // The speed it still had, as a share of its pull (1/s): the shader carries it on for a moment (see "fling").
      D[a + 3] = Math.max(-2000, Math.min(2000, v0 / xr));
      D[b] = (right.x * nx + up.x * ny) * pull;
      D[b + 1] = (right.y * nx + up.y * ny) * pull;
      D[b + 2] = (right.z * nx + up.z * ny) * pull;
      D[b + 3] = hw[1];
      // Let it swing back past the cursor before it can be caught again (a slow, heavy strand needs longer).
      // (A strand the cursor simply moved away from is not swinging back through it: see regrab.)
      this.cool[i] = letGo && P.regrab >= 0 ? time + P.regrab : time + 2.8 / (P.omega * vary) + 0.03;
    }
    this.unhold(i, time, P);
  }

  /**
   * One frame of contact physics.
   *   time  = the scene's clock (the same clock the shaders get)
   *   dt    = real seconds since the last frame
   *   move  = how far the cursor moved since the last frame (px)
   *   resY  = screen height in px
   *   right / up = the camera's right and up directions (world), to turn screen pushes into 3D
   *   on    = false: let go of everything (no cursor, motion paused...)
   */
  step(time: number, dt: number, move: number, resY: number, right: THREE.Vector3, up: THREE.Vector3, P: ContactParams, on: boolean) {
    const { n, d, q, nx, ny, tw } = this;
    const D = this.data;
    // The graphics card keeps time with fewer digits than JavaScript does. Round our clock the same
    // way, so "the moment it slipped off" is exactly the same number here and in the shader.
    time = Math.fround(time);
    const R0 = P.radius;
    const SP = P.spacing;
    // How fast the cursor is moving (smoothed over a few frames: mouse reports arrive unevenly).
    this.speed += (move / Math.max(dt, 1e-3) - this.speed) * (1 - Math.exp(-dt / 0.06));
    // A fast cursor can't hold on to a strand for as long (1 = full grip, 0.5 at slipSpeed).
    const grip = 1 / (1 + this.speed / (P.slipSpeed * resY));
    const follow = 1 - Math.exp(-P.track * dt);
    const slide = 1 - Math.exp(-P.slide * dt);
    const canCatch = P.catchStill || move > 0.25;
    let dirty = false;

    // Each hooked strand eases toward its place in the bunch (when one in front slips off, the rest close up).
    for (let s = 0; s < 2; s++) {
      const list = this.pile[s];
      const ease = Math.min(1, dt * 14);
      for (let k = 0; k < list.length; k++) this.rank[list[k]] += (k - this.rank[list[k]]) * ease;
    }

    for (let i = 0; i < n; i++) {
      let di = on ? d[i] : NaN;
      const ok = di === di; // false for NaN
      if (this.held[i]) {
        dirty = true;
        if (!ok) {
          this.release(i, time, P, right, up); // the cursor is gone: let it swing back
          this.prevD[i] = NaN;
          continue;
        }
        const s = this.side[i];
        // Its sideways direction turns gently toward the direction just measured (the hooked spot may have
        // slid round a curve of the strand), so the bend swings round instead of snapping.
        const turn = 1 - Math.exp(-28 * dt);
        let ax = this.sx[i] + (nx[i] - this.sx[i]) * turn;
        let ay = this.sy[i] + (ny[i] - this.sy[i]) * turn;
        const al = Math.hypot(ax, ay) || 1;
        ax /= al;
        ay /= al;
        this.sx[i] = nx[i] = ax;
        this.sy[i] = ny[i] = ay;
        // How far the strand's resting line is from the cursor, sideways (px), and how far along the strand the cursor has moved on.
        di = -(this.ex[i] * ax + this.ey[i] * ay);
        const along = (this.ex[i] * ay - this.ey[i] * ax) / Math.max(this.pxq[i], 1e-6);
        const reach = R0 + this.rank[i] * SP; // where this strand sits against the cursor / the bunch
        const cross = -s * di; // how far the cursor itself has gone past the strand's resting line (px)
        if (cross > 0) {
          if (this.crossT[i] < 0) this.crossT[i] = time;
        } else this.crossT[i] = -1;
        // It slips off once dragged far enough off its own line (sooner under a fast cursor). Held still, it slowly works itself loose.
        const limit = this.crossT[i] < 0 ? Infinity : this.slip[i] * grip * Math.exp(-(time - this.crossT[i]) / P.creep);

        // 1) Left alone, the strand springs back toward its own line (a swing that dies away).
        const vary = 1 - P.vary + 2 * P.vary * this.sv[i];
        const g = P.damp * vary;
        const w = P.omega * vary;
        const x0 = this.x[i];
        // (stick: it only keeps the speed that takes it back toward its line, so it can't coast out ahead of the cursor.)
        const v0 = P.stick ? Math.min(this.v[i], 0) : this.v[i];
        const B = (v0 + g * x0) / w;
        const e = Math.exp(-g * dt);
        const c = Math.cos(w * dt);
        const sn = Math.sin(w * dt);
        let x1 = e * (x0 * c + B * sn);
        let v1 = e * (-g * (x0 * c + B * sn) + w * (B * c - x0 * sn));
        // 2) ...but it can't pass through the cursor. (If it is still swinging from an earlier slip-off,
        //    that swing already moves it: the cursor only pushes the rest.)
        const push = reach - s * di - s * this.ringPx(i, q[i], time, P, right, up);
        const touching = push > x1 - 0.5;
        if (push > x1) {
          const free = x1;
          // (It has weight: it can only follow so fast, and it takes a moment to get up to speed.)
          const top = P.maxSpeed * resY;
          const vMax = P.accel > 0 ? Math.min(top, Math.max(this.v[i], 0) + (top * dt) / P.accel) : top;
          x1 = Math.min(x0 + (push - x0) * follow, x0 + vMax * dt);
          if (x1 < free) x1 = free;
          v1 = (x1 - x0) / Math.max(dt, 1e-3);
        }
        this.x[i] = x1;
        this.v[i] = v1;
        if (this.age[i] < 65535) this.age[i]++;

        // (x1 - reach = how far the strand itself has been dragged past the point where the cursor's middle reached its line.)
        if (touching && (x1 - reach > limit || x1 > this.maxPull[i])) {
          this.release(i, time, P, right, up);
        } else if (!touching && Math.abs(x1) < 0.4 && Math.abs(v1) < 6) {
          this.unhold(i, time, P); // back on its own line, and the cursor has left it alone
        } else if (!touching && Math.abs(along * this.pxq[i]) > P.letGo) {
          // The cursor has moved off along the strand, away from where it held it: the strand is free again
          // and swings back by itself (from exactly where it is, at exactly the speed it has).
          this.release(i, time, P, right, up, true);
        } else {
          // The hooked spot slides along the strand to stay with the cursor (applied just before the next measurement).
          const maxSlide = 150 * dt; // (world units per second: fast enough to keep up with any hand)
          this.slideBy[i] = touching ? Math.max(-maxSlide, Math.min(maxSlide, along * slide)) : 0;
          const pull = x1 * tw[i] * s; // world units
          const hw = this.reach(i, q[i], pull, P, this.hw);
          const h0 = this.at(0, i);
          const h1 = this.at(1, i);
          D[h0] = q[i];
          D[h0 + 1] = hw[0];
          D[h0 + 2] = 1e9; // hooked now
          D[h0 + 3] = 1e9; // busy for as long as it is hooked
          D[h1] = (right.x * nx[i] + up.x * ny[i]) * pull;
          D[h1 + 1] = (right.y * nx[i] + up.y * ny[i]) * pull;
          D[h1 + 2] = (right.z * nx[i] + up.z * ny[i]) * pull;
          D[h1 + 3] = hw[1];
        }
        this.prevD[i] = NaN;
        continue;
      }

      if (!ok) {
        this.prevD[i] = NaN;
        continue;
      }
      // A free strand. Where is it really, if it is still swinging from a slip-off?
      const swinging = time <= D[this.at(0, i) + 3];
      const de = swinging ? di + this.ringPx(i, q[i], time, P, right, up) : di;
      const pd = this.prevD[i];
      const pq = this.prevQ[i];
      this.prevD[i] = de;
      this.prevQ[i] = q[i]; // (kept up to date even while it can't be caught, so a crossing is always placed right)
      if (time < this.cool[i]) continue;
      const s0 = de > 0 ? 1 : -1;
      let s = 0;
      let jumped = false;
      // A fast cursor jumped clean over it since the last frame: it catches on the side it came from.
      // (Only when both measurements were taken at about the same place on the strand: where a strand curves
      // sharply, its nearest point can hop along it from one frame to the next, and that is not a crossing.)
      const near = Math.abs(q[i] - pq) < 0.6;
      if (near && pd === pd && pd * de < 0 && (swinging || (canCatch && Math.abs(pd) + Math.abs(de) <= move * 1.25 + 6))) {
        s = pd > 0 ? 1 : -1;
        jumped = true;
      }
      // Or the cursor (or the bunch already on that side of it) has reached it.
      else if (canCatch && Math.abs(de) < R0 + this.pile[s0 > 0 ? 1 : 0].length * SP) s = s0;
      if (s) {
        const list = this.pile[s > 0 ? 1 : 0];
        this.held[i] = 1;
        this.side[i] = s;
        this.rank[i] = list.length;
        list.push(i);
        this.heldCount++;
        this.x[i] = 0;
        this.v[i] = 0;
        this.sx[i] = nx[i];
        this.sy[i] = ny[i];
        this.slideBy[i] = 0;
        this.age[i] = 0;
        this.crossT[i] = -1;
        this.slip[i] = (P.slipMin + (P.slipMax - P.slipMin) * Math.pow(Math.random(), P.slipSkew)) * resY;
        // Hooked where the cursor crossed it (not where the cursor has got to since).
        if (jumped) q[i] = pq + (q[i] - pq) * (Math.abs(pd) / (Math.abs(pd) + Math.abs(de)));
        const h0 = this.at(0, i);
        D[h0] = q[i];
        D[h0 + 2] = 1e9;
        D[h0 + 3] = 1e9;
        dirty = true;
      }
    }
    if (dirty) this.tex.needsUpdate = true;
    // (Slip-offs keep playing in the shader with no help from here.)
    if (dirty || this.busyUntil > time) {
      let until = -1;
      for (let i = 0; i < n; i++) {
        const u = D[this.at(0, i) + 3];
        if (u < 1e8 && u > until) until = u;
      }
      this.busyUntil = until;
    }
  }

  dispose() {
    this.tex.dispose();
  }
}
