/**
 * Easter egg in the hero (wide screens only): a click on the logo triangle
 * sends an asteroid at it. It shatters the triangle and the text, the black
 * hole swallows the pieces and closes, then erupts and everything comes
 * back. Loaded only when the triangle is hovered or clicked
 * (HeroBlackHole.js), so nobody else downloads it.
 *
 * WebGL2, one canvas over the hero:
 *   - the rock: raymarched 3D shape (lumps, craters, gravel), tumbling, lit
 *     by a key light, its own plasma and the scene; charred front, cracks
 *     and an oil-film sheen in the site's colours
 *   - the plasma: a volumetric envelope with flame tongues streaming back
 *     (green and purple, --liquid-c1/c3), embers as short streaks
 *   - the impact on the triangle: flash, lens streak, shock ring, sparks
 *   - the debris: the hero painted into a texture, broken into Voronoi
 *     splinters (finer near the blast), drawn as thick lit slabs with
 *     glowing break edges, spiralling into the hole
 *   - HDR bloom and ACES tone mapping; the result is a premultiplied
 *     overlay (dark theme: light adds to the page; light theme: the glow
 *     covers it so the colours hold on the beige)
 * Its own clock, a timed probe frame and dynamic resolution keep it smooth
 * (or skip it) on slow GPUs.
 */

const HDR_VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const SHOCK_R = 1400; // CSS px: final radius of the shock ring
const SHOCK_V = 1.8; // 1/s
// Seconds until the shock ring reaches distance r (CSS px).
const shockArrival = (r) =>
  -Math.log(1 - Math.min(r, SHOCK_R * 0.95) / SHOCK_R) / SHOCK_V;

const SPARKS = 32; // sparks that break off on the way

const FIRE = `
uniform vec3 uC1;
uniform vec3 uC3;
// Plasma in the site's colours: k temperature 0..1 (dim .. white hot),
// h hue 0..1 (green --liquid-c1 .. purple --liquid-c3). HDR.
vec3 plasma(float k, float h) {
  vec3 tint = mix(uC1, uC3, clamp(h, 0.0, 1.0));
  vec3 c = mix(tint * 0.4, tint * 1.4, smoothstep(0.0, 0.5, k));
  c = mix(c, mix(tint, vec3(1.0), 0.4), smoothstep(0.6, 0.9, k));
  c = mix(c, vec3(1.0), smoothstep(0.92, 1.0, k));
  return c * (0.3 + 6.0 * k * k * k);
}
vec3 fireRamp(float k) { return plasma(k, 0.5); }
`;

const COMMON = `
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}
float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x),
                 mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x),
                 mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm3(vec3 p, int oct) {
  float v = 0.0, a = 0.5, n = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    v += a * noise3(p);
    n += a;
    p = p * 2.03 + vec3(1.7, 9.2, 4.1);
    a *= 0.5;
  }
  return v / n;
}
`;

