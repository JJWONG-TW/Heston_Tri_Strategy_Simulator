/**
 * GLSL ES 1.00 sources (valid in both WebGL1 and WebGL2 contexts).
 *
 * Two passes:
 *  1. FLUID_FRAG  – the expensive part: 3 FBM layers chained by 2-stage domain
 *                   warping, coloured with a blue-only ramp. Rendered into a
 *                   reduced-resolution texture that is horizontally padded so the
 *                   glass pass can sample beyond the screen edges.
 *  2. GLASS_FRAG  – full resolution, cheap: 12 equal-width vertical reeded-glass
 *                   strips, each refracting the fluid texture with its own
 *                   horizontal offset, plus restrained shading, hairline edge
 *                   highlights and the fixed darkening of the logo / footer zones.
 */

const PRECISION = /* glsl */ `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

/** Full-screen triangle. */
export const VERT = /* glsl */ `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const FLUID_FRAG = /* glsl */ `${PRECISION}
varying vec2 vUv;

uniform vec2  uView;   // viewport size in CSS px (aspect only)
uniform float uPad;    // horizontal padding of this texture, as a fraction of screen width
uniform float uScale;  // base noise frequency (noise units per screen height)
uniform vec3  uO1;     // layer offsets in 3D noise space; computed on the CPU in
uniform vec3  uO2;     // double precision so they stay bounded and drift forever
uniform vec3  uO3;     // without any back-and-forth (see orbit() in renderer.ts)

// ---------------------------------------------------------------------------
// 3D simplex noise — Ian McEwan, Stefan Gustavson (Ashima Arts / stegu),
// MIT License, https://github.com/stegu/webgl-noise (2022 revision).
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g  = step(x0.yzx, x0.xyz);
  vec3 l  = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
             i.z + vec4(0.0, i1.z, i2.z, 1.0))
           + i.y + vec4(0.0, i1.y, i2.y, 1.0))
           + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j  = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x  = x_ * ns.x + ns.yyyy;
  vec4 y  = y_ * ns.x + ns.yyyy;
  vec4 h  = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
// ---------------------------------------------------------------------------

// Each octave is rotated in the xy-plane and shifted so octaves never line up.
// z (the evolution axis) is scaled with the octave too, so fine detail evolves
// faster than the large-scale flow, like real turbulence.
const mat2 ROT = mat2(0.8, 0.6, -0.6, 0.8);
const vec3 OCTAVE_SHIFT = vec3(19.19, 7.37, 3.71);

// Low gain keeps the fine octaves faint: soft, silky gradients, not marble.
float fbm4(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * snoise(p);
    p.xy = ROT * p.xy;
    p = p * 2.03 + OCTAVE_SHIFT;
    amp *= 0.42;
  }
  return sum;
}

float fbm5(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += amp * snoise(p);
    p.xy = ROT * p.xy;
    p = p * 2.03 + OCTAVE_SHIFT;
    amp *= 0.4;
  }
  return sum;
}

// Blue-only palette. Every stop keeps r < g < b, so the hue never leaves blue.
vec3 blueRamp(float x, float tint) {
  vec3 abyss = vec3(0.004, 0.014, 0.050);
  vec3 navy  = vec3(0.016, 0.070, 0.230);
  vec3 royal = mix(vec3(0.035, 0.190, 0.640), vec3(0.020, 0.250, 0.680), tint);
  vec3 azure = mix(vec3(0.150, 0.420, 0.960), vec3(0.120, 0.520, 0.980), tint);
  vec3 ice   = vec3(0.640, 0.820, 1.000);
  x = clamp(x, 0.0, 1.0);
  vec3 c = mix(abyss, navy, smoothstep(0.00, 0.30, x));
  c = mix(c, royal, smoothstep(0.24, 0.58, x));
  c = mix(c, azure, smoothstep(0.52, 0.84, x));
  c = mix(c, ice,   smoothstep(0.82, 1.10, x));
  return c;
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  // Screen-space uv (x extends past [0,1] by uPad on both sides).
  vec2 sUv = vec2(mix(-uPad, 1.0 + uPad, vUv.x), vUv.y);
  float aspect = uView.x / uView.y;
  vec2 p = vec2(sUv.x * aspect, sUv.y) * uScale;

  // Layer 1: q = fbm(p)
  vec3 p1 = vec3(p, 0.0) + uO1;
  vec2 q = vec2(fbm4(p1),
                fbm4(p1 + vec3(5.2, 1.3, 2.7)));

  // Layer 2 (warp stage 1): r = fbm(p + k1 * q)
  vec3 p2 = vec3(p + 1.5 * q, 0.0) + uO2;
  vec2 r = vec2(fbm4(p2 + vec3(1.7, 9.2, 4.1)),
                fbm4(p2 + vec3(8.3, 2.8, 6.4)));

  // Layer 3 (warp stage 2): f = fbm(p + k2 * r)
  float f = fbm5(vec3(p + 1.8 * r, 0.0) + uO3);

  // Macro light: bright towards the top-right corner, dark bottom-left.
  vec2 toLight = (sUv - vec2(1.04, 1.06)) * vec2(1.0, 0.92);
  float light = 1.0 - smoothstep(0.0, 1.5, length(toLight));
  light = light * light * (3.0 - 2.0 * light);

  float n = clamp(0.5 + 1.05 * f, 0.0, 1.0);
  float crest = smoothstep(0.35, 1.0, n);        // bright fluid ribbons
  float swirl = clamp(length(r) * 1.4, 0.0, 1.0); // where the warp is strongest

  float lum = 0.06
            + light * (0.30 + 0.52 * n)
            + 0.16 * n * (0.35 + 0.65 * light)
            + 0.22 * crest * light * (0.6 + 0.4 * swirl);

  float tint = clamp(0.5 + 1.2 * q.x - 0.8 * r.y, 0.0, 1.0);
  vec3 col = blueRamp(lum, tint);

  // Static ±1 LSB triangular dither: this pass is stored as 8-bit.
  vec2 fc = gl_FragCoord.xy;
  col += (hash12(fc) + hash12(fc + 71.3) - 1.0) / 255.0;

  gl_FragColor = vec4(col, 1.0);
}
`;

