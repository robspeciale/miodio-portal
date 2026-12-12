// The form panel's glass, drawn by the 3D scene itself (sign-in and sign-up pages).
//
// The form side of the page is a sheet of liquid glass lying over the fibers.
// This file is the last step of the scene's drawing ("post-processing"): for
// every pixel it works out what you would see there.
//
// Rob (Dec 12) wants the edge SUBTLE but real, like Apple-style liquid glass:
//   * Along the left edge, a narrow rounded rim (18px) acts as a gentle lens:
//     the fibers just behind it bend a few pixels toward the edge, with the
//     faintest colour split, and the glass is clearer and polished there.
//   * A thin rim light (about 1px) traces the edge: brighter toward the top,
//     where the light comes from, and near the cursor.
//   * Inside: frosted glass, mostly the panel colour (86%), so the fibers flow
//     faintly behind the form without drowning it.
//   * No heavy highlights, coloured tint, seams or shadows (the first version
//     had them and Rob found it overkill).
//
// All sizes are in CSS pixels, so it looks the same on every screen.
import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

/** The rounded rim is this wide, in CSS px. */
export const EDGE_WIDTH = 18;

export function makeGlassEdgePass(): ShaderPass {
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null }, // the finished picture of the scene
      uRes: { value: new THREE.Vector2(1, 1) }, // screen size in CSS px
      uEdge: { value: -1 }, // where the glass starts (CSS px from the left); below 0 = no glass
      uBody: { value: new THREE.Color("#060607") }, // the panel's colour (the page colour)
      uTint: { value: 0.86 }, // how solid the glass is (0 clear, 1 solid)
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

      const float W = ${EDGE_WIDTH.toFixed(1)}; // rim width (px)

      // The scene at a point given in px (clamped to the screen).
      vec3 scene(vec2 px) { return texture2D(tDiffuse, clamp(px / uRes, vec2(0.001), vec2(0.999))).rgb; }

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
        float s = px.x - uEdge;               // distance into the glass (below 0 = left of it)
        if (uEdge < 0.0 || s < 0.0) { gl_FragColor = vec4(scene(px), 1.0); return; }

        // Light on the rim: from the top, plus a little near the cursor.
        float yN = px.y / uRes.y;
        float cur = uPtr.z * exp(-pow((px.y - uPtr.y) / 160.0, 2.0)) * exp(-abs(uPtr.x - uEdge) / 500.0);
        float light = 0.45 + 0.55 * smoothstep(0.0, 1.0, yN) + 0.6 * cur;

        // How far into the rim (0 at the edge, 1 where the glass is flat).
        float u = clamp(s / W, 0.0, 1.0);
        float curve = 1.0 - u;
        curve = curve * curve;                // strongest right at the edge, gone by the flat part

        // The gentle lens: what is behind the rim is drawn from a few px further
        // left (at most 14px), with a faint colour split (red bends a hair less
        // than blue). Right at the rim the glass is polished (sharp); it turns
        // frosted toward the flat part.
        float bend = 14.0 * curve;
        vec3 sharp = vec3(
          scene(vec2(px.x - bend * 0.92, px.y)).r,
          scene(vec2(px.x - bend, px.y)).g,
          scene(vec2(px.x - bend * 1.08, px.y)).b);
        vec3 seen = mix(frost(vec2(px.x - bend, px.y)), sharp, curve);

        // Glass: clearer at the rim, the panel colour everywhere else.
        vec3 c = mix(seen, uBody, uTint - 0.42 * curve);

        // The rim light: a thin bright line on the very edge and a soft glow just inside it.
        float line = exp(-pow(s / 1.0, 2.0));
        float glow = exp(-s / 6.0);
        vec3 rimColor = mix(vec3(0.82, 0.90, 1.0), vec3(1.0), uLightMode);
        c += rimColor * (line * 0.55 + glow * 0.16) * light * mix(1.0, 0.7, uLightMode);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
}