const SCENE_FRAG = `#version 300 es
precision highp float;
#define SPARKS ${SPARKS}
in vec2 vUv;
out vec4 outColor;
uniform vec2 uRes;      // pixels
uniform float uF;       // focal length in pixels
uniform float uTime;
uniform vec3 uPos;      // asteroid centre, world (camera at origin, -z ahead)
uniform vec3 uVel;      // direction of flight (unit)
uniform mat3 uRot;      // world -> rock local
uniform float uHeat;    // 0..1
uniform float uDark;
uniform float uBody;    // 0..1 rock, plasma and embers
uniform float uImpact;  // seconds since the impact, < 0 before
uniform vec2 uHit;      // point of impact, pixels (y down)
uniform float uImpact2; // the second rock (double impact), < 0: none yet
uniform vec2 uHit2;
uniform vec3 uPos2;     // the second rock in flight (uBody2 > 0)
uniform vec3 uVel2;
uniform mat3 uRot2;
uniform float uHeat2;
uniform float uBody2;
uniform float uKeep2;
uniform float uPx;      // pixels per CSS px
// sparks shed along the path: xyz world, w = age / life (0..1, else off)
uniform float uKeep;    // share of the trail embers still there (1 .. few)
uniform vec4 uSpark[SPARKS];
uniform vec4 uSparkV[SPARKS]; // xyz velocity (world/s), w seed
${COMMON}
${FIRE}

// --- rock ------------------------------------------------------------
const int NCRATER = 14;
float craters(vec3 p) {
  vec3 n = normalize(p);
  float h = 0.0;
  for (int i = 0; i < NCRATER; i++) {
    vec3 r = hash33(vec3(float(i) * 7.13, 1.7, 3.3));
    vec3 dir = normalize(r * 2.0 - 1.0);
    float size = mix(0.18, 0.55, r.x * r.y);
    float x = acos(clamp(dot(n, dir), -1.0, 1.0)) / size;
    // bowl, raised rim, nothing outside
    float bowl = -(1.0 - x * x) * step(x, 1.0);
    float rim = exp(-pow((x - 1.0) / 0.28, 2.0));
    h += (bowl * 0.55 + rim * 0.22) * size * 0.35;
  }
  return h;
}
float rockShape(vec3 p) {
  float d = length(p * vec3(1.0, 0.8, 1.12)) - 1.0;
  d -= 0.32 * (fbm3(p * 1.1 + 3.0, 3) - 0.5);       // big lumps
  d -= craters(p);
  return d;
}
float rockSDF(vec3 p) {
  float d = rockShape(p);
  d -= 0.045 * (fbm3(p * 5.5, 4) - 0.5);             // gravel detail
  return d * 0.75;
}
vec3 rockNormal(vec3 p) {
  const vec2 k = vec2(1, -1);
  const float e = 0.004;
  return normalize(k.xyy * rockSDF(p + k.xyy * e) + k.yyx * rockSDF(p + k.yyx * e) +
                   k.yxy * rockSDF(p + k.yxy * e) + k.xxx * rockSDF(p + k.xxx * e));
}

vec2 sphere(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float h = b * b - dot(oc, oc) + r * r;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// ---- impact (CSS px): flash, shock ring and a burst of sparks ----
vec3 impactFx(float t, vec2 hit, vec2 px, float count, float seed) {
  vec2 d = (px - hit) / uPx;
  float r = length(d);
  float fl = smoothstep(0.0, 0.03, t) * exp(-t * 2.8);
  float core = exp(-r * r / pow(25.0 + 220.0 * t, 2.0)) * fl * 7.0;
  float glow = exp(-r / (60.0 + 260.0 * t)) * fl * 1.2;
  float streak = exp(-abs(d.y) / (2.0 + 5.0 * t)) * exp(-abs(d.x) / (180.0 + 500.0 * t)) * fl * 2.5;
  vec3 hot = vec3(1.0, 0.97, 0.94);
  vec3 tint = mix(uC1, uC3, 0.5 + 0.5 * sin(atan(d.y, d.x) * 2.0 + t * 2.0));
  vec3 e = hot * core + tint * glow * 1.3 + mix(hot, tint, 0.5) * streak;
  // the whole screen flashes for a moment
  e += mix(hot, tint, 0.3) * 0.45 * smoothstep(0.0, 0.02, t) * exp(-t * 9.0);
  // shock ring
  float R = ${SHOCK_R.toFixed(1)} * (1.0 - exp(-t * ${SHOCK_V.toFixed(2)}));
  float ring = exp(-pow((r - R) / (6.0 + 26.0 * t), 2.0)) * exp(-t * 1.6);
  e += mix(hot, tint, 0.75) * ring * 2.4;
  // burst of sparks
  if (t < 2.0) {
    for (int i = 0; i < 40; i++) {
      if (float(i) >= count) break;
      vec3 h = hash33(vec3(float(i), 9.1 + seed, 2.3));
      float a = h.x * 6.2832;
      vec2 dir = vec2(cos(a), sin(a));
      float head = (250.0 + 650.0 * h.y) * t * (1.0 - 0.3 * t);
      float len = 18.0 + 40.0 * h.z;
      float along = dot(d, dir);
      float across = abs(dot(d, vec2(-dir.y, dir.x)));
      float seg = smoothstep(head - len, head, along) * (1.0 - smoothstep(head, head + 2.0, along));
      float sp = seg * exp(-across * across / 1.6) * exp(-t * (1.6 + h.z));
      e += plasma(0.9 - 0.4 * h.z, h.y) * sp * 1.4;
    }
  }
  return e;
}

// ---- a rock with its plasma envelope, trail and embers ----
// P position, V direction of flight, R world -> rock, H heat, B body
// (0..1), K share of the trail embers still there; drawn over col/alpha.
void rockPass(vec3 ro, vec3 rd, vec3 P, vec3 V, mat3 R, float H, float B, float K, float seed, inout vec3 col, inout float alpha, inout float tRock) {
  // ---- rock ----
  vec2 bs = sphere(ro, rd, P, 1.6);
  float tR = 1e9;
  vec3 rockCol = vec3(0.0);
  if (B > 0.0 && bs.y > 0.0) {
    float t = max(bs.x, 0.0);
    bool hit = false;
    for (int i = 0; i < 90; i++) {
      vec3 p = R * (ro + rd * t - P);
      float d = rockSDF(p);
      if (d < 0.0008 * t) { hit = true; break; }
      t += d;
      if (t > bs.y) break;
    }
    if (hit) {
      tR = t;
      vec3 pl = R * (ro + rd * t - P);
      vec3 nl = rockNormal(pl);
      vec3 n = transpose(R) * nl;              // world normal
      vec3 v = -rd;
      // ambient occlusion from the SDF
      float ao = 0.0;
      for (int k = 1; k <= 5; k++) {
        float h = 0.04 * float(k);
        ao += (h - rockSDF(pl + nl * h)) / h * pow(0.6, float(k));
      }
      ao = clamp(1.0 - ao * 0.9, 0.0, 1.0);
      // material: dark basalt, lighter dusty highs, charred front
      float var = fbm3(pl * 3.0, 4);
      float cav = clamp(-rockShape(pl) * 6.0 + 0.5, 0.0, 1.0);
      vec3 albedo = mix(vec3(0.045, 0.04, 0.038), vec3(0.16, 0.145, 0.13), smoothstep(0.35, 0.7, var));
      albedo *= mix(1.0, 0.6, cav);
      float lead = dot(n, V);                  // faces the flight direction
      float hot = smoothstep(-0.15, 0.85, lead) * H;
      albedo *= mix(1.0, 0.45, hot);              // scorched
      // key light (sun, top left front), plasma light from ahead, ambient
      vec3 L = normalize(vec3(-0.55, 0.65, 0.5));
      float dif = max(dot(n, L), 0.0);
      vec3 hh = normalize(L + v);
      float spec = pow(max(dot(n, hh), 0.0), 24.0) * 0.12;
      vec3 sky = uDark > 0.5 ? vec3(0.08, 0.16, 0.13) : vec3(0.22, 0.21, 0.2);
      vec3 ground = uDark > 0.5 ? vec3(0.09, 0.05, 0.1) : vec3(0.14, 0.12, 0.12);
      vec3 amb = mix(ground, sky, n.y * 0.5 + 0.5) * ao;
      vec3 plasmaL = mix(uC1, uC3, 0.45) * pow(max(lead * 0.5 + 0.5, 0.0), 5.0) * 1.1 * H;
      rockCol = albedo * (vec3(1.0, 0.96, 0.9) * dif * 2.6 * mix(0.35, 1.0, ao) + amb + plasmaL * ao) + spec * dif;
      // incandescence: molten leading face and glowing cracks
      float crackN = fbm3(pl * 2.6 + 11.0, 5);
      float crack = 1.0 - smoothstep(0.0, 0.018, abs(crackN - 0.5));
      crack *= cav * 0.7 + 0.3;
      float flicker = 0.85 + 0.15 * sin(uTime * 13.0 + crackN * 40.0);
      float edgeHot = smoothstep(0.55, 0.95, lead) * H;
      float seam = crack * (0.25 + 0.75 * hot);
      float hue = 0.5 + 0.5 * sin(crackN * 30.0 + uTime * 1.5);
      rockCol += plasma(0.55 + 0.35 * seam, hue) * seam * 0.9 * flicker;
      rockCol += plasma(0.55 + 0.3 * edgeHot, 0.4) * edgeHot * edgeHot * 0.5;
      // oil-film sheen like the hero's metal
      float film = 0.5 + 0.5 * cos(6.2832 * (dot(n, v) * 1.6 + var * 2.0 + 0.2 * uTime));
      rockCol += mix(uC1, uC3, film) * pow(max(dot(n, hh), 0.0), 8.0) * 0.35 * dif;
      // fresnel: plasma wrapping around the limb
      float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
      rockCol += mix(uC1, uC3, 0.5 + 0.5 * n.y) * fres * 1.1 * H * smoothstep(-0.2, 0.8, lead);
    }
  }

  // ---- plasma envelope and trail (volumetric, front to back) ----
  const float LEN = 12.0;
  vec3 back = -V;
  vec3 mid = P + back * (LEN * 0.5 - 1.0);
  vec2 vb = sphere(ro, rd, mid, LEN * 0.5 + 3.0);
  vec3 fire = vec3(0.0);
  float trans = 1.0;
  if (B > 0.0 && vb.y > 0.0) {
    // frame along the flight
    vec3 ax = normalize(cross(back, abs(back.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0)));
    vec3 ay = cross(back, ax);
    float t0 = max(vb.x, 0.5);
    float t1 = min(vb.y, tR);
    const int STEPS = 72;
    float dt = (t1 - t0) / float(STEPS);
    float jitter = hash13(vec3(gl_FragCoord.xy, uTime * 60.0));
    float t = t0 + dt * jitter;
    for (int i = 0; i < STEPS; i++) {
      if (t > t1 || trans < 0.02) break;
      vec3 q = ro + rd * t - P;
      float z = dot(q, back);                       // distance behind the centre
      vec3 radial = q - back * z;
      float r = length(radial);
      // envelope: hugs the front, widens behind
      float R = 1.05 + 0.13 * max(z, 0.0);
      float shell = exp(-2.6 * (r * r) / (R * R));
      float front = smoothstep(-1.45, -0.6, z);
      float tail = 1.0 - smoothstep(LEN * 0.3, LEN, z);
      // thin near the rock itself, so its surface stays visible
      float clear = mix(0.12, 1.0, smoothstep(1.05, 1.7, length(q)));
      float dens = shell * front * tail * clear * smoothstep(1.0, 3.0, t);
      if (dens > 0.001) {
        vec2 rc = vec2(dot(radial, ax), dot(radial, ay));
        // flame tongues: noise stretched along the flow, ridged
        vec3 fp = vec3(z * 0.45 - uTime * 8.0, rc * 3.0);
        float n1 = fbm3(fp, 5);
        float ridge = 1.0 - abs(fbm3(fp * vec3(0.6, 1.6, 1.6) + 5.0 - vec3(uTime * 3.0, 0, 0), 4) * 2.0 - 1.0);
        float turb = smoothstep(0.25, 0.95, n1 * 0.5 + ridge * 0.65);
        // fine filaments streaming back
        float fil = fbm3(vec3(z * 0.12 - uTime * 9.0, rc * 8.0), 3);
        dens *= turb * 0.9 * mix(0.75, 1.2, smoothstep(0.2, 0.8, fil));
        // temperature: a hot shock cap in front, cooling fast behind
        float cool = exp(-max(z, 0.0) * 0.3);
        float cap = exp(-pow((r - 1.15) / 0.25, 2.0)) * (1.0 - smoothstep(-0.2, 0.9, z));
        float temp = clamp((0.12 + 0.45 * cool + 0.6 * cap) * H + (n1 - 0.5) * 0.2, 0.0, 1.0);
        // aurora bands: green and purple drifting along the trail
        float hue = 0.5 + 0.5 * sin(z * 0.55 - uTime * 3.0 + n1 * 5.0);
        vec3 em = plasma(temp, hue) * 0.8;
        float smoke = smoothstep(3.0, 8.5, z) * dens * 0.3;
        float absorb = dens * 0.06 + smoke * 0.45;
        float a = 1.0 - exp(-absorb * dt);
        vec3 smokeCol = (uDark > 0.5 ? vec3(0.05, 0.045, 0.05) : vec3(0.32, 0.29, 0.27));
        fire += trans * (em * dens * dt * (1.0 - smoothstep(5.0, 9.0, z) * 0.8) + smokeCol * a * smoothstep(3.0, 8.5, z));
        trans *= 1.0 - a;
      }
      t += dt;
    }
  }

  // embers flaking off the hot face and drifting back
  vec3 embers = vec3(0.0);
  if (B > 0.0) {
    vec3 ax = normalize(cross(back, abs(back.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0)));
    vec3 ay = cross(back, ax);
    for (int i = 0; i < 28; i++) {
      vec3 h = hash33(vec3(float(i), 3.1 + seed, 7.7));
      float life = fract(h.x + uTime * (0.55 + h.y * 0.9));
      float zz = 0.6 + life * (3.0 + h.z * 6.0);
      float ang = h.y * 6.2832 + uTime * (h.z - 0.5) * 2.0;
      float rr = 0.7 + life * (0.6 + 2.2 * h.x) * (0.4 + h.z);
      vec3 E = P + back * zz + (ax * cos(ang) + ay * sin(ang)) * rr;
      // a short streak (motion blur) from E backwards: distance from the
      // view ray to the segment E .. E + back * 0.4
      vec3 seg = back * 0.4;
      float bb = dot(rd, seg);
      float cc = dot(seg, seg);
      float dd = dot(rd, -E);
      float ee = dot(seg, -E);
      float den = max(cc - bb * bb, 1e-5);
      float sc = clamp((ee - bb * dd) / den, 0.0, 1.0);
      vec3 Q = E + seg * sc;
      float tp = dot(Q, rd);
      if (tp < 0.5 || tp > tR) continue;
      float dist = length(Q - rd * tp);
      float size = 0.018 * (1.0 - life * 0.6);
      float g = exp(-dist * dist / (size * size)) * (1.0 - 0.6 * sc);
      // dimmer close to the camera (they would look like blobs)
      g *= smoothstep(4.0, 10.0, tp);
      // fewer and fewer the closer the rock gets to the triangle
      g *= 1.0 - smoothstep(K - 0.12, K, fract(h.x * 7.31 + h.z * 3.17));
      embers += plasma(0.85 - life * 0.5, h.z) * g * (1.0 - life) * 1.2 * H;
    }
  }
  fire += embers;

  vec3 c;
  float al;
  if (tR < 1e8) {
    c = fire + trans * rockCol;
    al = 1.0;
  } else {
    c = fire;
    al = 1.0 - trans;
  }
  // over what is already there (the other rock)
  col = c * B + col * (1.0 - al * B);
  alpha = al * B + alpha * (1.0 - al * B);
  tRock = min(tRock, tR);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 rd = normalize(vec3((px.x - uRes.x * 0.5) / uF, -(px.y - uRes.y * 0.5) / uF, -1.0));
  vec3 ro = vec3(0.0);

  vec3 col = vec3(0.0);   // premultiplied HDR
  float alpha = 0.0;
  float tRock = 1e9;

  // ---- the rock(s) ----
  if (uBody2 > 0.0) rockPass(ro, rd, uPos2, uVel2, uRot2, uHeat2, uBody2, uKeep2, 4.3, col, alpha, tRock);
  rockPass(ro, rd, uPos, uVel, uRot, uHeat, uBody, uKeep, 0.0, col, alpha, tRock);

  // ---- sparks that broke off and stay behind on the path, burning out ----
  for (int i = 0; i < SPARKS; i++) {
    float k = uSpark[i].w;
    if (k <= 0.0 || k >= 1.0) continue;
    vec3 P = uSpark[i].xyz;
    vec3 V = uSparkV[i].xyz;
    float sd = uSparkV[i].w;
    // motion blur: a streak back along its own velocity
    vec3 seg = -V * 0.035;
    float bb = dot(rd, seg);
    float cc = dot(seg, seg);
    float dd = dot(rd, -P);
    float ee = dot(seg, -P);
    float den = max(cc - bb * bb, 1e-6);
    float sc = clamp((ee - bb * dd) / den, 0.0, 1.0);
    vec3 Q = P + seg * sc;
    float tp = dot(Q, rd);
    if (tp < 0.5 || tp > tRock) continue;
    float dpx = length(Q - rd * tp) / tp * uF / uPx;   // CSS px
    float size = mix(1.5, 0.7, k);
    float g = exp(-dpx * dpx / (size * size)) * (1.0 - 0.7 * sc);
    // white hot when it breaks off, cooling into the site colours, out
    float flick = 0.75 + 0.25 * sin(uTime * (30.0 + 25.0 * sd) + sd * 40.0);
    float fade = (1.0 - smoothstep(0.35, 1.0, k)) * smoothstep(0.0, 0.02, k);
    vec3 c = mix(vec3(1.0, 0.97, 0.92) * 2.2, plasma(0.75 - k * 0.45, sd), smoothstep(0.0, 0.45, k));
    col += c * g * fade * flick * 1.4;
  }

  // ---- impact on the triangle (both rocks of a double impact at once) ----
  if (uImpact >= 0.0) col += impactFx(uImpact, uHit, px, 40.0, 0.0);
  if (uImpact2 >= 0.0) col += 0.7 * impactFx(uImpact2, uHit2, px, 26.0, 5.7);
  outColor = vec4(col, alpha);
}`;

