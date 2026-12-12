// The form panel's glass, drawn by the 3D scene itself (sign-in and sign-up pages).
//
// The form side of the page is a thick sheet of glass lying over the fibers.
// Its left side is a rounded, polished edge (like the edge of a glass table
// top). This file is the last step of the scene's drawing ("post-processing"):
// for every pixel on screen it works out what you would really see there.
//
//   * Left of the glass: the fibers, with the sheet's soft shadow and a thin
//     line of light that the rounded edge focuses onto them (a "caustic").
//   * On the rounded edge: the fibers seen THROUGH the curved glass. Like a
//     lens, the curve pulls the fibers in from outside and squeezes them,
//     and splits their colors slightly (each color bends a little
//     differently, as in a prism). Thick glass looks faintly green-blue at its
//     edges, so the light that travels the longest way through it is tinted.
//     At steep angles glass also reflects (more the steeper it is), so the
//     edge mirrors a little of the scene beside it. A key light from the upper
//     left puts a crisp highlight along the curve and a glint on the rim; the
//     cursor brings its own light, so the highlight follows it up and down.
//     A real polished edge is never perfectly even, so the curve has a faint,
//     slow waviness.
//   * Where the curve meets the flat face: a hairline dark seam and a fine
//     light line, as on cut glass.
//   * Inside (the flat face): frosted glass, mostly the panel colour (86%),
//     so the fibers flow faintly behind the form without drowning it.
//
// All sizes are in CSS pixels, so it looks the same on every screen.
import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

/** The bevel (the rounded edge) is this wide, in CSS px. */
export const EDGE_WIDTH = 36;

