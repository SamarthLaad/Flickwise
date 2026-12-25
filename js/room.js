/*
 * room.js - draws the shooting range on the graphics card.
 *
 * There are no 3D models. For every pixel, the shader below shoots a ray from the eye,
 * works out which wall, floor, pillar or target it hits, and lights that point using the
 * three ceiling lights. This is a tiny "ray caster", and it runs in parallel for all pixels.
 *
 * Axes: x right, y up, z forward, in metres. The eye is at (0, 0, 0).
 */
(function () {
  'use strict';
  // [x, y, z of the centre], [half sizes], kind. Shared by both ways of drawing.
  const BOXES = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    BOXES.push([[sx * 12.6, 1.3, sz * 5], [0.6, 3, 0.6], 1], [[sx * 5, 1.3, sz * 12.6], [0.6, 3, 0.6], 1],
      [[sx * 11.4, -0.9, sz * 11.8], [1.3, 0.8, 0.9], 2]);
  }
  const vec = (v) => `vec3(${v.map((x) => x.toFixed(3)).join(', ')})`;

  const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }';
  const FRAG = `
precision highp float;
uniform vec2 res;        // canvas size in pixels
uniform float focal;     // focal length in pixels
uniform vec2 view;       // yaw, pitch in radians
uniform vec4 target;     // unit direction, angular radius in radians (0 = no target)
uniform float lit;       // 1 while the crosshair is on a tracked target
uniform float day;       // 0 = dark range, 1 = bright range
uniform float samples;   // rays per pixel: more rays, smoother edges

const float HALF = 14.0, FLOOR = -1.7, CEIL = 4.3, FAR = 9.0; // FAR = distance to the target

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// Fine grain that fades to its average when it gets smaller than a pixel, so it never flickers.
float grain(vec2 uv, float scale, vec2 w) {
  return mix(noise(uv * scale), 0.5, smoothstep(0.35, 1.0, max(w.x, w.y) * scale));
}
// A sharp edge at v = 0, softened over exactly one pixel (w).
float edge(float v, float w) { return clamp(v / max(w, 1e-4) + 0.5, 0.0, 1.0); }
// Gaps between panels. w = size of this pixel on the surface, separately across and along,
// so a gap seen at a steep angle stays sharp one way while fading the other.
float gap(vec2 uv, vec2 size, float width, vec2 w) {
  vec2 d = (0.5 - abs(fract(uv / size) - 0.5)) * size, ww = max(w, vec2(1e-4));
  vec2 g = clamp((width - d) / ww + 0.5, 0.0, 1.0) * min(vec2(1.0), 2.0 * width / ww);
  return max(g.x, g.y);
}
float strip(float x) { return min(min(abs(x + 8.0), abs(x)), abs(x - 8.0)); } // distance to nearest ceiling light

// Light arriving at point p with surface direction n, from three long ceiling lights.
float lamps(vec3 p, vec3 n) {
  float sum = 0.0;
  for (int i = -1; i <= 1; i++) {
    vec2 to = vec2(float(i) * 8.0 - p.x, CEIL - 0.05 - p.y);
    float d = length(to) + 0.25;
    sum += max(0.0, dot(n.xy, to / d) * 0.85 + 0.15) / d;
  }
  return sum;
}

// Nearest thing the ray has hit so far.
float T; vec3 N; float KIND; vec3 MID; vec3 SIZE;

// Ray against a box with centre c and half-size h. Keeps it if it is the nearest hit.
// Written with plain ifs and no divisions by zero, because graphics cards differ there.
void box(vec3 d, vec3 c, vec3 h, float kind) {
  vec3 t0 = (c - h) / d, t1 = (c + h) / d;
  vec3 a = min(t0, t1), b = max(t0, t1);
  float enter = a.x; vec3 n = vec3(d.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0);
  if (a.y > enter) { enter = a.y; n = vec3(0.0, d.y > 0.0 ? -1.0 : 1.0, 0.0); }
  if (a.z > enter) { enter = a.z; n = vec3(0.0, 0.0, d.z > 0.0 ? -1.0 : 1.0); }
  float leave = min(min(b.x, b.y), b.z);
  if (enter > 1.0 && enter < leave && enter < T) { T = enter; N = n; KIND = kind; MID = c; SIZE = h; }
}
// How much a box standing on the floor darkens the floor around it.
float GROUND;
void ground(vec3 p, vec3 c, vec3 h) {
  float away = length(max(abs(p.xz - c.xz) - h.xz, 0.0));
  GROUND *= 1.0 - 0.6 * exp(-away * 2.6);
}
float safe(float v) { return abs(v) < 0.0001 ? 0.0001 : v; }
// Turn a camera direction into a room direction: pitch, then yaw.
vec3 turn(vec3 r) {
  float cy = cos(view.x), sy = sin(view.x), cp = cos(view.y), sp = sin(view.y);
  float y = r.y * cp + r.z * sp, z = -r.y * sp + r.z * cp;
  return vec3(r.x * cy + z * sy, y, -r.x * sy + z * cy);
}

// Colour seen along the ray through one point of the screen.
vec3 shade(vec2 at, float spread) {
  vec3 r = turn(vec3((at - 0.5 * res) / focal, 1.0));
  r = vec3(safe(r.x), safe(r.y), safe(r.z));
  vec3 d = normalize(r);

  // The room itself: we are inside a box, so take the nearest wall in the ray's direction.
  float wx = HALF / abs(r.x), wy = (r.y > 0.0 ? CEIL : FLOOR) / r.y, wz = HALF / abs(r.z);
  T = wx; N = vec3(r.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0); KIND = 0.0;
  if (wy < T) { T = wy; N = vec3(0.0, r.y > 0.0 ? -1.0 : 1.0, 0.0); }
  if (wz < T) { T = wz; N = vec3(0.0, 0.0, r.z > 0.0 ? -1.0 : 1.0); }

  // Pillars (1) and crates (2), all further away than the target so they never hide it.
  // The BOXES list above is pasted in here.
  //BOXES
  vec3 n = N, p = r * T; float thing = KIND;

  // How far does the hit point move when we go one pixel right, or one pixel up?
  vec3 rx = turn(vec3(spread / focal, 0.0, 0.0)), ry = turn(vec3(0.0, spread / focal, 0.0));
  float facing = dot(n, r);
  vec3 px = T * (rx - r * dot(n, rx) / facing), py = T * (ry - r * dot(n, ry) / facing);
  vec3 step3 = sqrt(px * px + py * py);

  bool side = abs(n.x) > 0.5, flat_ = abs(n.y) > 0.5;
  vec3 from = thing > 0.5 ? p - (MID - SIZE) : p - vec3(0.0, FLOOR, 0.0);
  vec2 uv = side ? from.zy : flat_ ? from.xz : from.xy;
  vec2 w = side ? step3.zy : flat_ ? step3.xz : step3.xy;
  float light = lamps(p, n), glow = 0.0;
  vec3 base;

  if (thing > 1.5) {                                          // wooden crates: planks inside a frame
    vec2 full = 2.0 * (side ? SIZE.zy : flat_ ? SIZE.xz : SIZE.xy);
    vec2 rim = min(uv, full - uv);
    float frame = 1.0 - edge(min(rim.x, rim.y) - 0.13, max(w.x, w.y));
    float plank = floor(uv.y / 0.21);
    vec3 wood = mix(vec3(0.27, 0.175, 0.09), vec3(0.40, 0.275, 0.155), grain(uv + plank * 3.7, 9.0, w * vec2(0.2, 1.0)) * 0.6 + 0.4 * hash(vec2(plank, MID.x)));
    wood *= 1.0 - 0.7 * gap(uv, vec2(99.0, 0.21), 0.006, w);
    base = mix(wood, vec3(0.44, 0.31, 0.18) * (0.9 + 0.2 * grain(uv, 11.0, w)), frame);
    float seam = abs(min(rim.x, rim.y) - 0.135);
    base *= 1.0 - 0.55 * (1.0 - edge(seam - 0.008, max(w.x, w.y)));
  } else if (n.y > 0.5) {                                     // rubber floor tiles
    base = vec3(0.105, 0.115, 0.12) * (0.88 + 0.24 * grain(uv, 42.0, w)) * (0.93 + 0.14 * hash(floor(uv)));
    base *= 1.0 - 0.6 * gap(uv, vec2(1.0), 0.007, w);
    // The ceiling lights reflect softly in it.
    vec3 m = reflect(d, n); vec3 up = p + m * ((CEIL - p.y) / m.y);
    float fresnel = 0.045 + 0.5 * pow(1.0 - abs(d.y), 4.0);
    glow += (1.0 - smoothstep(9.0, 13.0, abs(up.z))) * fresnel * (1.0 - smoothstep(0.1, 1.2, strip(up.x))) * 0.55;
    GROUND = 1.0;
    //GROUND
    light *= GROUND;
  } else if (n.y < -0.5) {                                    // ceiling panels with light strips
    base = vec3(0.13, 0.14, 0.15) * (1.0 - 0.6 * gap(uv, vec2(2.0), 0.012, w));
    light = 0.26 + 0.34 / (1.0 + 3.0 * strip(p.x));
    float along = 12.5 - abs(p.z), across = strip(p.x);
    float housing = edge(0.26 - across, w.x) * edge(along + 0.1, w.y);
    base = mix(base, vec3(0.03), housing);                    // black metal around each light
    glow += edge(0.16 - across, w.x) * edge(along, w.y) * 1.6;
  } else {                                                    // concrete walls and pillars
    vec2 panel = floor(uv / 2.0);
    base = vec3(0.36, 0.38, 0.385) * (0.9 + 0.17 * hash(panel + n.xz * 7.0));
    base *= 0.93 + 0.08 * noise(uv * 1.7) + 0.07 * grain(uv, 26.0, w);
    base *= 1.0 - 0.7 * gap(uv, vec2(2.0), 0.011, w);
    // Four small round holes per panel, as left behind when real concrete is cast.
    vec2 hole = abs(abs(fract(uv / 2.0) - 0.5) - 0.32) * 2.0;
    base *= 1.0 - 0.65 * (1.0 - edge(length(hole) - 0.032, max(w.x, w.y)));
    if (thing < 0.5) {                                        // painted band, white line, black skirting
      base = mix(base, vec3(0.05, 0.17, 0.19) * (0.95 + 0.1 * grain(uv, 20.0, w)), edge(1.0 - uv.y, w.y));
      base = mix(base, vec3(0.42), edge(0.025 - abs(uv.y - 1.0), w.y));
      base = mix(base, vec3(0.025), edge(0.12 - uv.y, w.y));
    }
  }
  if (thing < 0.5) {
    // Corners get a little less light, and a thin black trim keeps them crisp.
    vec3 e = vec3(HALF - abs(p.x), min(p.y - FLOOR, CEIL - p.y), HALF - abs(p.z)) + abs(n) * 99.0;
    float near = min(min(e.x, e.y), e.z);
    light *= (0.72 + 0.28 * smoothstep(0.0, 0.45, near)) * (0.8 + 0.2 * smoothstep(0.0, 1.8, near));
    float post = side ? e.z : e.x;
    if (!flat_) base = mix(base, vec3(0.03), edge(0.05 - post, w.x));
  } else light *= 0.62 + 0.38 * smoothstep(0.0, 0.7, p.y - FLOOR);

  vec3 warm = vec3(1.0, 0.965, 0.91);
  base = mix(base, base * 1.5 + 0.07, day);
  float power = mix(1.4, 3.3, day);

  // Target: a ball at distance FAR, plus its soft shadow on the floor.
  vec3 C = target.xyz * FAR; float R = FAR * sin(target.w);
  if (target.w > 0.0 && n.y > 0.5 && thing < 0.5) {
    vec2 s = (p.xz - C.xz) / (R * 2.2);
    light *= 1.0 - 0.5 * exp(-dot(s, s));
  }
  vec3 col = base * light * power * warm + glow * warm * mix(0.8, 1.0, day);

  if (target.w > 0.0 && dot(d, C) > 0.0) {
    float miss = length(cross(d, C));
    float cover = edge(R - miss, FAR / focal * spread);
    if (cover > 0.0) {
      float inside = sqrt(max(0.0, R * R - miss * miss));
      vec3 hit = d * (dot(d, C) - inside), bn = normalize(hit - C);
      vec3 paint = mix(vec3(1.0, 0.12, 0.025), vec3(0.08, 0.78, 0.55), lit);
      float shine = pow(max(0.0, dot(reflect(d, bn), normalize(vec3(-hit.x * 0.3, CEIL - hit.y, -hit.z * 0.3)))), 30.0);
      vec3 ball = paint * (0.62 + 0.5 * max(0.0, bn.y * 0.7 + 0.3)) + shine * 0.4;
      ball *= 0.75 + 0.25 * smoothstep(0.0, 0.5, inside / R);  // darker rim, easier to see
      col = mix(col, ball, cover);
    }
  }
  col = col / (1.0 + 0.25 * col);                             // soften the brightest parts
  return pow(col, vec3(1.0 / 2.2));
}

void main() {
  vec3 col = vec3(0.0);
  float spread = samples > 1.5 ? 0.7 : 1.0;
  if (samples < 1.5) col = shade(gl_FragCoord.xy, spread);
  else {                                                      // four rays in a tilted square
    col += shade(gl_FragCoord.xy + vec2(0.125, 0.375), spread);
    col += shade(gl_FragCoord.xy + vec2(-0.375, 0.125), spread);
    col += shade(gl_FragCoord.xy + vec2(-0.125, -0.375), spread);
    col += shade(gl_FragCoord.xy + vec2(0.375, -0.125), spread);
    col *= 0.25;
  }
  col += (hash(gl_FragCoord.xy) - 0.5) / 255.0;               // hides colour banding
  gl_FragColor = vec4(col, 1.0);
}`.replace('//BOXES', BOXES.map(([c, h, k]) => `box(r, ${vec(c)}, ${vec(h)}, ${k}.0);`).join('\n  '))
    .replace('//GROUND', BOXES.map(([c, h]) => `ground(p, ${vec(c)}, ${vec(h)});`).join('\n    '));

  const RAD = Math.PI / 180;
  const isLight = () => document.documentElement.dataset.theme === 'light';
  const focalFor = (height, fov) => (height * 8 / 9) / Math.tan(fov / 2 * RAD); // vertical view is fixed, like in the games

  /* ---------- 1. detailed room, on the graphics card ---------- */
  function detailed(canvas) {
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, depth: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    let U = null, focal = 1, rays = 1;
    function setup() {
      const program = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        gl.attachShader(program, sh);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); // one big triangle
      const p = gl.getAttribLocation(program, 'p');
      gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
      U = Object.fromEntries(['res', 'focal', 'view', 'target', 'lit', 'day', 'samples'].map((n) => [n, gl.getUniformLocation(program, n)]));
    }
    function draw(cam, dir, radiusDeg, lit, day = isLight()) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(U.res, canvas.width, canvas.height);
      gl.uniform1f(U.focal, focal);
      gl.uniform2f(U.view, (cam.yaw % 360) * RAD, cam.pitch * RAD);
      gl.uniform4f(U.target, ...(dir || [0, 0, 1]), dir ? radiusDeg * RAD : 0);
      gl.uniform1f(U.lit, lit ? 1 : 0);
      gl.uniform1f(U.day, day ? 1 : 0);
      gl.uniform1f(U.samples, rays);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    /*
     * Graphics cards can disagree about the same code, so draw one small test picture and
     * compare a few spots with what they should be: [x, y from the bottom, r, g, b].
     */
    const EXPECT = [[160, 90, 212, 87, 43], [160, 175, 253, 250, 245], [100, 30, 59, 61, 60], [230, 30, 57, 59, 58], [135, 100, 56, 56, 55], [30, 85, 42, 34, 25], [290, 120, 92, 92, 91], [60, 150, 73, 74, 74]];
    function looksRight() {
      canvas.width = 320; canvas.height = 180; focal = focalFor(180, 103);
      draw({ yaw: 0, pitch: 0 }, [0, 0, 1], 3, false, false);
      const px = new Uint8Array(4);
      return EXPECT.every(([x, y, ...want]) => {
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return want.every((v, i) => Math.abs(v - px[i]) < 25);
      });
    }
    setup();
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', setup);
    if (!looksRight()) return null;
    return { draw, setFocal: (f) => { focal = f; }, setRays: (n) => { rays = n; } };
  }

  /* ---------- 2. simple room: flat tiles on a normal 2D canvas ---------- */
  function simple(canvas) {
    const ctx = canvas.getContext('2d', { alpha: false });
    let focal = 1;
    const lamp = (p, n) => [-8, 0, 8].reduce((s, x) => {
      const dx = x - p[0], dy = 4.25 - p[1], d = Math.hypot(dx, dy) + 0.25;
      return s + Math.max(0, (n[0] * dx + n[1] * dy) / d * 0.85 + 0.15) / d;
    }, 0);
    const tiles = [];
    // Split one flat rectangle (corner o, edges u and v) into tiles and light each one once.
    function face(list, o, u, v, nu, nv, n, paint) {
      const at = (a, b) => o.map((c, i) => c + u[i] * a / nu + v[i] * b / nv);
      for (let a = 0; a < nu; a++) for (let b = 0; b < nv; b++) {
        const mid = at(a + 0.5, b + 0.5), base = paint(a, b);
        const l = n[1] < 0 ? 0.36 : lamp(mid, n);
        const shade = (gain, lift) => `rgb(${base.map((c) => { const k = (c * lift[0] + lift[1]) * l * gain; return Math.round(255 * Math.min(1, k / (1 + 0.25 * k)) ** (1 / 2.2)); }).join()})`;
        list.push({ pts: [at(a, b), at(a + 1, b), at(a + 1, b + 1), at(a, b + 1)], dark: shade(1.3, [1, 0]), light: shade(3.3, [1.5, 0.07]) });
      }
    }
    const wobble = (a, b) => 0.92 + 0.16 * ((Math.sin(a * 12.9 + b * 78.2) * 43758.5) % 1 + 1) % 1;
    const concrete = (a, b) => [0.36, 0.38, 0.385].map((c) => c * wobble(a, b)), band = () => [0.05, 0.17, 0.19];
    const H = 14, F = -1.7, C = 4.3;
    face(tiles, [-H, F, -H], [2 * H, 0, 0], [0, 0, 2 * H], 14, 14, [0, 1, 0], (a, b) => [0.105, 0.115, 0.12].map((c) => c * wobble(a, b)));
    face(tiles, [-H, C, -H], [2 * H, 0, 0], [0, 0, 2 * H], 14, 14, [0, -1, 0], () => [0.13, 0.14, 0.15]);
    for (const s of [-1, 1]) {
      face(tiles, [s * H, F + 1, -H], [0, 0, 2 * H], [0, C - F - 1, 0], 14, 3, [-s, 0, 0], concrete);
      face(tiles, [-H, F + 1, s * H], [2 * H, 0, 0], [0, C - F - 1, 0], 14, 3, [0, 0, -s], concrete);
      face(tiles, [s * H, F, -H], [0, 0, 2 * H], [0, 1, 0], 14, 1, [-s, 0, 0], band);
      face(tiles, [-H, F, s * H], [2 * H, 0, 0], [0, 1, 0], 14, 1, [0, 0, -s], band);
    }
    const lights = [-8, 0, 8].map((x) => ({ pts: [[x - 0.16, C, -12.5], [x + 0.16, C, -12.5], [x + 0.16, C, 12.5], [x - 0.16, C, 12.5]], dark: '#f4eee4', light: '#fffaf2' }));
    // Only the sides facing the eye (at 0,0,0) can ever be seen.
    const boxes = BOXES.map(([c, h, kind]) => {
      const list = [], paint = kind === 2 ? () => [0.36, 0.25, 0.14] : concrete;
      const sx = Math.sign(c[0]), sz = Math.sign(c[2]), lo = c.map((v, i) => v - h[i]), up = kind === 2 ? 1 : 3;
      face(list, [c[0] - sx * h[0], lo[1], lo[2]], [0, 0, 2 * h[2]], [0, 2 * h[1], 0], 1, up, [-sx, 0, 0], paint);
      face(list, [lo[0], lo[1], c[2] - sz * h[2]], [2 * h[0], 0, 0], [0, 2 * h[1], 0], 1, up, [0, 0, -sz], paint);
      if (kind === 2) face(list, [lo[0], c[1] + h[1], lo[2]], [2 * h[0], 0, 0], [0, 0, 2 * h[2]], 1, 1, [0, 1, 0], paint);
      return list;
    }).flat();

    function draw(cam, dir, radiusDeg, lit) {
      const W = canvas.width, Hh = canvas.height, NEAR = 0.05, theme = isLight() ? 'light' : 'dark';
      const cy = Math.cos(cam.yaw * RAD), sy = Math.sin(cam.yaw * RAD), cp = Math.cos(cam.pitch * RAD), sp = Math.sin(cam.pitch * RAD);
      const toCamera = ([x, y, z]) => { const z1 = x * sy + z * cy; return [x * cy - z * sy, y * cp - z1 * sp, y * sp + z1 * cp]; };
      const screen = (c) => [W / 2 + focal * c[0] / c[2], Hh / 2 - focal * c[1] / c[2]];
      const poly = (q, joint) => {
        const c = q.pts.map(toCamera), out = [];
        c.forEach((a, i) => { // cut off whatever is behind the eye
          const b = c[(i + 1) % c.length];
          if (a[2] >= NEAR) out.push(a);
          if ((a[2] >= NEAR) !== (b[2] >= NEAR)) { const f = (NEAR - a[2]) / (b[2] - a[2]); out.push(a.map((v, k) => v + (b[k] - v) * f)); }
        });
        if (out.length < 3) return;
        ctx.beginPath(); out.forEach((v) => ctx.lineTo(...screen(v))); ctx.closePath();
        ctx.fillStyle = q[theme]; ctx.fill();
        ctx.strokeStyle = joint || q[theme]; ctx.stroke();
      };
      ctx.lineWidth = 1; ctx.lineJoin = 'round';
      for (const q of tiles) poly(q, 'rgba(0,0,0,.35)');
      for (const q of lights) poly(q);
      for (const q of boxes) poly(q);
      if (!dir) return;
      const c = toCamera(dir);
      if (c[2] < NEAR) return;
      const [x, y] = screen(c), r = focal * Math.tan(radiusDeg * RAD) / c[2];
      const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r);
      g.addColorStop(0, lit ? '#8df0d2' : '#ff9a78'); g.addColorStop(1, lit ? '#1f9c78' : '#c93a16');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    }
    return { draw, setFocal: (f) => { focal = f; }, setRays() {} };
  }

  /* ---------- choose one ---------- */
  let canvas = document.getElementById('range'), room = null, wanted = 'detailed', failed = false;
  try { wanted = localStorage.getItem('flickwise-graphics') || 'detailed'; } catch { /* private mode */ }
  if (wanted === 'detailed') {
    try { room = detailed(canvas); } catch (e) { console.warn('Flickwise: detailed room failed.', e); }
    failed = !room;
  }
  const mode = room ? 'detailed' : 'simple';
  if (!room) { // a canvas can only be used one way, so swap in a new one
    const fresh = canvas.cloneNode(); canvas.replaceWith(fresh); canvas = fresh;
    room = simple(canvas);
  }
  /*
   * Quality levels, best first: [most pixels, rays per pixel]. Everyone starts at the sharpest.
   * If the computer cannot keep up, we step down, but only while nothing is being scored, so
   * the picture never changes in the middle of a round.
   */
  const LEVELS = [[8.3e6, 4], [4e6, 4], [4e6, 1], [2.1e6, 1], [1.2e6, 1]];
  let level = (window.devicePixelRatio || 1) >= 1.5 ? 1 : 0, frames = 0, spent = 0;
  function resize(fovDeg) {
    const w = window.innerWidth, h = window.innerHeight;
    const k = Math.min(window.devicePixelRatio || 1, Math.sqrt(LEVELS[level][0] / (w * h)));
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    room.setFocal(focalFor(canvas.height, fovDeg));
    room.setRays(LEVELS[level][1]);
  }
  // Call every frame while nothing is being scored. dt in ms. True if it had to step down.
  function adapt(dt, fovDeg) {
    if (dt < 500) { frames++; spent += dt; }
    if (frames < 5 || spent < 500) return false;           // judge about half a second at a time
    const slow = spent / frames > 19; // under about 52 frames per second
    frames = 0; spent = 0;
    if (!slow || level === LEVELS.length - 1) return false;
    level++; resize(fovDeg);
    return true;
  }
  // A still picture of the room for the setup page.
  function preview(w, h) {
    canvas.width = w; canvas.height = h;
    room.setFocal(focalFor(h, 103)); room.setRays(4);
    const a = 9 * RAD;
    room.draw({ yaw: 24, pitch: -2 }, [Math.sin(24 * RAD + a), 0.03, Math.cos(24 * RAD + a)], 2.2, false);
    return canvas.toDataURL('image/jpeg', 0.9);
  }
  window.SensRoom = { mode, failed, canvas, resize, adapt, preview, draw: room.draw, get level() { return level; } };
})();