const BRIGHT_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform sampler2D uDebris; // full resolution, over the scene
uniform vec2 uTexel;
vec3 at(vec2 uv) {
  vec4 d = texture(uDebris, uv);
  return d.rgb + texture(uTex, uv).rgb * (1.0 - d.a);
}
void main() {
  vec3 c = vec3(0.0);
  c += at(vUv + uTexel * vec2(-1, -1));
  c += at(vUv + uTexel * vec2(1, -1));
  c += at(vUv + uTexel * vec2(-1, 1));
  c += at(vUv + uTexel * vec2(1, 1));
  c *= 0.25;
  float l = max(max(c.r, c.g), c.b);
  float k = max(l - 1.1, 0.0);
  o = vec4(c * (k / max(l, 1e-4)), 1.0);
}`;

const DOWN_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform vec2 uTexel;
void main() {
  vec3 c = texture(uTex, vUv).rgb * 4.0;
  c += texture(uTex, vUv + uTexel * vec2(-1, -1)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(1, -1)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(-1, 1)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(1, 1)).rgb;
  o = vec4(c / 8.0, 1.0);
}`;

const UP_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform vec2 uTexel;
void main() {
  vec3 c = vec3(0.0);
  c += texture(uTex, vUv + uTexel * vec2(-2, 0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(2, 0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(0, -2)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(0, 2)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(-1, 1)).rgb * 2.0;
  c += texture(uTex, vUv + uTexel * vec2(1, 1)).rgb * 2.0;
  c += texture(uTex, vUv + uTexel * vec2(-1, -1)).rgb * 2.0;
  c += texture(uTex, vUv + uTexel * vec2(1, -1)).rgb * 2.0;
  o = vec4(c / 12.0, 1.0);
}`;

const FINAL_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uDebris; // full resolution: the debris stays sharp
uniform float uBloomK;
uniform float uDark;
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
void main() {
  vec4 sc = texture(uScene, vUv);
  vec4 d = texture(uDebris, vUv);
  vec4 s = vec4(d.rgb + sc.rgb * (1.0 - d.a), d.a + sc.a * (1.0 - d.a));
  vec3 b = texture(uBloom, vUv).rgb * uBloomK;
  vec3 c = aces(s.rgb * 0.95 + b);
  float glow = max(max(c.r, c.g), c.b);
  // Dark theme: light adds to the page. Light theme: the glow covers it,
  // so the fire keeps its colour on the beige.
  float a = uDark > 0.5 ? s.a : max(s.a, glow * 0.6);
  o = vec4(c, clamp(max(a, 0.0), 0.0, 1.0));
}`;

// Debris: pieces of the hero (text, button, triangle) cut from a picture of
// it, drawn as thick slabs (stacked layers) with lit faces and glowing
// break edges.
const DEBRIS_VERT = `#version 300 es
in vec2 aPos;    // CSS px, projected
in vec2 aUv;
in vec3 aBary;
in vec4 aShade;  // light, specular, heat, alpha
in float aLayer; // 0 front face .. 1 back
uniform vec2 uView;
out vec2 vUv;
out vec3 vBary;
out vec4 vShade;
out float vLayer;
void main() {
  vUv = aUv;
  vBary = aBary;
  vShade = aShade;
  vLayer = aLayer;
  gl_Position = vec4(aPos.x / uView.x * 2.0 - 1.0, 1.0 - aPos.y / uView.y * 2.0, 0.0, 1.0);
}`;

const DEBRIS_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vBary;
in vec4 vShade;
in float vLayer;
uniform sampler2D uTex;
out vec4 o;
${FIRE}
void main() {
  vec4 tex = texture(uTex, vUv);           // premultiplied
  if (tex.a < 0.02) discard;
  vec3 base = tex.rgb / tex.a;
  float light = vShade.x;
  float spec = vShade.y;
  float heat = vShade.z;
  float a = vShade.w * tex.a;
  vec3 c;
  if (vLayer > 0.01) {
    // the slab's body: darker, glowing while hot
    c = base * 0.22 * light + fireRamp(0.5 + 0.2 * heat) * heat * heat * 0.35;
  } else {
    float edge = 1.0 - smoothstep(0.0, 0.07, min(min(vBary.x, vBary.y), vBary.z));
    c = base * light + vec3(spec);
    c += fireRamp(0.7) * edge * heat * 1.4;
  }
  o = vec4(c * a, a);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return s;
}
function program(gl, frag, vert = HDR_VERT) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vert));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(p, 0, "aPos");
  gl.linkProgram(p);
  // Link status is checked in ready(): with KHR_parallel_shader_compile the
  // driver compiles in the background meanwhile.
  const u = new Proxy(
    {},
    { get: (c, n) => (n in c ? c[n] : (c[n] = gl.getUniformLocation(p, n))) },
  );
  return { p, u };
}

