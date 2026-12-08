import { FLUID_FRAG, GLASS_FRAG, VERT } from './shaders';

/** Zones (CSS px, relative to the canvas' top-left) kept dark for white text. */
export interface ProtectedZones {
  /** Logo block; null disables it. */
  logo: { x: number; y: number; width: number; height: number } | null;
  /** Top edge of the bottom copy block; everything below is darkened. null disables it. */
  footerTop: number | null;
}

export interface RendererOptions {
  strips: number;
  /** Seed for the per-strip offsets and the starting phase of the flow. */
  seed: number;
  /** Allow software (CPU) WebGL. Off by default: falls back to a flat colour instead. */
  allowSoftwareRendering: boolean;
}

type GL = WebGLRenderingContext | WebGL2RenderingContext;

const MAX_DPR = 2;
/** Fluid pass resolution relative to CSS px. The fluid is very smooth, so this is plenty. */
const FLUID_SCALE = 0.5;
const FLUID_MAX_SIDE = 1024;
/** Per-strip constant shift and in-strip lens strength, in strip widths. */
const SHIFT_AMP = 0.7;
const LENS_AMP = 0.28;
const NOISE_SCALE = 0.5;

/*
 * Motion model
 * ------------
 * Each FBM layer is offset along a huge circle in 3D noise space (x, y = drift,
 * z = in-place evolution). The circles take 20–40 hours per revolution, so for
 * anyone looking at a login page the motion is a steady, constant-speed glide
 * with no turnaround. The three angular speeds are mutually irrational (radii
 * scaled by √2 and φ), so the combined state never recurs. Offsets are computed
 * here in double precision and stay bounded (|offset − centre| = radius), so
 * shader precision does not degrade however long the page stays open.
 *
 * Speeds are tiny on purpose: two warp stages amplify any offset of the
 * inner layers, so those move slowest.
 */
interface Orbit {
  radius: number;
  omega: number; // rad/s
  u: Vec3;
  v: Vec3;
  centre: Vec3;
}
type Vec3 = [number, number, number];

const PHI = (1 + Math.sqrt(5)) / 2;
const ORBITS: Orbit[] = [
  // layer 1 (q, warps everything): 0.0016 units/s, ≈ 39 h per revolution
  makeOrbit(36, 0.0016, [0.62, 0.31, 0.72], [-0.35, 0.93, 0.1], [11.3, -4.7, 23.9]),
  // layer 2 (r): 0.0021 units/s, ≈ 34 h
  makeOrbit(36 * Math.SQRT2 * 0.8, 0.0021, [-0.48, 0.55, 0.68], [0.7, 0.66, -0.2], [-31.2, 17.5, -8.1]),
  // layer 3 (f, the visible field): 0.0028 units/s, ≈ 21 h
  makeOrbit(36 * PHI * 0.57, 0.0028, [0.55, -0.12, 0.83], [0.4, 0.88, -0.25], [5.6, 41.3, -19.4]),
];

function makeOrbit(radius: number, speed: number, a: Vec3, b: Vec3, centre: Vec3): Orbit {
  const norm = (p: Vec3): Vec3 => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return [p[0] / l, p[1] / l, p[2] / l];
  };
  const u = norm(a);
  const d = b[0] * u[0] + b[1] * u[1] + b[2] * u[2];
  const v = norm([b[0] - d * u[0], b[1] - d * u[1], b[2] - d * u[2]]); // Gram–Schmidt
  return { radius, omega: speed / radius, u, v, centre };
}

