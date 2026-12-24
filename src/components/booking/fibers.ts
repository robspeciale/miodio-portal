// The light fibers behind the open times, drawn on the graphics card (WebGL2).
// Each day is a bundle of strands. Where the team is busy the bundle hangs
// loose and dim; at every open time it pulls tight and lights up. When a time
// is booked, all the bundles run together into one beam.
//
// How it works: the page tells this file where each day's column is and where
// its open times are (days()). That goes to the graphics card as a small
// picture, and the two little programs below ("shaders") bend and color every
// strand 60 times a second: VS places each point, FS colors each pixel.
// People who ask their device for less motion get the same picture, still.
// Without WebGL2 nothing is drawn; the times are ordinary buttons on top.
export type Fibers = {
  // days: the middle of each column and the height of each open time, in
  // pixels; step: how tall one opening is; from/to: where the columns begin and end.
  days(list: { x: number; open: number[] }[], step: number, from: number, to: number): void;
  focus(day: number, soft?: boolean): void; // light up one day (-1: all the same)
  beam(on: boolean): void;                  // run all the bundles into one
  pointer(x: number, y: number, live: boolean): void;
  stop(): void;                             // the page went away: free the graphics card
};

export function startFibers(canvas: HTMLCanvasElement, DAYS = 5): Fibers {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true });
  if (!gl) return { days() {}, focus() {}, beam() {}, pointer() {}, stop() {} };
  const STRANDS = 46, SEG = 170, ROW = 256;
  const VS = `#version 300 es
  precision highp float;
  in vec4 a;                       // day, strand, step 0..1, side -1/1
  uniform vec2 size, band; uniform float t, beam, beamX, wide, dpr; uniform float cx[${DAYS}]; uniform float lit[${DAYS}];
  uniform vec4 ptr;                // x, y, strength, sideways speed
  uniform sampler2D openTex;
  out float side, bright, open, heat, along, fade;
  float h(float n){ return fract(sin(n*127.1)*43758.5453); }
  vec2 spot(float day, float s, float y, out float op, out float z){
    float hold;
    int d = int(day);
    vec2 tx = texture(openTex, vec2(y, (day+.5)/${DAYS}.)).rg; op = tx.r; hold = tx.g; // lit here, pulled tight here
    float r1=h(s+day*61.), r2=h(s*3.7+day*17.), r3=h(s*9.1+day*5.);
    float py = y*size.y;
    float ang = r1*6.283 + py*(.0062+.003*r2) + t*(.10+.12*r3)*(r2>.5?1.:-1.);
    float loose = wide*(.30+.95*pow(r2,1.5));
    // each strand also wanders on its own, so the bundle looks combed, not printed
    float wander = sin(py*.0091*(1.+r3)+r1*20.+t*.23)*.34 + sin(py*.021+r2*31.-t*.17)*.12;
    float rad = mix(loose, wide*(.05+.10*r2), hold);
    float x = cx[d] + (cos(ang)+wander*(1.-hold))*rad;
    z = sin(ang);
    // into one beam
    float k = smoothstep(0.,1.,clamp(beam*1.5-r3*.5,0.,1.));
    float bx = beamX + cos(ang*1.4+t*.6)*(2.+34.*r2*r2*r2) ;
    x = mix(x,bx,k*k*(3.-2.*k));
    // the pointer parts the strands softly
    vec2 dl = vec2(x,py)-ptr.xy; float q = exp(-dot(dl,dl)/(size.x<700.?2600.:7200.));
    x += q*ptr.z*(sign(dl.x+.01)*min(abs(dl.x)+7.,20.)*.8 + ptr.w*(.5+.5*r2));
    return vec2(x,py);
  }
  void main(){
    float op,z,o2,z2; vec2 p=spot(a.x,a.y,a.z,op,z), p2=spot(a.x,a.y,a.z+.004,o2,z2);
    vec2 n=normalize(vec2(-(p2.y-p.y),p2.x-p.x));
    float w = (h(a.y*5.3)>.86?3.6:2.3) + op*.8 + beam*1.2;
    p += n*a.w*w;
    side=a.w; open=op*(1.-smoothstep(0.,.7,beam)); along=a.z; heat=h(a.y*2.9+a.x);
    float hero = h(a.y*5.3)>.86?1.9:1.;
    fade = mix(.10,1.,smoothstep(band.x-46.,band.x+30.,a.z*size.y)) * mix(.06,1.,1.-smoothstep(band.y,band.y+90.,a.z*size.y)); fade=mix(fade,1.,smoothstep(.3,1.,beam));
    bright = lit[int(a.x)]*hero*(.40+.60*(z*.5+.5));
    gl_Position=vec4(p/size*vec2(2,-2)+vec2(-1,1),0,1);
  }`;
  const FS = `#version 300 es
  precision highp float; in float side,bright,open,heat,along,fade; uniform float t,beam; out vec4 o;
  void main(){
    float d=abs(side), core=exp(-d*d*9.), halo=exp(-d*d*2.2)-.11;
    float sp=.035+.09*heat, u=fract(along*1.6+heat*7.-t*sp);
    float pulse=smoothstep(.90,.995,u)*(1.-smoothstep(.995,1.,u));
    vec3 idle=vec3(.20,.33,.56), hot=vec3(.16,.55,1.), white=vec3(.80,.93,1.);
    vec3 c=mix(idle,hot,max(open,beam*.9));
    float e=(.17+.46*open+-.115*beam)*bright*fade;
    float ends=smoothstep(0.,.10,along)*(1.-smoothstep(.90,1.,along)); ends=mix(ends,1.,beam);
    vec3 rgb=(c*(halo*.42+core*.7)+white*core*(.12+.30*open+pulse*2.2+beam*.1))*e*ends;
    rgb=max(rgb,0.); o=vec4(rgb,max(rgb.r,max(rgb.g,rgb.b)));
  }`;
  const sh = (k: number, s: string) => { const x = gl.createShader(k)!; gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error('fibers', gl.getShaderInfoLog(x)); return x; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
  const v: number[] = [];
  for (let d = 0; d < DAYS; d++) for (let s = 0; s < STRANDS; s++) {
    if (v.length) v.push(...v.slice(-4), d, s, 0, -1); // hidden joins between strands
    for (let i = 0; i <= SEG; i++) v.push(d, s, i / SEG, -1, d, s, i / SEG, 1);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
  const U = (n: string) => gl.getUniformLocation(pr, n), u = { size: U('size'), band: U('band'), t: U('t'), beam: U('beam'), beamX: U('beamX'), wide: U('wide'), cx: U('cx'), lit: U('lit'), ptr: U('ptr') };
  const now = new Float32Array(DAYS * ROW * 2), goal = new Float32Array(DAYS * ROW * 2);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  for (const [k, x] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, x);
  const bytes = new Uint8Array(DAYS * ROW * 2);
  const each = (n: number) => Array<number>(DAYS).fill(n), lit = each(1);
  let top = 0, end = 1e4, xs = each(0), wide = 40, litGoal = each(1), beam = 0, beamGoal = 0, W = 0, H = 0, px = -999, py = -999, tx = -999, ty = -999, ps = 0, on = 0, vx = 0, last = 0, clock = 20, frameId = 0;
  const calm = matchMedia('(prefers-reduced-motion:reduce)');
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  function frame(ms: number) {
    if (!gl) return;
    frameId = requestAnimationFrame(frame);
    if (!canvas.offsetParent) return;
    const dt = Math.min(.05, (ms - last) / 1000 || .016); last = ms; if (!calm.matches) clock += dt;
    const ease = (k: number) => calm.matches ? 1 : 1 - Math.exp(-dt * k);
    const r = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
    W = w; H = h; gl.viewport(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < now.length; i++) { now[i] += (goal[i] - now[i]) * ease(5); bytes[i] = now[i] * 255; }
    for (let i = 0; i < DAYS; i++) lit[i] += (litGoal[i] - lit[i]) * ease(5);
    beam += (beamGoal - beam) * ease(2.6);
    const ox = px; px += (tx - px) * ease(12); py += (ty - py) * ease(12); ps += (on - ps) * ease(6); vx += (Math.max(-26, Math.min(26, (px - ox) * 1.6)) - vx) * ease(8);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, ROW, DAYS, 0, gl.RG, gl.UNSIGNED_BYTE, bytes);
    gl.uniform2f(u.size, W, H); gl.uniform2f(u.band, top, end); gl.uniform1f(u.t, clock); gl.uniform1f(u.beam, beam); gl.uniform1f(u.beamX, W / 2); gl.uniform1f(u.wide, wide);
    gl.uniform1fv(u.cx, xs); gl.uniform1fv(u.lit, lit); gl.uniform4f(u.ptr, px, py, calm.matches ? 0 : ps, vx);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, v.length / 4);
  }
  frameId = requestAnimationFrame(frame);
  return {
    days(list, step, from, to) { top = from; end = to;
      const h = canvas.clientHeight || 1; xs = list.map(d => d.x); wide = Math.min(78, (xs[1] - xs[0]) * .50);
      list.forEach((d, i) => { for (let j = 0; j < ROW; j++) { const y = j / (ROW - 1) * h; let o = 0, k = 0; for (const s of d.open) { const q = (y - s) / (step * .62), g = Math.max(0, Math.abs(y - s) - step * .3) / (step * 1.5); o = Math.max(o, Math.exp(-q * q * q * q)); k = Math.max(k, Math.exp(-g * g * 1.6)); } goal[(i * ROW + j) * 2] = o; goal[(i * ROW + j) * 2 + 1] = k; } });
    },
    focus(i, soft) { litGoal = lit.map((_, k) => i < 0 ? 1 : k === i ? 1.55 : soft ? .8 : .3); },
    beam(on) { beamGoal = on ? 1 : 0; },
    pointer(x, y, live) { if (!on && live) { px = x; py = y; } tx = x; ty = y; on = live ? 1 : 0; },
    stop() { cancelAnimationFrame(frameId); },
  };
}