function createRenderer(canvas) {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
  });
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return null;
  gl.getExtension("OES_texture_float_linear");
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const P = {
    scene: program(gl, SCENE_FRAG),
    bright: program(gl, BRIGHT_FRAG),
    down: program(gl, DOWN_FRAG),
    up: program(gl, UP_FRAG),
    final: program(gl, FINAL_FRAG),
    debris: program(gl, DEBRIS_FRAG, DEBRIS_VERT),
  };
  // Debris geometry: rebuilt every frame (a few thousand vertices).
  const dVao = gl.createVertexArray();
  gl.bindVertexArray(dVao);
  const dBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, dBuf);
  const attr = (name, size, offset) => {
    const loc = gl.getAttribLocation(P.debris.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(
      loc,
      size,
      gl.FLOAT,
      false,
      DEBRIS_FLOATS * 4,
      offset * 4,
    );
  };
  attr("aPos", 2, 0);
  attr("aUv", 2, 2);
  attr("aBary", 3, 4);
  attr("aShade", 4, 7);
  attr("aLayer", 1, 11);
  gl.bindVertexArray(vao);
  let dTex = null;
  const target = (w, h) => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA16F,
      w,
      h,
      0,
      gl.RGBA,
      gl.HALF_FLOAT,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      tex,
      0,
    );
    return { tex, fb, w, h };
  };
  // W x H: the scene (rock, trail, flash), which may run at a lower
  // resolution; OW x OH: the canvas and the debris, always at full one.
  let W = 0,
    H = 0,
    OW = 0,
    OH = 0,
    scene,
    debris,
    mips = [];
  const pass = (prog, dst, src, texel) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
    gl.viewport(0, 0, dst ? dst.w : W, dst ? dst.h : H);
    gl.useProgram(prog.p);
    if (src) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(prog.u.uTex, 0);
      gl.uniform2f(prog.u.uTexel, texel[0], texel[1]);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  return {
    resize(w, h, ow = w, oh = h) {
      for (const old of [scene, ...mips]) {
        if (!old) continue;
        gl.deleteFramebuffer(old.fb);
        gl.deleteTexture(old.tex);
      }
      W = w;
      H = h;
      if (ow !== OW || oh !== OH || !debris) {
        if (debris) {
          gl.deleteFramebuffer(debris.fb);
          gl.deleteTexture(debris.tex);
        }
        OW = canvas.width = ow;
        OH = canvas.height = oh;
        debris = target(ow, oh);
      }
      scene = target(w, h);
      mips = [];
      let mw = w >> 1,
        mh = h >> 1;
      for (let i = 0; i < 6; i++) {
        mips.push(target(Math.max(1, mw), Math.max(1, mh)));
        mw >>= 1;
        mh >>= 1;
      }
    },
    // s: { f, time, pos[3], vel[3], rot[9], heat, dark, body, impact,
    //      hit[2], impact2, hit2[2], rock2 { pos, vel, rot, heat, body,
    //      keep } (second rock, optional), px, c1, c3 }
    draw(s) {
      const sp = P.scene;
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
      gl.viewport(0, 0, W, H);
      gl.useProgram(sp.p);
      gl.uniform2f(sp.u.uRes, W, H);
      gl.uniform1f(sp.u.uF, s.f);
      gl.uniform1f(sp.u.uTime, s.time);
      gl.uniform3fv(sp.u.uPos, s.pos);
      gl.uniform3fv(sp.u.uVel, s.vel);
      gl.uniformMatrix3fv(sp.u.uRot, false, s.rot);
      gl.uniform1f(sp.u.uHeat, s.heat);
      gl.uniform1f(sp.u.uDark, s.dark ? 1 : 0);
      gl.uniform1f(sp.u.uBody, s.body);
      gl.uniform1f(sp.u.uImpact, s.impact);
      gl.uniform2f(sp.u.uHit, s.hit[0], s.hit[1]);
      gl.uniform1f(sp.u.uImpact2, s.impact2 ?? -1);
      gl.uniform2f(sp.u.uHit2, ...(s.hit2 || [0, 0]));
      const r2 = s.rock2;
      gl.uniform1f(sp.u.uBody2, r2 ? r2.body : 0);
      if (r2) {
        gl.uniform3fv(sp.u.uPos2, r2.pos);
        gl.uniform3fv(sp.u.uVel2, r2.vel);
        gl.uniformMatrix3fv(sp.u.uRot2, false, r2.rot);
        gl.uniform1f(sp.u.uHeat2, r2.heat);
        gl.uniform1f(sp.u.uKeep2, r2.keep);
      }
      gl.uniform1f(sp.u.uPx, s.px);
      gl.uniform3fv(sp.u.uC1, s.c1);
      gl.uniform3fv(sp.u.uC3, s.c3);
      gl.uniform1f(sp.u.uKeep, s.keep);
      gl.uniform4fv(sp.u.uSpark, s.sparks.pos);
      gl.uniform4fv(sp.u.uSparkV, s.sparks.vel);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      // debris: in its own target at full resolution
      gl.bindFramebuffer(gl.FRAMEBUFFER, debris.fb);
      gl.viewport(0, 0, OW, OH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (s.debris && s.debris.count && dTex) {
        const dp = P.debris;
        gl.useProgram(dp.p);
        gl.bindVertexArray(dVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, dBuf);
        gl.bufferData(
          gl.ARRAY_BUFFER,
          s.debris.data.subarray(0, s.debris.count * DEBRIS_FLOATS),
          gl.DYNAMIC_DRAW,
        );
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, dTex);
        gl.uniform1i(dp.u.uTex, 0);
        gl.uniform2f(dp.u.uView, W / s.px, H / s.px);
        gl.uniform3fv(dp.u.uC1, s.c1);
        gl.uniform3fv(dp.u.uC3, s.c3);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, s.debris.count);
        gl.disable(gl.BLEND);
        gl.bindVertexArray(vao);
      }
      // bloom: bright pass (scene and debris), down chain, up chain
      // (additive)
      gl.useProgram(P.bright.p);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, debris.tex);
      gl.uniform1i(P.bright.u.uDebris, 1);
      pass(P.bright, mips[0], scene, [1 / W, 1 / H]);
      for (let i = 1; i < mips.length; i++)
        pass(P.down, mips[i], mips[i - 1], [
          1 / mips[i - 1].w,
          1 / mips[i - 1].h,
        ]);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = mips.length - 1; i > 0; i--)
        pass(P.up, mips[i - 1], mips[i], [1 / mips[i].w, 1 / mips[i].h]);
      gl.disable(gl.BLEND);
      const fp = P.final;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, OW, OH);
      gl.useProgram(fp.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scene.tex);
      gl.uniform1i(fp.u.uScene, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mips[0].tex);
      gl.uniform1i(fp.u.uBloom, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, debris.tex);
      gl.uniform1i(fp.u.uDebris, 2);
      gl.uniform1f(fp.u.uBloomK, 0.55);
      gl.uniform1f(fp.u.uDark, s.dark ? 1 : 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    // True once all shaders are compiled (never blocks with
    // KHR_parallel_shader_compile); throws if one failed.
    ready() {
      const progs = Object.values(P).map((x) => x.p);
      if (
        parallel &&
        !progs.every((p) =>
          gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR),
        )
      )
        return false;
      for (const p of progs) {
        if (!gl.getProgramParameter(p, gl.LINK_STATUS))
          throw new Error(gl.getProgramInfoLog(p) || "link");
      }
      return true;
    },
    // The picture of the hero the debris is cut from (a 2D canvas).
    setDebrisTexture(source) {
      dTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, dTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        source,
      );
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    },
    // Waits until the GPU has finished (reads one pixel): for timing.
    sync() {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

// ---- flight path (screen bezier + exponential depth) -------------------
function flight(t, W, H, hit, f, duration, path) {
  const u = Math.min(1, Math.max(0, t / duration));
  const e = 0.3 * u + 0.7 * u * u;
  const { S, C, d0 } = path;
  const at = (k) => {
    const v = 1 - k;
    const sx = v * v * S.x + 2 * v * k * C.x + k * k * hit.x;
    const sy = v * v * S.y + 2 * v * k * C.y + k * k * hit.y;
    const d = d0 * Math.pow(IMPACT_DEPTH / d0, k);
    return [((sx - W / 2) / f) * d, (-(sy - H / 2) / f) * d, -d];
  };
  const p = at(e);
  // direction of flight (backward difference at the very end)
  const a = at(Math.min(e, 0.997));
  const q = at(Math.min(e, 0.997) + 0.003);
  let v = [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
  const l = Math.hypot(...v) || 1;
  v = v.map((x) => x / l);
  return { pos: p, vel: v, heat: 0.65 + 0.35 * e, u, e };
}

// A random way in: from beyond one of the edges (not too close to the
// point of impact), on a curve, with its own tumble.
function randomPath(W, H, hit) {
  let S;
  for (let i = 0; i < 20; i++) {
    const side = Math.floor(Math.random() * 4);
    S =
      side === 0
        ? { x: rnd(-0.1, 0.95) * W, y: -0.25 * H }
        : side === 1
          ? { x: -0.15 * W, y: rnd(-0.1, 1.1) * H }
          : side === 2
            ? { x: rnd(-0.1, 0.7) * W, y: 1.25 * H }
            : { x: 1.15 * W, y: rnd(-0.25, 0.1) * H };
    if (Math.hypot(S.x - hit.x, S.y - hit.y) > 0.6 * W) break;
  }
  const mx = (S.x + hit.x) / 2;
  const my = (S.y + hit.y) / 2;
  const dx = hit.x - S.x;
  const dy = hit.y - S.y;
  const bend = rnd(0.2, 0.45) * (Math.random() < 0.5 ? -1 : 1);
  const C = {
    x: Math.min(W * 1.05, Math.max(-W * 0.05, mx - dy * bend)),
    y: Math.min(H * 1.05, Math.max(-H * 0.05, my + dx * bend)),
  };
  const axis = [rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)];
  const l = Math.hypot(...axis) || 1;
  return {
    S,
    C,
    d0: rnd(6, 9),
    axis: axis.map((x) => x / l),
    spin: rnd(0.9, 1.8) * (Math.random() < 0.5 ? -1 : 1),
  };
}

// ---- sparks shed on the way --------------------------------------------
// Each slot breaks off once, at its own moment of the flight, from the
// rock's surface; it keeps a little of the rock's speed (so it falls
// behind, on the path), slows down, sinks and burns out.
function shedSparks(n) {
  return Array.from({ length: n }, (_, i) => {
    const dir = [rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)];
    const l = Math.hypot(...dir) || 1;
    return {
      at: FLIGHT * (0.1 + (0.86 * (i + rnd(0, 1))) / n),
      life: rnd(2.6, 4.0),
      dir: dir.map((x) => x / l),
      keep: rnd(0.12, 0.3),
      kick: rnd(0.6, 1.8),
      seed: Math.random(),
    };
  });
}
// Share of the white embers still around at time t of the flight.
const emberKeep = (t) => {
  const u = Math.min(1, Math.max(0, t / FLIGHT));
  return 1 - 0.95 * smooth(0.3, 1, u);
};
function sparkFrame(sparks, t, at, fc, out) {
  const DRAG = 2.2;
  sparks.forEach((s, i) => {
    const age = t - s.at;
    const k = age / s.life;
    const o = i * 4;
    // fewer break off the closer the rock gets to the triangle
    if (age <= 0 || k >= 1 || s.seed > emberKeep(s.at)) {
      out.pos[o + 3] = -1;
      return;
    }
    const a = at(s.at);
    const b = at(s.at + 0.01);
    const d = -a[2];
    // the rock's velocity then, world/s
    const rv = [0, 1, 2].map((j) => (b[j] - a[j]) / 0.01);
    const v0 = rv.map((x, j) => x * s.keep + s.dir[j] * s.kick);
    const decay = Math.exp(-DRAG * age);
    const travel = (1 - decay) / DRAG;
    const g = (25 * d) / fc; // ~25 CSS px/s² on screen
    for (let j = 0; j < 3; j++) {
      out.pos[o + j] =
        a[j] +
        s.dir[j] * 0.95 +
        v0[j] * travel -
        (j === 1 ? 0.5 * g * age * age : 0);
      out.vel[o + j] = v0[j] * decay - (j === 1 ? g * age : 0);
    }
    out.pos[o + 3] = k;
    out.vel[o + 3] = s.seed;
  });
  return out;
}