function orbit(o: Orbit, t: number, phase: number): Vec3 {
  const a = o.omega * t + phase;
  const c = Math.cos(a) * o.radius;
  const s = Math.sin(a) * o.radius;
  return [
    o.centre[0] + o.u[0] * c + o.v[0] * s,
    o.centre[1] + o.u[1] * c + o.v[1] * s,
    o.centre[2] + o.u[2] * c + o.v[2] * s,
  ];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render driver/i;

function isSoftwareRenderer(gl: GL): boolean {
  let name = String(gl.getParameter(gl.RENDERER) ?? '');
  // Chrome and Safari mask RENDERER; Firefox already reports the real one there.
  if (/^webkit webgl$/i.test(name)) {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
  }
  return SOFTWARE_RENDERER.test(name);
}

function compile(gl: GL, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('createShader failed');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

interface Program {
  prog: WebGLProgram;
  loc: Record<string, WebGLUniformLocation | null>;
}

function link(gl: GL, vs: WebGLShader, fsSrc: string, uniforms: string[]): Program {
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('createProgram failed');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, 'aPos');
  gl.linkProgram(prog);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  const loc: Program['loc'] = {};
  for (const u of uniforms) loc[u] = gl.getUniformLocation(prog, u);
  return { prog, loc };
}

/**
 * Framework-agnostic WebGL renderer. Owns GL resources only; timing, resize
 * observation and reduced-motion handling live in the React component.
 */
export class FluidGlassRenderer {
  readonly gl: GL;
  private readonly canvas: HTMLCanvasElement;
  private readonly opts: RendererOptions;
  private readonly phases: [number, number, number];
  private readonly glassSeed: number;
  private readonly pad: number;

  private fluid!: Program;
  private glass!: Program;
  private vbo: WebGLBuffer | null = null;
  private tex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;

  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private fluidW = 1;
  private fluidH = 1;
  private zones: ProtectedZones = { logo: null, footerTop: null };

  /** Returns null when WebGL is unavailable (or software-only and not allowed). */
  static create(canvas: HTMLCanvasElement, opts: RendererOptions): FluidGlassRenderer | null {
    const attrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
      failIfMajorPerformanceCaveat: !opts.allowSoftwareRendering,
    };
    let gl: GL | null = null;
    try {
      gl =
        (canvas.getContext('webgl2', attrs) as WebGL2RenderingContext | null) ??
        (canvas.getContext('webgl', attrs) as WebGLRenderingContext | null);
    } catch {
      gl = null;
    }
    if (!gl) return null;
    // failIfMajorPerformanceCaveat is not reliable (Chromium happily hands out
    // SwiftShader without it), so also check the renderer name. A CPU would
    // spend its whole budget on the noise — the flat colour is the better UX.
    if (!opts.allowSoftwareRendering && isSoftwareRenderer(gl)) return null;
    try {
      return new FluidGlassRenderer(canvas, gl, opts);
    } catch (err) {
      console.warn('[FluidGlassBackground] WebGL init failed, using flat colour.', err);
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, gl: GL, opts: RendererOptions) {
    this.canvas = canvas;
    this.gl = gl;
    this.opts = opts;
    const rnd = mulberry32(opts.seed);
    this.phases = [rnd() * Math.PI * 2, rnd() * Math.PI * 2, rnd() * Math.PI * 2];
    this.glassSeed = rnd();
    // Enough horizontal padding that no strip ever samples outside the texture.
    this.pad = (SHIFT_AMP + LENS_AMP * 1.25 + 0.05) / opts.strips;
    this.initResources();
  }

  /** (Re)creates every GL object. Also used after a context restore. */
  initResources(): void {
    const gl = this.gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    this.fluid = link(gl, vs, FLUID_FRAG, ['uView', 'uPad', 'uScale', 'uO1', 'uO2', 'uO3']);
    this.glass = link(gl, vs, GLASS_FRAG, [
      'uFluid', 'uRes', 'uDpr', 'uStrips', 'uPad', 'uShiftAmp', 'uLensAmp', 'uSeed', 'uLogo', 'uFooterTop',
    ]);
    gl.deleteShader(vs);

    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.tex = gl.createTexture();
    this.fbo = gl.createFramebuffer();
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    this.allocateFluidTarget();
  }

  private allocateFluidTarget(): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.fluidW, this.fluidH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
      throw new Error('Fluid framebuffer incomplete');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Size in CSS px. Returns true if anything changed. */
  resize(cssW: number, cssH: number, devicePixelRatio: number): boolean {
    const dpr = Math.min(Math.max(devicePixelRatio || 1, 1), MAX_DPR);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    let fw = cssW * (1 + 2 * this.pad) * FLUID_SCALE;
    let fh = cssH * FLUID_SCALE;
    const over = Math.max(fw, fh) / FLUID_MAX_SIDE;
    if (over > 1) {
      fw /= over;
      fh /= over;
    }
    fw = Math.max(2, Math.round(fw));
    fh = Math.max(2, Math.round(fh));

    const changed =
      this.canvas.width !== w || this.canvas.height !== h || fw !== this.fluidW || fh !== this.fluidH;
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = dpr;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    if (fw !== this.fluidW || fh !== this.fluidH) {
      this.fluidW = fw;
      this.fluidH = fh;
      this.allocateFluidTarget();
    }
    return changed;
  }

  setZones(zones: ProtectedZones): void {
    this.zones = zones;
  }

  /** Draws one frame for animation time `t` (seconds). */
  render(t: number): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;

    // Pass 1 — fluid into the reduced-resolution, horizontally padded texture.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.fluidW, this.fluidH);
    gl.useProgram(this.fluid.prog);
    const f = this.fluid.loc;
    gl.uniform2f(f.uView, this.cssW, this.cssH);
    gl.uniform1f(f.uPad, this.pad);
    gl.uniform1f(f.uScale, NOISE_SCALE);
    gl.uniform3fv(f.uO1, orbit(ORBITS[0], t, this.phases[0]));
    gl.uniform3fv(f.uO2, orbit(ORBITS[1], t, this.phases[1]));
    gl.uniform3fv(f.uO3, orbit(ORBITS[2], t, this.phases[2]));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2 — reeded glass + fixed darkening, full resolution.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.glass.prog);
    const g = this.glass.loc;
    const d = this.dpr;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(g.uFluid, 0);
    gl.uniform2f(g.uRes, this.canvas.width, this.canvas.height);
    gl.uniform1f(g.uDpr, d);
    gl.uniform1f(g.uStrips, this.opts.strips);
    gl.uniform1f(g.uPad, this.pad);
    gl.uniform1f(g.uShiftAmp, SHIFT_AMP);
    gl.uniform1f(g.uLensAmp, LENS_AMP);
    gl.uniform1f(g.uSeed, this.glassSeed);
    const logo = this.zones.logo;
    if (logo) gl.uniform4f(g.uLogo, logo.x * d, logo.y * d, logo.width * d, logo.height * d);
    else gl.uniform4f(g.uLogo, -1e5, -1e5, 0, 0);
    gl.uniform1f(g.uFooterTop, this.zones.footerTop == null ? 1e7 : this.zones.footerTop * d);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.fluid?.prog ?? null);
    gl.deleteProgram(this.glass?.prog ?? null);
    gl.deleteBuffer(this.vbo);
    gl.deleteTexture(this.tex);
    gl.deleteFramebuffer(this.fbo);
    this.vbo = this.tex = this.fbo = null;
  }
}