export function makeGlassEdgePass(): ShaderPass {
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null }, // the finished picture of the scene
      uRes: { value: new THREE.Vector2(1, 1) }, // screen size in CSS px
      uEdge: { value: -1 }, // where the glass starts (CSS px from the left); below 0 = no glass
      uBody: { value: new THREE.Color("#060607") }, // the panel's colour (the page colour)
      uTint: { value: 0.86 }, // how solid the flat face is (0 clear, 1 solid)
      uLightMode: { value: 0 }, // 1 on the light theme (white glass)
      uPtr: { value: new THREE.Vector3(0, 0, 0) }, // cursor x, y (from the bottom) and 1 when it is on the page
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform vec2 uRes;
      uniform float uEdge;
      uniform vec3 uBody;
      uniform float uTint;
      uniform float uLightMode;
      uniform vec3 uPtr;
      varying vec2 vUv;

      const float W = ${EDGE_WIDTH.toFixed(1)}; // bevel width (px)
      const float T = 110.0;                    // how thick the glass looks (px): how far the edge bends things

      // The scene at a point given in px (clamped to the screen).
      vec3 scene(vec2 px) { return texture2D(tDiffuse, clamp(px / uRes, vec2(0.001), vec2(0.999))).rgb; }

      // Smooth 1D noise (for the faint waviness of a hand-polished edge).
      float hash(float n) { return fract(sin(n) * 43758.5453123); }
      float noise(float x) { float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(hash(i), hash(i + 1.0), f); }

      // Frosted glass: an average of 16 nearby points in a small spiral (a soft blur).
      vec3 frost(vec2 px) {
        vec3 sum = vec3(0.0);
        for (int i = 0; i < 16; i++) {
          float r = 9.0 * sqrt((float(i) + 0.5) / 16.0);
          float a = float(i) * 2.39996; // golden angle: evenly spread points
          sum += scene(px + vec2(cos(a), sin(a)) * r);
        }
        return sum / 16.0;
      }

      void main() {
        vec2 px = vUv * uRes;                 // this pixel, in CSS px (y counts up from the bottom)
        vec3 base = scene(px);
        if (uEdge < 0.0) { gl_FragColor = vec4(base, 1.0); return; }

        float s = px.x - uEdge;               // distance into the glass (below 0 = left of it)
        float yN = px.y / uRes.y;             // 0 at the bottom, 1 at the top

        // How much light reaches this part of the edge: the key light comes from the
        // upper left, so the top is brighter; the cursor adds its own light near it.
        float key = 0.55 + 0.45 * smoothstep(0.0, 1.0, yN);
        float cur = uPtr.z * exp(-pow((px.y - uPtr.y) / 150.0, 2.0)) * exp(-abs(uPtr.x - uEdge) / 420.0);
        float light = key + 0.9 * cur;
        float hiMul = mix(1.0, 0.55, uLightMode); // highlights read less on white glass

        // ---- Left of the glass: soft shadow + the focused line of light ----
        if (s < 0.0) {
          vec3 c = base * (1.0 - 0.26 * exp(s / 16.0));                                  // the sheet's shadow
          c += vec3(0.55, 0.76, 1.0) * exp(-pow((s + 5.0) / 3.5, 2.0)) * 0.11 * light;   // caustic (cool)
          c += vec3(1.0, 0.55, 0.32) * exp(-pow((s + 9.5) / 3.0, 2.0)) * 0.035 * light;  // its warm fringe
          gl_FragColor = vec4(c, 1.0);
          return;
        }

        // ---- The flat face: frosted, mostly the panel colour ----
        vec3 body = mix(frost(px), uBody, uTint);
        body += (1.0 - uLightMode) * 0.016 * key * exp(-s / 480.0); // faint sheen near the lit edge

        if (s > W + 4.0) { gl_FragColor = vec4(body, 1.0); return; }

        // ---- The rounded edge ----
        float u = clamp(s / W, 0.0, 1.0);          // 0 at the rim, 1 where the face turns flat
        float sinT = clamp(1.0 - u, 0.0, 0.985);   // the surface's tilt (a quarter circle)
        float cosT = sqrt(1.0 - sinT * sinT);
        float wob = (noise(px.y * 0.03) - 0.5) * 1.6 + (noise(px.y * 0.27 + 7.0) - 0.5) * 0.45; // polish waviness (px)

        // Refraction (Snell's law): each colour bends a little differently.
        vec3 ior = vec3(1.492, 1.512, 1.534);
        vec3 seen;
        for (int k = 0; k < 3; k++) {
          float n = k == 0 ? ior.r : (k == 1 ? ior.g : ior.b);
          float phi = asin(sinT) - asin(sinT / n);      // how far the ray turns inside the glass
          float off = max(-T * tan(phi) + wob, -190.0); // so the edge shows what lies further left
          vec3 c = scene(vec2(px.x + off, px.y + wob * 0.6));
          seen[k] = k == 0 ? c.r : (k == 1 ? c.g : c.b);
        }
        // Thick glass is faintly green-blue: the longer the path, the more red it soaks up.
        float path = min(1.0 / max(cosT, 0.25), 4.0) - 1.0;
        seen *= exp(-vec3(0.16, 0.05, 0.085) * path);

        // Reflection: glass mirrors more at steep angles (Fresnel). It mirrors the
        // scene beside it, mixed with a soft studio light.
        float F = 0.04 + 0.96 * pow(1.0 - cosT, 5.0);
        vec3 mirror = scene(vec2(uEdge - s * 1.7 - 6.0, px.y));
        vec3 studio = vec3(0.62, 0.70, 0.82) * 0.55 * light;
        vec3 edge = mix(seen, mix(mirror, studio, 0.55), F);

        // The rim is clear polished glass; the tint builds up toward the flat face.
        edge = mix(edge, uBody, mix(0.08, uTint, pow(u, 1.6)));

        // Highlights: the key light on the curve (crisp line + soft sheen), and a glint on the rim.
        // The edge is a long straight curve (a cylinder), so a light makes a line along it:
        // only the across-the-edge part of the half-way vector matters.
        vec2 N = vec2(-sinT, cosT);
        vec2 Hk = normalize(vec2(-0.58, 0.75) + vec2(0.0, 1.0)); // key light, upper left
        vec2 Hf = normalize(vec2(0.70, 0.62) + vec2(0.0, 1.0));  // faint fill from the right
        float nk = max(dot(N, Hk), 0.0);
        float nf = max(dot(N, Hf), 0.0);
        // A real highlight is the reflection of a light with some shape (a studio softbox),
        // so it swells and fades along the edge instead of glowing evenly like a tube.
        float box = 0.30 + 0.70 * smoothstep(0.30, 0.80, noise(px.y * 0.0055 + 3.0));
        float box2 = 0.25 + 0.75 * smoothstep(0.35, 0.85, noise(px.y * 0.009 + 11.0));
        edge += vec3(1.0, 0.98, 0.94) * pow(nk, 650.0) * 0.95 * light * box * hiMul;  // crisp highlight line
        edge += vec3(0.80, 0.88, 1.0) * pow(nk, 40.0) * 0.07 * light * box * hiMul;   // its soft glow
        edge += vec3(0.75, 0.85, 1.0) * pow(nf, 400.0) * 0.20 * key * box2 * hiMul;   // fill light line
        edge += vec3(0.90, 0.95, 1.0) * exp(-pow(s / 0.9, 2.0)) * 0.55 * light * hiMul;

        // Blend into the flat face, then the seam: a hairline dark line and a fine light line.
        vec3 c = mix(edge, body, smoothstep(W - 1.5, W + 0.5, s));
        c *= 1.0 - 0.30 * exp(-pow((s - W) / 0.8, 2.0));
        c += vec3(0.85, 0.90, 1.0) * exp(-pow((s - W - 1.7) / 0.7, 2.0)) * 0.07 * light * hiMul;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
}