// ---- timeline ---------------------------------------------------------
const FLIGHT = 2.2; // seconds from the click to the impact
const BREAK_TRI = 0.02; // after the impact: the triangle shatters
const IMPACT_DEPTH = 38; // world units: the rock is ~30 px across when it hits
const ERUPT = 4.6; // after the impact: the hole erupts, all comes back
const REFORM = 1.8; // text and triangle are back
// Double impact: a second rock leaves this much later from another side,
// catches up and hits the triangle at the same moment as the first.
const LATE2 = 0.55;
const DEBRIS_FLOATS = 12; // per vertex: pos 2, uv 2, bary 3, shade 4, layer 1
const LAYERS = 8; // slab thickness as stacked layers
const FOCAL = 1400; // CSS px: perspective for the debris

const smooth = (a, b, x) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
const rnd = (a, b) => a + Math.random() * (b - a);

// ---- picture of the hero ------------------------------------------------
// Paints the text block and the triangle into a 2D canvas the size of the
// container, where the browser laid them out. SAMUEL, IT, the button and
// the triangle get their static chrome (the SVG fallback's colours); the
// debris shader adds light and gloss.
function paintHero(wrapper, logo, origin, dpr, W, H, dark) {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const at = (r) => ({
    x: r.left - origin.left,
    y: r.top - origin.top,
    w: r.width,
    h: r.height,
  });
  const page = getComputedStyle(document.body)
    .getPropertyValue("--clr-background-major")
    .trim();

  // Underline bar (or its progress segments, Hero.js).
  wrapper.querySelectorAll(".underline, .underline > span").forEach((el) => {
    const b = at(el.getBoundingClientRect());
    const st = getComputedStyle(el);
    ctx.globalAlpha = parseFloat(st.opacity) || 0;
    ctx.fillStyle = st.backgroundColor;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.globalAlpha = 1;
  });
  // Button: a chrome pill.
  wrapper.querySelectorAll(".liquid-btn").forEach((el) => {
    const b = at(el.getBoundingClientRect());
    const g = ctx.createLinearGradient(0, b.y, 0, b.y + b.h);
    const stops = dark
      ? ["rgb(205,231,229)", "rgb(194,198,209)", "rgb(156,153,160)"]
      : ["rgb(124,144,141)", "rgb(101,112,122)", "rgb(119,68,127)"];
    g.addColorStop(0, stops[0]);
    g.addColorStop(0.6, stops[1]);
    g.addColorStop(1, stops[2]);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, b.h, b.h / 2);
    ctx.fill();
  });
  // Metal words: their exact outline in chrome.
  wrapper.querySelectorAll(".liquid-word-svg").forEach((svg) => {
    const path = svg.querySelector(".liquid-word-body");
    const vb = svg.viewBox.baseVal;
    if (!path || !vb || !vb.width) return;
    const b = at(svg.getBoundingClientRect());
    const stops = [...svg.querySelectorAll("stop")].map(
      (st) => getComputedStyle(st).stopColor,
    );
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.scale(b.w / vb.width, b.h / vb.height);
    ctx.translate(-vb.x, -vb.y);
    const g = ctx.createLinearGradient(0, -820, 0, 0);
    [0, 0.42, 0.52, 1].forEach((o, k) => g.addColorStop(o, stops[k] || "#999"));
    const d = new Path2D(path.getAttribute("d"));
    ctx.fillStyle = g;
    ctx.fill(d);
    const sw = parseFloat(getComputedStyle(path).strokeWidth) || 0;
    if (sw) {
      ctx.strokeStyle = g;
      ctx.lineWidth = sw;
      ctx.lineJoin = "round";
      ctx.stroke(d);
    }
    ctx.restore();
  });
  // Plain text, letter by letter (the button label in the page colour: it
  // is cut out of the metal).
  const range = document.createRange();
  const baselines = new Map();
  const baseline = (el) => {
    if (!baselines.has(el)) {
      const probe = document.createElement("span");
      probe.style.cssText =
        "display:inline-block;width:0;height:0;vertical-align:baseline";
      el.appendChild(probe);
      baselines.set(el, probe.getBoundingClientRect().bottom - origin.top);
      probe.remove();
    }
    return baselines.get(el);
  };
  const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || el.closest(".liquid-word")) continue;
    const st = getComputedStyle(el);
    const colour = el.closest(".liquid-btn") ? page : st.color;
    if (!colour || colour === "rgba(0, 0, 0, 0)") continue;
    ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
    ctx.fillStyle = colour;
    ctx.textBaseline = "alphabetic";
    const upper = st.textTransform === "uppercase";
    const y = baseline(el);
    for (let i = 0; i < node.length; i++) {
      const ch = node.data[i];
      if (!ch.trim()) continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      ctx.fillText(upper ? ch.toUpperCase() : ch, r.left - origin.left, y);
    }
  }
  // The logo (triangle or a story symbol), as transparent as on the page.
  const shape = logo.querySelector(".liquid-logo-svg");
  if (shape) {
    const b = at(shape.getBoundingClientRect());
    const stop = (cls) =>
      getComputedStyle(shape.querySelector(cls)).stopColor || "#aaa";
    ctx.save();
    ctx.globalAlpha =
      parseFloat(getComputedStyle(logo).opacity) *
      parseFloat(getComputedStyle(logo.parentElement).opacity);
    // its outline in CSS px (250 x 250, LiquidLogo.js)
    const d = shape.querySelector("path")?.getAttribute("d");
    ctx.translate(b.x, b.y);
    ctx.scale(b.w / 250, b.h / 250);
    const g = ctx.createLinearGradient(0, 0, 250, 0);
    g.addColorStop(0, stop(".liquid-logo-stop-1"));
    g.addColorStop(1, stop(".liquid-logo-stop-0"));
    ctx.fillStyle = g;
    if (d) ctx.fill(new Path2D(d));
    ctx.restore();
  }
  return canvas;
}