export const GLASS_FRAG = /* glsl */ `${PRECISION}
uniform sampler2D uFluid;
uniform vec2  uRes;        // drawing-buffer size, device px
uniform float uDpr;        // device px per CSS px
uniform float uStrips;     // number of equal-width strips
uniform float uPad;        // fluid texture horizontal padding (fraction of width)
uniform float uShiftAmp;   // per-strip constant offset amplitude, in strip widths
uniform float uLensAmp;    // in-strip cylindrical lens strength, in strip widths
uniform float uSeed;
uniform vec4  uLogo;       // logo zone: x, y, w, h — device px, top-left origin
uniform float uFooterTop;  // top edge of the footer copy, device px from top

float hash11(float n) {
  return fract(sin(n * 12.9898 + uSeed * 78.233) * 43758.5453);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = frag / uRes;

  // ---- Strip geometry ------------------------------------------------------
  float stripW = uRes.x / uStrips;
  float sx  = frag.x / stripW;
  float idx = floor(sx);
  float fx  = fract(sx);        // 0..1 across this strip
  float s   = fx * 2.0 - 1.0;   // -1..1

  // ---- Independent per-strip refraction -------------------------------------
  // Golden-ratio sequence with a per-strip jitter: irregular, but neighbouring
  // strips are guaranteed to differ, so the misalignment is always visible.
  float h1 = hash11(idx + 1.0);
  float h2 = hash11(idx * 7.13 + 3.0);
  float seq = fract(idx * 0.6180339 + uSeed + 0.15 * h1);
  float shift = (seq * 2.0 - 1.0) * uShiftAmp;
  // Convex flute: displacement follows the surface slope, so the strip shows a
  // horizontally compressed slice of the fluid; strength varies per strip.
  float slope = sin(s * 1.5707963);
  float lens = slope * uLensAmp * (0.75 + 0.5 * h2);

  float sampleX = (frag.x + (shift + lens) * stripW) / uRes.x;        // screen uv
  vec2 fuv = vec2((sampleX + uPad) / (1.0 + 2.0 * uPad), uv.y);        // texture uv
  vec3 col = texture2D(uFluid, fuv).rgb;
  float L = luma(col);

  // ---- Restrained shading ----------------------------------------------------
  // Light comes from the upper right: the right flank of each flute is a touch
  // brighter, the grooves a touch darker, plus a soft vertical falloff.
  float shade = 1.0 + 0.05 * slope - 0.075 * pow(abs(s), 3.0);
  shade *= 0.965 + 0.05 * uv.y;
  col *= shade;

  // Soft specular sheen on the curved face.
  float sheen = exp(-pow((s - 0.42) / 0.2, 2.0));
  col += sheen * (0.012 + 0.05 * L) * (0.4 + 0.6 * uv.y) * vec3(0.80, 0.90, 1.0);

  // ---- Hairline edges --------------------------------------------------------
  float px = uDpr;
  float dL = fx * stripW;           // device px from this strip's left edge
  float dR = (1.0 - fx) * stripW;   // device px from this strip's right edge
  float hl = 1.0 - smoothstep(0.35 * px, 1.25 * px, abs(dL - 0.6 * px));
  float groove = 1.0 - smoothstep(0.0, 1.1 * px, dR);
  // Stronger towards the lit top-right and over bright fluid, so it reads as a
  // reflection rather than a drawn line.
  float hlStrength = (0.07 + 0.2 * pow(uv.y, 1.4) * (0.45 + 0.55 * uv.x)) * (0.5 + 1.2 * L);
  col += hl * hlStrength * vec3(0.78, 0.89, 1.0);
  col *= 1.0 - 0.35 * groove;

  // ---- Fixed darkening of the logo and footer zones -------------------------
  vec2 ft = vec2(frag.x, uRes.y - frag.y);   // top-left origin, device px
  vec2 logoHalf = 0.5 * uLogo.zw;
  float dLogo = sdRoundBox(ft - (uLogo.xy + logoHalf), logoHalf, min(logoHalf.x, logoHalf.y));
  float mLogo = 1.0 - smoothstep(0.0, 170.0 * px, dLogo);
  float mFoot = smoothstep(uFooterTop - 150.0 * px, uFooterTop + 24.0 * px, ft.y);
  float m = 1.0 - (1.0 - mLogo) * (1.0 - mFoot);

  col *= mix(1.0, 0.6, m);
  // Hard luminance cap inside the zones, so no flowing highlight can ever
  // reduce the contrast of white text there (cap in linear light ≈ 0.045,
  // i.e. ≥ 11:1 against white).
  vec3 lin = col * col;                       // cheap sRGB → linear (γ≈2)
  float Llin = max(luma(lin), 1e-5);
  float k = min(1.0, sqrt(0.045 / Llin));
  col *= mix(1.0, k, m);

  // ---- Dither (avoid banding in the dark blues) -----------------------------
  col += (hash12(frag) + hash12(frag + 17.31) - 1.0) / 255.0;

  gl_FragColor = vec4(col, 1.0);
}
`;