// ---- shards ---------------------------------------------------------------
// Keeps the part of a convex polygon with n . p <= c.
function clip(poly, nx, ny, c) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = nx * a[0] + ny * a[1] - c;
    const db = nx * b[0] + ny * b[1] - c;
    if (da <= 0) out.push(a);
    if (da < 0 !== db < 0 && da !== db) {
      const k = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
    }
  }
  return out;
}

/**
 * Breaks `area` (CSS px in the container) like a blast would: Voronoi
 * cells around random seeds that crowd towards `focus` (small splinters
 * there, bigger pieces further away; `spread` px sets how fast that
 * changes). Keeps the cells with something painted on them.
 */
function fracture(area, count, focus, spread, pixels, W, dpr, kind) {
  const seeds = [];
  for (let guard = 0; seeds.length < count && guard < count * 80; guard++) {
    const x = area.x + Math.random() * area.w;
    const y = area.y + Math.random() * area.h;
    const d = Math.hypot(x - focus.x, y - focus.y);
    if (Math.random() < 0.15 + spread / (d + spread)) seeds.push([x, y]);
  }
  const box = [
    [area.x, area.y],
    [area.x + area.w, area.y],
    [area.x + area.w, area.y + area.h],
    [area.x, area.y + area.h],
  ];
  const painted = (x, y) =>
    pixels[(Math.round(y * dpr) * W + Math.round(x * dpr)) * 4 + 3] > 24;
  const out = [];
  seeds.forEach(([sx, sy], i) => {
    const near = seeds
      .map((p, j) => [j, (p[0] - sx) ** 2 + (p[1] - sy) ** 2])
      .filter(([j]) => j !== i)
      .sort((a, b) => a[1] - b[1])
      .slice(0, 24);
    let poly = box;
    for (const [j] of near) {
      const [px, py] = seeds[j];
      const nx = px - sx;
      const ny = py - sy;
      poly = clip(poly, nx, ny, (nx * (sx + px)) / 2 + (ny * (sy + py)) / 2);
      if (poly.length < 3) return;
    }
    let A = 0;
    let cx = 0;
    let cy = 0;
    for (let k = 0; k < poly.length; k++) {
      const [x0, y0] = poly[k];
      const [x1, y1] = poly[(k + 1) % poly.length];
      const c = x0 * y1 - x1 * y0;
      A += c;
      cx += (x0 + x1) * c;
      cy += (y0 + y1) * c;
    }
    A /= 2;
    if (Math.abs(A) < 6) return;
    cx /= 6 * A;
    cy /= 6 * A;
    let hits = painted(cx, cy) ? 1 : 0;
    for (const [vx, vy] of poly) {
      if (painted(cx + (vx - cx) * 0.5, cy + (vy - cy) * 0.5)) hits++;
      if (painted(cx + (vx - cx) * 0.85, cy + (vy - cy) * 0.85)) hits++;
    }
    if (!hits) return;
    out.push({ kind, poly, cx, cy, size: Math.sqrt(Math.abs(A)) });
  });
  return out;
}

// Rotation matrix (row major) for a unit axis and an angle.
function axisAngle([x, y, z], a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const k = 1 - c;
  return [
    c + x * x * k,
    x * y * k - z * s,
    x * z * k + y * s,
    y * x * k + z * s,
    c + y * y * k,
    y * z * k - x * s,
    z * x * k - y * s,
    z * y * k + x * s,
    c + z * z * k,
  ];
}
const mul = (m, v) => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
const LIGHT = (() => {
  const v = [-0.45, -0.55, -0.7];
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
})();
const HALF = (() => {
  const v = [LIGHT[0], LIGHT[1], LIGHT[2] - 1];
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
})();

/**
 * Gives every shard its motion: a kick when the shock reaches it, then a
 * spiral into the hole while it tumbles and falls into the depth.
 */
function arm(shards, hole) {
  for (const s of shards) {
    const tri = s.kind === "tri";
    const r0 = Math.hypot(s.cx - hole.x, s.cy - hole.y);
    s.kick = tri ? BREAK_TRI + rnd(0, 0.04) : shockArrival(r0) + rnd(0, 0.06);
    // small splinters fly faster and spin more than big pieces
    const small = Math.min(1.8, Math.max(0.6, 40 / s.size));
    s.push = (tri ? rnd(110, 260) : rnd(30, 100)) * small;
    s.pop = tri ? rnd(-260, 60) : rnd(-160, 40); // towards the camera first
    const ax = [rnd(-1, 1), rnd(-1, 1), rnd(-0.4, 0.4)];
    const l = Math.hypot(...ax) || 1;
    s.axis = ax.map((x) => x / l);
    s.spin = rnd(2.5, 7) * (tri ? 1.4 : 1) * small;
    s.swirl = -rnd(1.0, 2.0); // turns with the hole (counter-clockwise)
    s.drift = rnd(-1, 1);
    s.fall = Math.min(ERUPT - 0.35 - s.kick - 0.25, rnd(2.0, 3.2));
    s.thick = (tri ? rnd(8, 14) : rnd(4, 8)) * Math.min(1.3, s.size / 35 + 0.4);
  }
}

/**
 * Fills `out` with the debris geometry at `t` s after the impact (CSS px;
 * texScale, texW, texH: the debris texture, for the UVs). Returns the
 * number of vertices.
 */
function debrisFrame(
  shards,
  t,
  hole,
  view,
  texScale,
  texW,
  texH,
  showTri,
  showText,
  out,
) {
  const C = { x: view.w / 2, y: view.h / 2 };
  const flash = Math.exp(-t * 2.4);
  const live = [];
  for (const s of shards) {
    if (s.kind === "tri" ? !showTri : !showText) continue;
    const tau = t - s.kick;
    let x = s.cx;
    let y = s.cy;
    let z = 0;
    let R = null;
    let g = 0;
    let heat = 0;
    if (tau > 0) {
      const dx = s.cx - hole.x;
      const dy = s.cy - hole.y;
      const r0 = Math.max(Math.hypot(dx, dy), 1);
      const a0 = Math.atan2(dy, dx);
      const kd = s.push * (1 - Math.exp(-6 * tau));
      const f = Math.min(1, Math.max(0, (tau - 0.25) / s.fall));
      g = f * f;
      const r = (r0 + kd) * (1 - g);
      const a =
        a0 + s.drift * 0.25 * (1 - Math.exp(-4 * tau)) + s.swirl * g * g;
      x = hole.x + r * Math.cos(a);
      y = hole.y + r * Math.sin(a);
      z = s.pop * (1 - Math.exp(-5 * tau)) * (1 - g) + 1100 * Math.pow(g, 1.5);
      R = axisAngle(s.axis, s.spin * tau * (1 + 1.5 * g));
      heat = Math.exp(-tau * (s.kind === "tri" ? 1.6 : 2.4));
    }
    s.g = g; // how far it has fallen in (0..1), see onFeed
    const alpha = 1 - smooth(0.78, 0.98, g);
    if (alpha <= 0) continue;
    // world position whose projection is (x, y)
    const k = (FOCAL + z) / FOCAL;
    live.push({
      s,
      wx: C.x + (x - C.x) * k,
      wy: C.y + (y - C.y) * k,
      z,
      R,
      heat,
      alpha,
    });
  }
  live.sort((a, b) => b.z - a.z);
  let n = 0;
  const put = (v) => {
    out.set(v, n * DEBRIS_FLOATS);
    n++;
  };
  for (const p of live) {
    const { s, R } = p;
    const nrm = R ? mul(R, [0, 0, -1]) : [0, 0, -1];
    const diff = Math.max(
      0,
      nrm[0] * LIGHT[0] + nrm[1] * LIGHT[1] + nrm[2] * LIGHT[2],
    );
    const spec =
      Math.pow(
        Math.max(0, nrm[0] * HALF[0] + nrm[1] * HALF[1] + nrm[2] * HALF[2]),
        40,
      ) *
      (s.kind === "text" ? 0.25 : 0.6) *
      (R ? 1 : 0);
    // the flash in the hole lights the faces turned towards it
    const toHole = [hole.x - p.wx, hole.y - p.wy, -250];
    const th = Math.hypot(...toHole) || 1;
    const fl =
      flash *
      1.4 *
      Math.max(
        0,
        (nrm[0] * toHole[0] + nrm[1] * toHole[1] + nrm[2] * toHole[2]) / th,
      );
    let light = R ? 0.55 + 0.6 * diff + fl : 1;
    if (nrm[2] > 0) light *= 0.45; // seen from the back
    // local corners: centre, then the outline
    const pts = [[s.cx, s.cy], ...s.poly];
    const proj = (l) => {
      const lz = (l / (LAYERS - 1)) * s.thick;
      return pts.map(([vx, vy]) => {
        const q = R
          ? mul(R, [vx - s.cx, vy - s.cy, lz])
          : [vx - s.cx, vy - s.cy, lz];
        const sc = FOCAL / (FOCAL + p.z + q[2]);
        return [C.x + (p.wx + q[0] - C.x) * sc, C.y + (p.wy + q[1] - C.y) * sc];
      });
    };
    const vert = (l, scr, k) => {
      const [vx, vy] = pts[k];
      put([
        scr[k][0],
        scr[k][1],
        (vx * texScale) / texW,
        (vy * texScale) / texH,
        k === 0 ? 1 : 0, // 0 on the break edge, 1 in the middle
        1,
        1,
        light,
        spec,
        p.heat,
        p.alpha,
        l / (LAYERS - 1),
      ]);
    };
    for (let l = LAYERS - 1; l >= 0; l--) {
      const scr = proj(l);
      for (let k = 1; k < pts.length; k++) {
        vert(l, scr, 0);
        vert(l, scr, k);
        vert(l, scr, k + 1 < pts.length ? k + 1 : 1);
      }
    }
  }
  return n;
}

// A renderer made ahead of time (on hover), so the first click starts at
// once instead of waiting for the shaders.
let spare = null;
export function prewarm() {
  if (spare) return;
  const canvas = document.createElement("canvas");
  canvas.className = "hero-asteroid";
  canvas.setAttribute("aria-hidden", "true");
  let renderer = null;
  try {
    renderer = createRenderer(canvas);
  } catch {
    renderer = null;
  }
  if (renderer) spare = { canvas, renderer };
}

/**
 * Runs the whole sequence once. `container`: the hero's fixed layer (same
 * coordinates as the black hole canvas). `hole()`: { x, y } in its CSS px
 * (the triangle's centre). `onFeed(share)`: every frame after the impact,
 * how much of the debris the hole has swallowed (0..1). Returns a function
 * that stops it and restores the hero.
 */
export function launchAsteroid({
  container,
  hole,
  dark,
  colours,
  onImpact,
  onFeed,
  onSupernova,
  onDone,
  impacts = 1,
}) {
  const hero = container.closest(".hero");
  const wrapper = hero?.querySelector(".hero-description-wrapper");
  const logo = hero?.querySelector("#logo_2");
  prewarm();
  const made = spare;
  spare = null;
  if (!made || !wrapper || !logo) {
    made?.renderer.dispose();
    onDone();
    return () => {};
  }
  const { canvas, renderer } = made;
  container.appendChild(canvas);
  const box = container.getBoundingClientRect();
  const view = { w: box.width, h: box.height };
  // Flight and debris work in CSS px; only the renderer works in canvas px.
  // Dynamic resolution: when frames come too slowly, the scene renders
  // with fewer pixels (scale), in steps, never back up.
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const LEVELS = [1, 0.72, 0.5, 0.35];
  let level = 0;
  let scale = 0;
  let W = 0;
  let H = 0;
  // The canvas and the debris keep the full resolution (sharp edges); only
  // the scene (rock, trail, flash) steps down.
  const OW = Math.max(1, Math.round(view.w * dpr));
  const OH = Math.max(1, Math.round(view.h * dpr));
  const setScale = (k) => {
    scale = k;
    W = Math.max(1, Math.round(view.w * k));
    H = Math.max(1, Math.round(view.h * k));
    renderer.resize(W, H, OW, OH);
  };
  setScale(dpr);
  const slow = []; // recent frame times (ms)
  const fc = view.h / (2 * Math.tan((20 * Math.PI) / 180)); // focal, CSS px
  const [c1, c3] = colours;
  // Where it hits the triangle: near its centre, a little off each time.
  // (a double impact hits both halves: never close to the middle)
  const side = Math.random() < 0.5 ? -1 : 1;
  const hitOff = {
    x: impacts > 1 ? side * rnd(42, 58) : rnd(-45, 45),
    y: rnd(-35, 20),
  };
  const hitAt = () => {
    const h = hole();
    return { x: h.x + hitOff.x, y: h.y + hitOff.y };
  };
  const path = randomPath(view.w, view.h, hitAt());
  // The second rock (impacts: 2): faster, from another side, onto the
  // other half of the triangle.
  const off2 = { x: -side * rnd(42, 58), y: rnd(-30, 10) };
  const hit2At = () => {
    const h = hole();
    return { x: h.x + off2.x, y: h.y + off2.y };
  };
  let second = null;
  if (impacts > 1) {
    for (let i = 0; i < 12; i++) {
      second = randomPath(view.w, view.h, hit2At());
      if (
        Math.hypot(second.S.x - path.S.x, second.S.y - path.S.y) >
        view.w * 0.6
      )
        break;
    }
  }
  const sparks = shedSparks(SPARKS);
  const sparkBuf = {
    pos: new Float32Array(SPARKS * 4).fill(-1),
    vel: new Float32Array(SPARKS * 4),
  };
  // The picture the debris is cut from (made at the impact).
  let tex = { scale: 1, W: 1, H: 1 };
  let frame = 0;
  let impacted = false;
  let erupted = false;
  let done = false;
  let shards = null;
  let geometry = null;
  let textBreak = Infinity;
  // Own clock: it only runs once the shaders are ready and never jumps
  // more than a frame (a stall must not skip the flight).
  let t = 0;
  let last = null;
  let started = false;
  let stopUntil = 0;
  let skipFrame = false;

  const prepare = () => {
    const isDark = dark();
    // The picture of the hero the debris is cut from: one pixel per CSS px
    // is enough (the sharp edges come from the debris geometry, drawn at
    // full resolution) and keeps the impact frame light.
    const pk = Math.min(dpr, 1);
    const PW = Math.max(1, Math.round(view.w * pk));
    const PH = Math.max(1, Math.round(view.h * pk));
    tex = { scale: pk, W: PW, H: PH };
    const picture = paintHero(wrapper, logo, box, pk, PW, PH, isDark);
    const pixels = picture.getContext("2d").getImageData(0, 0, PW, PH).data;
    renderer.setDebrisTexture(picture);
    const wb = wrapper.getBoundingClientRect();
    const tb = logo.querySelector(".liquid-logo-svg").getBoundingClientRect();
    const rel = (r) => ({
      x: r.left - box.left,
      y: r.top - box.top,
      w: r.width,
      h: r.height,
    });
    const h = hole();
    const hit = { x: h.x + hitOff.x, y: h.y + hitOff.y };
    const text = rel(wb);
    shards = [
      ...fracture(rel(tb), 60, hit, 30, pixels, PW, pk, "tri"),
      // the side facing the blast breaks finer
      ...fracture(
        text,
        170,
        {
          x: text.x + text.w,
          y: Math.min(Math.max(hit.y, text.y), text.y + text.h),
        },
        260,
        pixels,
        PW,
        pk,
        "text",
      ),
    ];
    arm(shards, hole());
    const kicks = shards.filter((s) => s.kind === "text").map((s) => s.kick);
    textBreak = kicks.length ? Math.min(...kicks) : Infinity;
    const corners = shards.reduce((a, x) => a + x.poly.length, 0);
    geometry = new Float32Array(corners * LAYERS * 3 * DEBRIS_FLOATS);
  };

  const restore = () => {
    wrapper.classList.remove("ast-gone", "ast-reform");
    logo.classList.remove("ast-gone");
  };
  const finish = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    canvas.remove();
    renderer.dispose();
    onDone();
  };
  const draw = (impact, debrisCount) => {
    const hp = hitAt();
    const fl = flight(t, view.w, view.h, hp, fc, FLIGHT, path);
    // the second rock: its own clock, a shorter flight to the same moment
    const h2 = hit2At();
    const t2 = t - LATE2;
    const fl2 = second
      ? flight(Math.max(0, t2), view.w, view.h, h2, fc, FLIGHT - LATE2, second)
      : null;
    renderer.draw({
      f: fc * scale,
      time: t,
      pos: fl.pos,
      vel: fl.vel,
      rot: axisAngle(path.axis, t * path.spin),
      heat: fl.heat,
      dark: dark(),
      body: fl.u < 1 ? 1 : 0,
      impact,
      hit: [hp.x * scale, hp.y * scale],
      rock2: fl2 && {
        pos: fl2.pos,
        vel: fl2.vel,
        rot: axisAngle(second.axis, t * second.spin),
        heat: fl2.heat,
        body: t2 > 0 && fl2.u < 1 ? 1 : 0,
        keep: emberKeep((Math.max(0, t2) / (FLIGHT - LATE2)) * FLIGHT),
      },
      impact2: second ? impact : -1,
      hit2: [h2.x * scale, h2.y * scale],
      px: scale,
      c1,
      c3,
      debris: { data: geometry, count: debrisCount },
      keep: emberKeep(t),
      sparks: sparkFrame(
        sparks,
        t,
        (x) => flight(x, view.w, view.h, hp, fc, FLIGHT, path).pos,
        fc,
        sparkBuf,
      ),
    });
  };
  const tick = (ms) => {
    frame = requestAnimationFrame(tick);
    if (!started) {
      let ok = false;
      try {
        ok = renderer.ready();
      } catch {
        restore();
        finish();
        return;
      }
      if (!ok) return;
      // First draw builds everything in the driver. Then a timed probe
      // frame mid-flight picks the resolution step (time ~ pixels); if even
      // the lowest step would run below ~15 fps the hero stays untouched.
      canvas.style.visibility = "hidden"; // the probe frame is not shown
      draw(-1, 0);
      renderer.sync();
      t = FLIGHT * 0.45;
      const t0 = performance.now();
      draw(-1, 0);
      renderer.sync();
      const probe = performance.now() - t0;
      t = 0;
      while (level < LEVELS.length - 1 && probe * LEVELS[level] ** 2 > 14)
        level++;
      if (probe * LEVELS[level] ** 2 > 60) {
        restore();
        finish();
        return;
      }
      if (level) setScale(dpr * LEVELS[level]);
      // On a slow GPU (two steps down already) the second rock stays away.
      if (level >= 2) second = null;
      draw(-1, 0);
      canvas.style.visibility = "";
      started = true;
      return;
    }
    const real = last === null ? 0 : ms - last;
    last = ms;
    // Hit-stop: right after the impact time almost stands still.
    t += Math.min(real / 1000, 1 / 30) * (ms < stopUntil ? 0.06 : 1);
    // Dynamic resolution: median of 8 frames above ~21 ms (below 48 fps)
    // -> next lower step; still below ~15 fps on the lowest step -> give up
    // (the hero is put back as it was). The impact's set-up frame does not
    // count.
    // (a pause over 1 s is a hidden tab, not a slow GPU)
    const counts = real > 0 && real < 1000 && !skipFrame;
    if (counts) slow.push(real);
    // a single very slow frame steps down at once
    if (counts && real > 100 && level < LEVELS.length - 1) {
      level++;
      setScale(dpr * LEVELS[level]);
      slow.length = 0;
    }
    skipFrame = false;
    if (slow.length >= 8) {
      const median = slow.sort((a, b) => a - b)[4];
      slow.length = 0;
      if (median > 21 && level < LEVELS.length - 1) {
        level++;
        setScale(dpr * LEVELS[level]);
      } else if (median > 66) {
        if (impacted && !erupted) onSupernova();
        restore();
        finish();
        return;
      }
    }
    const since = t - FLIGHT;
    if (erupted) {
      if (since >= ERUPT + REFORM) {
        wrapper.classList.remove("ast-reform");
        finish();
      }
      return;
    }
    if (!impacted && since >= 0) {
      impacted = true;
      prepare();
      onImpact();
      stopUntil = performance.now() + 90;
      slow.length = 0;
      skipFrame = true;
    }
    if (impacted && since >= ERUPT) {
      erupted = true;
      onSupernova();
      logo.classList.remove("ast-gone");
      wrapper.classList.remove("ast-gone");
      wrapper.classList.add("ast-reform");
      canvas.remove();
      return;
    }
    const showTri = impacted && since >= BREAK_TRI;
    const showText = impacted && since >= textBreak;
    if (showTri) logo.classList.add("ast-gone");
    if (showText) wrapper.classList.add("ast-gone");
    const count = impacted
      ? debrisFrame(
          shards,
          since,
          hole(),
          view,
          tex.scale,
          tex.W,
          tex.H,
          showTri,
          showText,
          geometry,
        )
      : 0;
    // Share of the debris already swallowed: the hole closes with it.
    if (impacted && shards.length)
      onFeed(
        shards.reduce(
          (a, x) => a + 0.35 * (x.g || 0) + 0.65 * (x.g > 0.97),
          0,
        ) / shards.length,
      );
    draw(impacted ? since : -1, count);
  };
  frame = requestAnimationFrame(tick);
  return () => {
    restore();
    finish();
  };
}
