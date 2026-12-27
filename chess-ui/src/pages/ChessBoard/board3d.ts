import { read } from "chessgroundx/fen.js";
import type { Color, Key, Piece } from "chessgroundx/types";
import { boardDimensions } from "../../utils/consts";
import type { BoardView } from "./board";
import { playMoveSound, playSelectSound } from "./sounds";

export type BoardTheme = "blue" | "brown" | "green" | "metal" | "wood" | "gold";

// A small dependency-free WebGL renderer. ChessgroundX positions pieces with
// flat pixel translates derived from the board's bounding rect, so a tilted
// DOM board would break its hit-testing and dragging; this renderer instead
// mirrors the same BoardView (fen, destinations, last move, hint) in 3D.

const FILES = "abcdefghij";
const RANKS = "123456789:";
const TAU = Math.PI * 2;

type Vec3 = [number, number, number];
type Mat4 = Float32Array;

const identity = (): Mat4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

const translation = (x: number, y: number, z: number): Mat4 =>
  new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const scaling = (x: number, y: number, z: number): Mat4 =>
  new Float32Array([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
const rotationY = (a: number): Mat4 => {
  const c = Math.cos(a), s = Math.sin(a);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
};
const rotationX = (a: number): Mat4 => {
  const c = Math.cos(a), s = Math.sin(a);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
};
const rotationZ = (a: number): Mat4 => {
  const c = Math.cos(a), s = Math.sin(a);
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
};

function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalize = (a: Vec3): Vec3 => {
  const len = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / len, a[1] / len, a[2] / len];
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface CameraFrame { eye: Vec3; forward: Vec3; right: Vec3; up: Vec3; view: Mat4 }

const DEFAULT_TARGET: Vec3 = [0, 0.1, 0.55];
const DEFAULT_ELEVATION = 0.83;
const DEFAULT_DISTANCE = 16.8;
const MIN_DISTANCE = 5;
const MAX_DISTANCE = 45;

function cameraFrame(azimuth: number, elevation: number, distance: number, target: Vec3): CameraFrame {
  const eye: Vec3 = [
    target[0] + distance * Math.cos(elevation) * Math.sin(azimuth),
    target[1] + distance * Math.sin(elevation),
    target[2] + distance * Math.cos(elevation) * Math.cos(azimuth),
  ];
  const forward = normalize([
    target[0] - eye[0],
    target[1] - eye[1],
    target[2] - eye[2],
  ]);
  const right = normalize(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const view = new Float32Array([
    right[0], up[0], -forward[0], 0,
    right[1], up[1], -forward[1], 0,
    right[2], up[2], -forward[2], 0,
    -dot(right, eye), -dot(up, eye), dot(forward, eye), 1,
  ]);
  return { eye, forward, right, up, view };
}

function xf(m: Mat4, [x, y, z]: Vec3): Vec3 {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/** Inverse-transpose of the upper 3x3, stored column-major. */
function normalMatrix(m: Mat4): Float32Array {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const c00 = e * i - f * h, c01 = -(d * i - f * g), c02 = d * h - e * g;
  const c10 = -(b * i - c * h), c11 = a * i - c * g, c12 = -(a * h - b * g);
  const c20 = b * f - c * e, c21 = -(a * f - c * d), c22 = a * e - b * d;
  const det = a * c00 + b * c01 + c * c02;
  if (Math.abs(det) < 1e-12) return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const s = 1 / det;
  return new Float32Array([c00 * s, c10 * s, c20 * s, c01 * s, c11 * s, c21 * s, c02 * s, c12 * s, c22 * s]);
}

function xfNormal(m: Float32Array, [x, y, z]: Vec3): Vec3 {
  return normalize([
    m[0] * x + m[3] * y + m[6] * z,
    m[1] * x + m[4] * y + m[7] * z,
    m[2] * x + m[5] * y + m[8] * z,
  ]);
}

// ---------------------------------------------------------------- geometries

interface GeomData { pos: number[]; nrm: number[]; uv: number[] }

class Builder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];

  vert(p: Vec3, n: Vec3, uv: [number, number] = [0, 0], m: Mat4 = identity(), nm?: Float32Array) {
    const w = xf(m, p);
    const wn = xfNormal(nm ?? normalMatrix(m), n);
    this.pos.push(w[0], w[1], w[2]);
    this.nrm.push(wn[0], wn[1], wn[2]);
    this.uv.push(uv[0], uv[1]);
  }

  tri(a: Vec3, b: Vec3, c: Vec3, m: Mat4 = identity()) {
    const n = normalize(cross(sub(b, a), sub(c, a)));
    this.vert(a, n, [0, 0], m);
    this.vert(b, n, [0, 0], m);
    this.vert(c, n, [0, 0], m);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, m: Mat4 = identity()) {
    this.tri(a, b, c, m);
    this.tri(a, c, d, m);
  }

  lathe(profile: [number, number][], segments = 26, m: Mat4 = identity()) {
    const nm = normalMatrix(m);
    const normals: [number, number][] = profile.map((_, j) => {
      const prev = profile[Math.max(0, j - 1)], next = profile[Math.min(profile.length - 1, j + 1)];
      const dr = next[0] - prev[0], dy = next[1] - prev[1];
      const len = Math.hypot(dr, dy) || 1;
      return [dy / len, -dr / len];
    });
    const point = (i: number, j: number): [Vec3, Vec3] => {
      const ang = (i / segments) * TAU;
      const [r, y] = profile[j];
      const [nr, ny] = normals[j];
      const cos = Math.cos(ang), sin = Math.sin(ang);
      return [[r * cos, y, r * sin], [nr * cos, ny, nr * sin]];
    };
    for (let j = 0; j < profile.length - 1; j++) {
      for (let i = 0; i < segments; i++) {
        const i2 = i + 1;
        const [a, na] = point(i, j), [b, nb] = point(i2, j), [c, nc] = point(i2, j + 1), [d, nd] = point(i, j + 1);
        this.vert(a, na, [0, 0], m, nm); this.vert(d, nd, [0, 0], m, nm); this.vert(c, nc, [0, 0], m, nm);
        this.vert(a, na, [0, 0], m, nm); this.vert(c, nc, [0, 0], m, nm); this.vert(b, nb, [0, 0], m, nm);
      }
    }
  }

  ball(center: Vec3, r: number, scaleY = 1, m: Mat4 = identity()) {
    const profile: [number, number][] = [];
    const steps = 10;
    for (let k = 0; k <= steps; k++) {
      const ang = -Math.PI / 2 + (Math.PI * k) / steps;
      profile.push([Math.max(0, r * Math.cos(ang)), center[1] + r * scaleY * Math.sin(ang)]);
    }
    this.lathe(profile, 20, multiply(translation(center[0], 0, center[2]), m));
  }

  box(center: Vec3, size: Vec3, m: Mat4 = identity()) {
    const [cx, cy, cz] = center;
    const [hx, hy, hz] = [size[0] / 2, size[1] / 2, size[2] / 2];
    const faces: [Vec3, Vec3, Vec3][] = [
      [[hx, 0, 0], [0, hy, 0], [0, 0, hz]],
      [[-hx, 0, 0], [0, hy, 0], [0, 0, -hz]],
      [[0, hy, 0], [-hx, 0, 0], [0, 0, hz]],
      [[0, -hy, 0], [hx, 0, 0], [0, 0, hz]],
      [[0, 0, hz], [hx, 0, 0], [0, hy, 0]],
      [[0, 0, -hz], [0, hy, 0], [hx, 0, 0]],
    ];
    const nm = normalMatrix(m);
    for (const [off, u, v] of faces) {
      const fc: Vec3 = [cx + off[0], cy + off[1], cz + off[2]];
      const corners: Vec3[] = [
        [fc[0] - u[0] - v[0], fc[1] - u[1] - v[1], fc[2] - u[2] - v[2]],
        [fc[0] + u[0] - v[0], fc[1] + u[1] - v[1], fc[2] + u[2] - v[2]],
        [fc[0] + u[0] + v[0], fc[1] + u[1] + v[1], fc[2] + u[2] + v[2]],
        [fc[0] - u[0] + v[0], fc[1] - u[1] + v[1], fc[2] - u[2] + v[2]],
      ];
      const n = normalize(cross(u, v));
      this.vert(corners[0], n, [0, 0], m, nm); this.vert(corners[1], n, [0, 0], m, nm); this.vert(corners[2], n, [0, 0], m, nm);
      this.vert(corners[0], n, [0, 0], m, nm); this.vert(corners[2], n, [0, 0], m, nm); this.vert(corners[3], n, [0, 0], m, nm);
    }
  }

  /** Flat disc in the XZ plane, normal up. */
  disc(radius: number, segments = 30) {
    for (let i = 0; i < segments; i++) {
      const a1 = (i / segments) * TAU, a2 = ((i + 1) / segments) * TAU;
      const p1: Vec3 = [radius * Math.cos(a1), 0, radius * Math.sin(a1)];
      const p2: Vec3 = [radius * Math.cos(a2), 0, radius * Math.sin(a2)];
      this.vert([0, 0, 0], [0, 1, 0]);
      this.vert(p2, [0, 1, 0]);
      this.vert(p1, [0, 1, 0]);
    }
  }

  ring(inner: number, outer: number, segments = 36) {
    const pt = (r: number, i: number): Vec3 => {
      const a = (i / segments) * TAU;
      return [r * Math.cos(a), 0, r * Math.sin(a)];
    };
    for (let i = 0; i < segments; i++) {
      const a = pt(inner, i), b = pt(inner, i + 1), c = pt(outer, i + 1), d = pt(outer, i);
      this.vert(a, [0, 1, 0]); this.vert(b, [0, 1, 0]); this.vert(c, [0, 1, 0]);
      this.vert(a, [0, 1, 0]); this.vert(c, [0, 1, 0]); this.vert(d, [0, 1, 0]);
    }
  }

  extrude(poly: [number, number][], thickness: number, map: (u: number, v: number, w: number) => Vec3, m: Mat4 = identity()) {
    const tris = triangulate(poly);
    const at = (i: number, w: number) => map(poly[i][0], poly[i][1], w);
    const half = thickness / 2;
    for (const [a, b, c] of tris) {
      this.tri(at(a, half), at(b, half), at(c, half), m);
      this.tri(at(a, -half), at(c, -half), at(b, -half), m);
    }
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      this.quad(at(i, -half), at(j, -half), at(j, half), at(i, half), m);
    }
  }

  data(): GeomData {
    return { pos: this.pos, nrm: this.nrm, uv: this.uv };
  }
}

function triangulate(poly: [number, number][]): [number, number, number][] {
  const signed = poly.reduce((sum, [x, y], i) => {
    const [nx, ny] = poly[(i + 1) % poly.length];
    return sum + x * ny - nx * y;
  }, 0);
  const order = poly.map((_, i) => i);
  if (signed < 0) order.reverse();
  const cross2 = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: [number, number], a: [number, number], b: [number, number], c: [number, number]) => {
    const d1 = cross2(a, b, p), d2 = cross2(b, c, p), d3 = cross2(c, a, p);
    return d1 >= -1e-9 && d2 >= -1e-9 && d3 >= -1e-9;
  };
  const result: [number, number, number][] = [];
  let guard = poly.length * poly.length * 2;
  while (order.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < order.length; i++) {
      const ia = order[(i + order.length - 1) % order.length];
      const ib = order[i];
      const ic = order[(i + 1) % order.length];
      const a = poly[ia], b = poly[ib], c = poly[ic];
      if (cross2(a, b, c) <= 1e-9) continue;
      if (order.some((k) => k !== ia && k !== ib && k !== ic && inside(poly[k], a, b, c))) continue;
      result.push([ia, ib, ic]);
      order.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (order.length === 3) result.push([order[0], order[1], order[2]]);
  return result;
}

// ------------------------------------------------------------------- pieces

const BASE: [number, number][] = [
  [0.001, 0], [0.34, 0], [0.355, 0.045], [0.325, 0.09], [0.29, 0.125], [0.255, 0.155],
];

interface PieceGeom { body: GeomData; accent?: GeomData; height: number }

function pieceGeometry(letter: string): PieceGeom {
  const body = new Builder();
  const accent = new Builder();
  let height = 0.8;
  switch (letter) {
    case "p": {
      body.lathe([...BASE, [0.2, 0.24], [0.175, 0.38], [0.185, 0.45], [0.21, 0.48], [0.21, 0.54], [0.165, 0.58], [0.135, 0.62]]);
      body.ball([0, 0.73, 0], 0.14);
      height = 0.87;
      break;
    }
    case "r": {
      body.lathe([...BASE, [0.225, 0.22], [0.24, 0.45], [0.27, 0.52], [0.29, 0.56], [0.29, 0.72], [0.2, 0.72], [0.2, 0.66], [0.001, 0.66]]);
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + Math.PI / 4;
        const cx = 0.2 * Math.cos(a), cz = 0.2 * Math.sin(a);
        body.box([0, 0, 0], [0.15, 0.13, 0.11], multiply(translation(cx, 0.775, cz), rotationY(-a)));
      }
      height = 0.87;
      break;
    }
    case "n": {
      body.lathe([...BASE, [0.24, 0.2], [0.25, 0.26], [0.2, 0.3], [0.001, 0.3]]);
      const head: [number, number][] = [
        [-0.22, 0.28], [0.18, 0.28], [0.24, 0.45], [0.3, 0.58], [0.36, 0.64], [0.34, 0.72],
        [0.22, 0.8], [0.1, 0.86], [0.15, 0.98], [0.02, 0.92], [-0.04, 0.95], [-0.13, 0.83],
        [-0.2, 0.62], [-0.24, 0.45],
      ];
      body.extrude(head, 0.26, (u, v, w) => [w, v, -u]);
      accent.ball([-0.135, 0.79, -0.09], 0.03);
      accent.ball([0.135, 0.79, -0.09], 0.03);
      height = 0.98;
      break;
    }
    case "b": {
      body.lathe([...BASE, [0.21, 0.22], [0.18, 0.38], [0.2, 0.46], [0.23, 0.5], [0.2, 0.55], [0.235, 0.66], [0.22, 0.78], [0.16, 0.9], [0.07, 0.99], [0.001, 1.02]]);
      body.ball([0, 1.04, 0], 0.065);
      accent.box([0, 0.8, -0.13], [0.26, 0.04, 0.14], multiply(translation(0, 0.8, -0.13), multiply(rotationX(0.6), translation(0, -0.8, 0.13))));
      height = 1.1;
      break;
    }
    case "s": {
      body.lathe([...BASE, [0.21, 0.2], [0.185, 0.36], [0.2, 0.46], [0.23, 0.52], [0.19, 0.58], [0.175, 0.7], [0.21, 0.78], [0.23, 0.84], [0.001, 0.84]]);
      body.ball([0, 0.84, 0], 0.17, 0.75);
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * TAU;
        body.lathe([[0.001, 0], [0.045, 0], [0.028, 0.06], [0.001, 0.12]], 10,
          translation(0.13 * Math.cos(a), 0.9, 0.13 * Math.sin(a)));
      }
      body.ball([0, 1.0, 0], 0.065);
      height = 1.06;
      break;
    }
    case "t": {
      body.lathe([...BASE, [0.22, 0.21], [0.195, 0.4], [0.21, 0.5], [0.24, 0.57], [0.2, 0.63], [0.19, 0.74], [0.24, 0.82], [0.25, 0.88], [0.001, 0.88]]);
      body.ball([0, 0.9, 0], 0.155, 0.55);
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + Math.PI / 4;
        body.ball([0.2 * Math.cos(a), 0.92, 0.2 * Math.sin(a)], 0.05);
      }
      body.ball([0, 1.02, 0], 0.055);
      height = 1.08;
      break;
    }
    case "q": {
      body.lathe([...BASE, [0.23, 0.22], [0.2, 0.42], [0.22, 0.54], [0.26, 0.62], [0.22, 0.68], [0.2, 0.78], [0.26, 0.88], [0.3, 0.94], [0.28, 0.98], [0.2, 1.0], [0.001, 1.0]]);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU;
        body.ball([0.235 * Math.cos(a), 1.03, 0.235 * Math.sin(a)], 0.052);
      }
      body.ball([0, 1.0, 0], 0.16, 0.55);
      body.ball([0, 1.11, 0], 0.07);
      height = 1.18;
      break;
    }
    default: {
      body.lathe([...BASE, [0.24, 0.22], [0.21, 0.44], [0.23, 0.56], [0.27, 0.64], [0.23, 0.7], [0.21, 0.82], [0.27, 0.92], [0.29, 0.98], [0.24, 1.04], [0.001, 1.04]]);
      body.ball([0, 1.04, 0], 0.17, 0.6);
      body.box([0, 1.24, 0], [0.09, 0.26, 0.09]);
      body.box([0, 1.27, 0], [0.2, 0.08, 0.09]);
      height = 1.37;
      break;
    }
  }
  return { body: body.data(), accent: accent.pos.length ? accent.data() : undefined, height };
}

// --------------------------------------------------------------------- board

const THEMES: Record<BoardTheme, { light: string; dark: string; frame: string }> = {
  brown: { light: "#f0d9b5", dark: "#b58863", frame: "#6e4a2f" },
  gold: { light: "#ffe7c2", dark: "#cf996c", frame: "#7a551f" },
  wood: { light: "#e8c890", dark: "#96683c", frame: "#5d3a1f" },
  metal: { light: "#d9dee6", dark: "#7d8794", frame: "#4c545e" },
  blue: { light: "#fcfcc3", dark: "#79aac8", frame: "#39597a" },
  green: { light: "#f0d9b5", dark: "#78945a", frame: "#46602f" },
};

function drawBoardCanvas(canvas: HTMLCanvasElement, theme: BoardTheme) {
  const size = 1024, margin = 92, square = (size - margin * 2) / 10;
  const ctx = canvas.getContext("2d")!;
  const colors = THEMES[theme];
  ctx.fillStyle = colors.frame;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(246,232,200,0.55)";
  ctx.lineWidth = 3;
  ctx.strokeRect(margin - 12, margin - 12, size - (margin - 12) * 2, size - (margin - 12) * 2);
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, size - 8, size - 8);
  for (let file = 0; file < 10; file++) {
    for (let rank = 0; rank < 10; rank++) {
      ctx.fillStyle = (file + rank) % 2 === 0 ? colors.dark : colors.light;
      ctx.fillRect(margin + file * square, margin + (9 - rank) * square, square, square);
    }
  }
  ctx.strokeStyle = "rgba(0,0,0,0.16)";
  ctx.lineWidth = 2;
  for (let i = 0; i <= 10; i++) {
    ctx.beginPath();
    ctx.moveTo(margin + i * square, margin);
    ctx.lineTo(margin + i * square, size - margin);
    ctx.moveTo(margin, margin + i * square);
    ctx.lineTo(size - margin, margin + i * square);
    ctx.stroke();
  }
  ctx.fillStyle = "#f6e8c8";
  ctx.font = `700 30px ${getComputedStyle(document.documentElement).getPropertyValue("--font-notation") || "sans-serif"}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Coordinates are printed for both players: upright along the white edges
  // and rotated 180 degrees along the black edges.
  const label = (text: string, x: number, y: number, rotated: boolean) => {
    ctx.save();
    if (rotated) {
      ctx.translate(x, y);
      ctx.rotate(Math.PI);
      ctx.fillText(text, 0, 0);
    } else {
      ctx.fillText(text, x, y);
    }
    ctx.restore();
  };
  for (let file = 0; file < 10; file++) {
    const cx = margin + (file + 0.5) * square;
    label(FILES[file], cx, size - margin / 2 + 2, false);
    label(FILES[file], cx, margin / 2 - 2, true);
  }
  for (let rank = 0; rank < 10; rank++) {
    const cy = margin + (9 - rank + 0.5) * square;
    label(String(rank + 1), margin / 2 - 2, cy, false);
    label(String(rank + 1), size - margin / 2 + 2, cy, true);
  }
}

// -------------------------------------------------------------------- helpers

function keyToWorld(key: Key): { x: number; z: number } {
  return { x: key.charCodeAt(0) - 97 - 4.5, z: 4.5 - RANKS.indexOf(key[1]) };
}

function worldToKey(x: number, z: number): Key | undefined {
  const file = Math.floor(x + 5), rank = Math.floor(5 - z);
  return file >= 0 && file < 10 && rank >= 0 && rank < 10 ? (FILES[file] + RANKS[rank]) as Key : undefined;
}

const hex = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];

const WHITE: [number, number, number] = hex("#ead9b0");
const BLACK: [number, number, number] = hex("#38303a");
const SLAB: [number, number, number] = hex("#4a2f1d");
const PLINTH: [number, number, number] = hex("#2e1c11");

const VERT = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec2 aUv;
uniform mat4 uMVP;
uniform mat4 uModel;
uniform mat3 uNormalMat;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  vUv = aUv;
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorld = wp.xyz;
  vNormal = uNormalMat * aNormal;
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
const FRAG = `
precision mediump float;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec2 vUv;
uniform vec4 uColor;
uniform vec3 uEmissive;
uniform float uTextured;
uniform sampler2D uTex;
uniform vec3 uCamPos;
void main() {
  vec4 base = uTextured > 0.5 ? texture2D(uTex, vUv) : uColor;
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 lightDir = normalize(vec3(0.45, 0.85, 0.35));
  float diff = max(dot(n, lightDir), 0.0);
  vec3 viewDir = normalize(uCamPos - vWorld);
  vec3 hv = normalize(viewDir + lightDir);
  float spec = pow(max(dot(n, hv), 0.0), 42.0) * (uTextured > 0.5 ? 0.05 : 0.32);
  vec3 col = base.rgb * (0.44 + 0.6 * diff) + spec + uEmissive;
  gl_FragColor = vec4(col, base.a * uColor.a);
}`;

// ------------------------------------------------------------------ animator

interface Piece3D {
  letter: string;
  color: Color;
  key: Key;
  x: number;
  z: number;
  anim?: { fromX: number; fromZ: number; toX: number; toZ: number; start: number; dur: number };
  pending?: { letter: string; color: Color };
  born: number;
  dyingStart?: number;
}

interface Arrow { from: Key; to: Key; color: [number, number, number, number] }

export function attachBoard3D(
  element: HTMLElement,
  game: BoardView,
  onError: (error: unknown) => void,
  theme: BoardTheme = "gold"
): (() => void) | undefined {
  const canvas = document.createElement("canvas");
  canvas.className = "board3d";
  canvas.setAttribute("aria-label", "3D chessboard");
  const glContext = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
  if (!glContext) return undefined;
  const gl: WebGLRenderingContext = glContext;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(shader));
      return null;
    }
    return shader;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return undefined;
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  gl.useProgram(program);

  const loc = (name: string) => gl.getUniformLocation(program, name);
  const uMVP = loc("uMVP"), uModel = loc("uModel"), uNormalMat = loc("uNormalMat");
  const uColor = loc("uColor"), uEmissive = loc("uEmissive"), uTextured = loc("uTextured"), uCamPos = loc("uCamPos");
  const aPos = gl.getAttribLocation(program, "aPos");
  const aNormal = gl.getAttribLocation(program, "aNormal");
  const aUv = gl.getAttribLocation(program, "aUv");

  interface GLGeom { count: number; pos: WebGLBuffer; nrm: WebGLBuffer; uv: WebGLBuffer }
  const upload = (data: GeomData): GLGeom => {
    const make = (values: number[]) => {
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(values), gl.STATIC_DRAW);
      return buffer;
    };
    return { count: data.pos.length / 3, pos: make(data.pos), nrm: make(data.nrm), uv: make(data.uv) };
  };

  const pieceGeoms = new Map<string, PieceGeom & { bodyGL: GLGeom; accentGL?: GLGeom }>();
  const letterOf = (role: string) => role[0];
  const geomFor = (letter: string) => {
    let cached = pieceGeoms.get(letter);
    if (!cached) {
      const built = pieceGeometry(letter);
      cached = { ...built, bodyGL: upload(built.body), accentGL: built.accent ? upload(built.accent) : undefined };
      pieceGeoms.set(letter, cached);
    }
    return cached;
  };

  // Board top texture.
  const boardCanvas = document.createElement("canvas");
  boardCanvas.width = boardCanvas.height = 1024;
  drawBoardCanvas(boardCanvas, theme);
  const boardTexture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, boardTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, boardCanvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.generateMipmap(gl.TEXTURE_2D);
  const maxAniso = gl.getExtension("EXT_texture_filter_anisotropic");
  if (maxAniso) gl.texParameterf(gl.TEXTURE_2D, maxAniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);

  // Static geometry.
  const boardTopBuilder = new Builder();
  {
    const s = 5.84;
    // Canvas row 0 (rank 10) is texture v=0 without a flip; winding faces up.
    const corners: [Vec3, [number, number]][] = [
      [[-s, 0, -s], [0, 0]], [[s, 0, -s], [1, 0]], [[s, 0, s], [1, 1]], [[-s, 0, s], [0, 1]],
    ];
    const [a, b, c, d] = corners;
    const tris: (typeof corners[number])[][] = [[a, c, b], [a, d, c]];
    for (const tri of tris) {
      for (const [point, uv] of tri) boardTopBuilder.vert(point, [0, 1, 0], uv);
    }
  }
  const boardTop = upload(boardTopBuilder.data());
  const slabBuilder = new Builder();
  slabBuilder.box([0, -0.26, 0], [11.68, 0.48, 11.68]);
  const slab = upload(slabBuilder.data());
  const plinthBuilder = new Builder();
  plinthBuilder.box([0, -0.56, 0], [12.3, 0.16, 12.3]);
  const plinth = upload(plinthBuilder.data());
  const squareBuilder = new Builder();
  squareBuilder.quad([-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 0, -0.5], [-0.5, 0, -0.5]);
  const squareGeom = upload(squareBuilder.data());
  const discBuilder = new Builder();
  discBuilder.disc(1);
  const discGeom = upload(discBuilder.data());
  const ringBuilder = new Builder();
  ringBuilder.ring(0.72, 1);
  const ringGeom = upload(ringBuilder.data());
  const arrowBuilder = new Builder();
  arrowBuilder.box([-0.1, 0, 0], [0.74, 0.05, 0.17]);
  arrowBuilder.lathe([[0.001, 0], [0.19, 0], [0.19, 0.03], [0.001, 0.27]], 18,
    multiply(translation(0.27, 0, 0), rotationZ(-Math.PI / 2)));
  const arrowGeom = upload(arrowBuilder.data());

  element.replaceChildren(canvas);
  canvas.style.touchAction = "none";

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const animMs = reducedMotion ? 0 : 240;

  let detached = false;
  let pieces = new Map<Key, Piece3D>();
  let dying: Piece3D[] = [];
  let selected: Key | undefined;
  let hoverKey: Key | undefined;
  let dragged: Piece3D | undefined;
  let arrows: Arrow[] = [];
  let checkKey: Key | undefined;
  let renderedFen = game.fen;
  let renderedOrientation = game.bottomColor;
  let previousMoveCount = game.moves.length;
  let wasPlaying = game.isPlaying;
  let firstSync = true;

  const baseAzimuth = () => (game.bottomColor === "black" ? Math.PI : 0);
  let azimuth = baseAzimuth();
  let targetAzimuth = azimuth;
  let elevation = DEFAULT_ELEVATION;
  let distance = DEFAULT_DISTANCE;
  let targetDistance = distance;
  let camTarget: Vec3 = [...DEFAULT_TARGET];
  let userZoomed = false;
  const FOV = 0.7;

  /** Distance at which the whole board fits the current canvas aspect. */
  function fitDistance(aspect: number): number {
    const tan = Math.tan(FOV / 2);
    return clamp(Math.max(6.4 / tan, 6.4 / (tan * Math.max(0.2, aspect))), MIN_DISTANCE, MAX_DISTANCE);
  }

  function panBy(dx: number, dy: number) {
    const cam = frame();
    const rect = canvas.getBoundingClientRect();
    const worldPerPixel = (2 * distance * Math.tan(FOV / 2)) / Math.max(1, rect.height);
    const right = normalize([cam.right[0], 0, cam.right[2]]);
    const forwardGround = normalize([cam.forward[0], 0, cam.forward[2]]);
    camTarget = [
      clamp(camTarget[0] + (right[0] * dx - forwardGround[0] * dy) * worldPerPixel, -9, 9),
      camTarget[1],
      clamp(camTarget[2] + (right[2] * dx - forwardGround[2] * dy) * worldPerPixel, -9, 9),
    ];
  }

  function resetCamera() {
    targetAzimuth = baseAzimuth();
    elevation = DEFAULT_ELEVATION;
    camTarget = [...DEFAULT_TARGET];
    userZoomed = false;
    const rect = canvas.getBoundingClientRect();
    targetDistance = rect.width && rect.height ? fitDistance(rect.width / rect.height) : DEFAULT_DISTANCE;
  }

  const posAt = (mesh: Piece3D, now: number): { x: number; z: number; lift: number } => {
    if (!mesh.anim) return { x: mesh.x, z: mesh.z, lift: 0 };
    const t = mesh.anim.dur === 0 ? 1 : clamp((now - mesh.anim.start) / mesh.anim.dur, 0, 1);
    const eased = t * t * (3 - 2 * t);
    return {
      x: lerp(mesh.anim.fromX, mesh.anim.toX, eased),
      z: lerp(mesh.anim.fromZ, mesh.anim.toZ, eased),
      lift: Math.sin(t * Math.PI) * 0.32,
    };
  };

  const startAnim = (mesh: Piece3D, toKey: Key, now = performance.now()) => {
    const from = posAt(mesh, now);
    const to = keyToWorld(toKey);
    const dist = Math.hypot(to.x - from.x, to.z - from.z);
    if (dist < 0.01 || animMs === 0) {
      mesh.x = to.x; mesh.z = to.z; mesh.anim = undefined;
      if (mesh.pending) { mesh.letter = mesh.pending.letter; mesh.color = mesh.pending.color; mesh.pending = undefined; }
      return;
    }
    mesh.anim = { fromX: from.x, fromZ: from.z, toX: to.x, toZ: to.z, start: now, dur: animMs };
  };

  const kill = (mesh: Piece3D, now = performance.now()) => {
    if (mesh.dyingStart === undefined) {
      mesh.dyingStart = now;
      dying.push(mesh);
    }
  };

  function syncPieces(next: Map<Key, Piece>, lastMove: { from: Key; to: Key } | undefined) {
    const now = performance.now();
    const result = new Map<Key, Piece3D>();
    const matched = new Set<Piece3D>();
    // Retained pieces, with a snap-back if a previous optimistic move failed.
    for (const [key, piece] of next) {
      const old = pieces.get(key);
      if (old && old.letter === piece.role[0] && old.color === piece.color && !old.pending) {
        result.set(key, old);
        matched.add(old);
        if (!old.anim && old !== dragged) {
          const w = keyToWorld(key);
          if (Math.hypot(old.x - w.x, old.z - w.z) > 0.02) startAnim(old, key, now);
        }
      }
    }
    const assign = (mesh: Piece3D, key: Key, piece: Piece) => {
      matched.add(mesh);
      result.set(key, mesh);
      mesh.key = key;
      if (mesh.letter !== piece.role[0] || mesh.color !== piece.color) {
        mesh.pending = { letter: piece.role[0], color: piece.color };
      }
      startAnim(mesh, key, now);
    };
    if (lastMove) {
      const mover = pieces.get(lastMove.from);
      const captured = pieces.get(lastMove.to);
      const destPiece = next.get(lastMove.to);
      if (mover && destPiece && !matched.has(mover) && !result.has(lastMove.to)) {
        if (captured && captured !== mover && !matched.has(captured)) kill(captured, now);
        assign(mover, lastMove.to, destPiece);
      }
    }
    for (const [key, piece] of next) {
      if (result.has(key)) continue;
      const to = keyToWorld(key);
      let best: Piece3D | undefined;
      let bestDist = Infinity;
      for (const [oldKey, old] of pieces) {
        if (matched.has(old) || old.dyingStart !== undefined) continue;
        if (old.letter !== piece.role[0] || old.color !== piece.color) continue;
        const pos = posAt(old, now);
        const dist = Math.hypot(pos.x - to.x, pos.z - to.z);
        if (dist < bestDist) { bestDist = dist; best = old; }
      }
      if (best) {
        assign(best, key, piece);
      } else {
        const mesh: Piece3D = {
          letter: piece.role[0], color: piece.color, key,
          x: to.x, z: to.z, born: firstSync ? -1e9 : now,
        };
        result.set(key, mesh);
        matched.add(mesh);
      }
    }
    for (const old of pieces.values()) {
      if (!matched.has(old) && old.dyingStart === undefined) kill(old, now);
    }
    pieces = result;
  }

  function attemptMove(from: Key, to: Key) {
    const mesh = pieces.get(from);
    Promise.resolve(game.move(from, to)).then(
      (moved) => { if (!moved && mesh) startAnim(mesh, from); },
      (error) => { if (mesh) startAnim(mesh, from); onError(error); }
    );
  }

  function sync(force = false) {
    if (detached) return;
    const fenChanged = force || renderedFen !== game.fen;
    const lastMove = game.moves[game.currentMove ?? game.moves.length - 1];
    if (wasPlaying && game.moves.length > previousMoveCount && lastMove) {
      playMoveSound(lastMove.captured);
    }
    previousMoveCount = game.moves.length;
    wasPlaying = game.isPlaying;
    renderedFen = game.fen;

    if (game.bottomColor !== renderedOrientation) {
      renderedOrientation = game.bottomColor;
      targetAzimuth = baseAzimuth();
    }

    if (fenChanged) {
      let parsed = new Map<Key, Piece>();
      try {
        parsed = read(game.fen?.pieces ?? "10/10/10/10/10/10/10/10/10/10", boardDimensions).pieces;
      } catch (error) {
        console.error(error);
      }
      syncPieces(parsed, lastMove ? { from: lastMove.from, to: lastMove.to } : undefined);
      checkKey = undefined;
      if (game.check) {
        for (const [key, piece] of parsed) {
          if (piece.role === "k-piece" && piece.color === game.check) { checkKey = key; break; }
        }
      }
    }

    if (!game.canMove) selected = undefined;
    else if (selected && !game.destinations?.[selected]?.length) selected = undefined;

    arrows = [];
    const reviewing = game.isPlaying ? undefined : game.currentMove;
    if (game.hint) arrows.push({ from: game.hint.from, to: game.hint.to, color: [0.16, 0.55, 0.24, 0.85] });
    else if (game.moveChoices) {
      for (const from of game.moveChoices.sources) {
        arrows.push({ from, to: game.moveChoices.target, color: [0.2, 0.4, 0.9, 0.85] });
      }
    } else if (reviewing !== undefined && lastMove) {
      arrows.push({ from: lastMove.from, to: lastMove.to, color: [0.2, 0.4, 0.9, 0.85] });
    }
    firstSync = false;
  }

  const unsubscribe = game.subscribe(() => sync());

  // ---------------------------------------------------------------- picking

  const frame = () => cameraFrame(azimuth, elevation, distance, camTarget);

  function rayAt(clientX: number, clientY: number): { origin: Vec3; dir: Vec3 } | undefined {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return undefined;
    const cam = frame();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    const tan = Math.tan(FOV / 2);
    const aspect = rect.width / rect.height;
    const dir = normalize([
      cam.forward[0] + cam.right[0] * ndcX * tan * aspect + cam.up[0] * ndcY * tan,
      cam.forward[1] + cam.right[1] * ndcX * tan * aspect + cam.up[1] * ndcY * tan,
      cam.forward[2] + cam.right[2] * ndcX * tan * aspect + cam.up[2] * ndcY * tan,
    ]);
    return { origin: cam.eye, dir };
  }

  function planeHit(ray: { origin: Vec3; dir: Vec3 }, y: number): number | undefined {
    if (Math.abs(ray.dir[1]) < 1e-9) return undefined;
    const t = (y - ray.origin[1]) / ray.dir[1];
    return t > 0 ? t : undefined;
  }

  function cylinderHit(ray: { origin: Vec3; dir: Vec3 }, mesh: Piece3D, now: number): number | undefined {
    const pos = posAt(mesh, now);
    const radius = 0.36;
    const height = geomFor(mesh.letter).height;
    const ox = ray.origin[0] - pos.x, oz = ray.origin[2] - pos.z;
    const dx = ray.dir[0], dz = ray.dir[2];
    const a = dx * dx + dz * dz;
    let best: number | undefined;
    if (a > 1e-12) {
      const b = 2 * (ox * dx + oz * dz);
      const c = ox * ox + oz * oz - radius * radius;
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const t = (-b - Math.sqrt(disc)) / (2 * a);
        if (t > 0) {
          const y = ray.origin[1] + t * ray.dir[1];
          if (y >= 0 && y <= height) best = t;
        }
      }
    }
    const topT = planeHit(ray, height);
    if (topT !== undefined) {
      const x = ray.origin[0] + topT * ray.dir[0] - pos.x;
      const z = ray.origin[2] + topT * ray.dir[2] - pos.z;
      if (x * x + z * z <= radius * radius && (best === undefined || topT < best)) best = topT;
    }
    return best;
  }

  function pick(clientX: number, clientY: number): { key: Key | undefined; mesh?: Piece3D; ray?: { origin: Vec3; dir: Vec3 } } {
    const ray = rayAt(clientX, clientY);
    if (!ray) return { key: undefined };
    const now = performance.now();
    const planeT = planeHit(ray, 0);
    let bestMesh: Piece3D | undefined;
    let bestT = Infinity;
    for (const mesh of pieces.values()) {
      if (mesh.dyingStart !== undefined) continue;
      const t = cylinderHit(ray, mesh, now);
      if (t !== undefined && t < bestT) { bestT = t; bestMesh = mesh; }
    }
    if (bestMesh && (planeT === undefined || bestT < planeT)) return { key: bestMesh.key, mesh: bestMesh, ray };
    const t = planeT;
    if (t === undefined) return { key: undefined, ray };
    const key = worldToKey(ray.origin[0] + t * ray.dir[0], ray.origin[2] + t * ray.dir[2]);
    return { key, mesh: key ? pieces.get(key) : undefined, ray };
  }

  function handleClick(key: Key | undefined) {
    if (!key) { selected = undefined; return; }
    if (game.moveChoices) {
      if (game.chooseSquare) {
        Promise.resolve(game.chooseSquare(key)).then(undefined, onError);
        return;
      }
      if (game.moveChoices.sources.includes(key)) {
        const target = game.moveChoices.target;
        attemptMove(key, target);
        return;
      }
    }
    const dests = game.canMove ? game.destinations : undefined;
    if (selected && dests?.[selected]?.includes(key)) {
      const from = selected;
      selected = undefined;
      attemptMove(from, key);
      return;
    }
    const mesh = pieces.get(key);
    if (mesh && dests?.[mesh.key]?.length) {
      if (selected !== mesh.key) playSelectSound({ role: `${mesh.letter}-piece`, color: mesh.color } as Piece);
      selected = mesh.key;
      return;
    }
    selected = undefined;
  }

  // ---------------------------------------------------------------- pointers

  interface PointerState {
    x: number; y: number; startX: number; startY: number;
    mode: "pending" | "drag" | "orbit" | "pan";
    mesh?: Piece3D;
  }
  const pointers = new Map<number, PointerState>();
  let pinchDistance = 0;
  let pinchMid: { x: number; y: number } | undefined;

  const snapBack = (mesh: Piece3D) => startAnim(mesh, mesh.key);

  canvas.addEventListener("pointerdown", (event) => {
    try { canvas.setPointerCapture(event.pointerId); } catch { /* synthetic or already released */ }
    const picked = pick(event.clientX, event.clientY);
    const mesh = picked.mesh;
    const movable = !!(mesh && game.canMove && game.destinations?.[mesh.key]?.length);
    const panGesture = event.button === 2 || event.button === 1 || event.shiftKey;
    pointers.set(event.pointerId, {
      x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
      mode: panGesture ? "pan" : "pending",
      mesh: movable ? mesh : undefined,
    });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
      pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (dragged) { snapBack(dragged); dragged = undefined; }
      for (const state of pointers.values()) state.mode = "orbit";
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    const state = pointers.get(event.pointerId);
    if (!state) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    state.x = event.clientX;
    state.y = event.clientY;
    if (pointers.size === 2 && pinchDistance > 0) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      targetDistance = clamp(targetDistance * (pinchDistance / Math.max(1, dist)), MIN_DISTANCE, MAX_DISTANCE);
      userZoomed = true;
      pinchDistance = dist;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pinchMid) panBy(mid.x - pinchMid.x, mid.y - pinchMid.y);
      pinchMid = mid;
      return;
    }
    if (state.mode === "pending") {
      if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 7) return;
      state.mode = event.shiftKey ? "pan" : state.mesh ? "drag" : "orbit";
      if (state.mode === "drag" && state.mesh) {
        dragged = state.mesh;
        dragged.anim = undefined;
        if (selected !== dragged.key) {
          playSelectSound({ role: `${dragged.letter}-piece`, color: dragged.color } as Piece);
        }
        selected = dragged.key;
      }
    }
    if (state.mode === "orbit") {
      targetAzimuth -= dx * 0.0055;
      azimuth = targetAzimuth;
      elevation = clamp(elevation - dy * 0.0055, 0.35, 1.35);
    } else if (state.mode === "pan") {
      panBy(dx, dy);
    } else if (state.mode === "drag" && state.mesh) {
      const ray = rayAt(event.clientX, event.clientY);
      const t = ray ? planeHit(ray, 0.45) : undefined;
      if (ray && t !== undefined) {
        state.mesh.x = clamp(ray.origin[0] + t * ray.dir[0], -5.45, 5.45);
        state.mesh.z = clamp(ray.origin[2] + t * ray.dir[2], -5.45, 5.45);
      }
      const picked = pick(event.clientX, event.clientY);
      hoverKey = picked.key;
    }
  });

  const endPointer = (event: PointerEvent) => {
    const state = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    if (pinchDistance) pinchDistance = 0;
    if (pointers.size < 2) pinchMid = undefined;
    if (!state) return;
    if (state.mode === "pending") {
      handleClick(pick(event.clientX, event.clientY).key);
    } else if (state.mode === "drag" && state.mesh) {
      const mesh = state.mesh;
      if (dragged === mesh) dragged = undefined;
      const ray = rayAt(event.clientX, event.clientY);
      const t = ray ? planeHit(ray, 0) : undefined;
      const dest = ray && t !== undefined
        ? worldToKey(ray.origin[0] + t * ray.dir[0], ray.origin[2] + t * ray.dir[2])
        : hoverKey;
      hoverKey = undefined;
      if (dest && dest !== mesh.key && game.destinations?.[mesh.key]?.includes(dest)) {
        selected = undefined;
        attemptMove(mesh.key, dest);
      } else {
        snapBack(mesh);
      }
    }
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    targetDistance = clamp(targetDistance * Math.exp(event.deltaY * 0.0012), MIN_DISTANCE, MAX_DISTANCE);
    userZoomed = true;
  }, { passive: false });
  canvas.addEventListener("dblclick", resetCamera);
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  // -------------------------------------------------------------------- draw

  let viewProj: Mat4 = identity();
  let canvasWidth = 0;
  let canvasHeight = 0;

  function drawGeom(geom: GLGeom, model: Mat4, color: [number, number, number, number], emissive: Vec3 = [0, 0, 0], textured = false) {
    gl.bindBuffer(gl.ARRAY_BUFFER, geom.pos);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, geom.nrm);
    gl.enableVertexAttribArray(aNormal);
    gl.vertexAttribPointer(aNormal, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, geom.uv);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
    gl.uniformMatrix4fv(uMVP, false, multiply(viewProj, model));
    gl.uniformMatrix4fv(uModel, false, model);
    gl.uniformMatrix3fv(uNormalMat, false, normalMatrix(model));
    gl.uniform4f(uColor, color[0], color[1], color[2], color[3]);
    gl.uniform3f(uEmissive, emissive[0], emissive[1], emissive[2]);
    gl.uniform1f(uTextured, textured ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, geom.count);
  }

  function draw(now: number) {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // Board slab and textured top (opaque).
    gl.depthMask(true);
    drawGeom(slab, identity(), [...SLAB, 1]);
    drawGeom(plinth, identity(), [...PLINTH, 1]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, boardTexture);
    drawGeom(boardTop, identity(), [1, 1, 1, 1], [0, 0, 0], true);

    gl.depthMask(false);
    const lastMove = game.moves[game.currentMove ?? game.moves.length - 1];
    // Blob shadows.
    for (const mesh of pieces.values()) {
      const pos = posAt(mesh, now);
      const liftFade = clamp(1 - pos.lift * 0.9, 0.45, 1);
      drawGeom(discGeom,
        multiply(translation(pos.x, 0.006, pos.z), scaling(0.36, 1, 0.36)),
        [0, 0, 0, 0.28 * liftFade]);
    }
    // Last-move wash.
    if (lastMove) {
      for (const key of [lastMove.from, lastMove.to]) {
        const w = keyToWorld(key);
        drawGeom(squareGeom, translation(w.x, 0.01, w.z), [0.98, 0.8, 0.33, 0.38]);
      }
    }
    if (checkKey) {
      const w = keyToWorld(checkKey);
      drawGeom(discGeom, multiply(translation(w.x, 0.014, w.z), scaling(0.44, 1, 0.44)), [0.85, 0.12, 0.1, 0.55]);
    }
    if (selected) {
      const w = keyToWorld(selected);
      drawGeom(squareGeom, translation(w.x, 0.016, w.z), [0.15, 0.45, 0.25, 0.45]);
      const dests = game.destinations?.[selected] ?? [];
      const occupied = new Set(pieces.keys());
      for (const dest of dests) {
        const d = keyToWorld(dest);
        if (occupied.has(dest)) {
          drawGeom(ringGeom, multiply(translation(d.x, 0.02, d.z), scaling(0.42, 1, 0.42)), [0.75, 0.15, 0.12, 0.8]);
        } else {
          drawGeom(discGeom, multiply(translation(d.x, 0.02, d.z), scaling(0.17, 1, 0.17)), [0.12, 0.4, 0.2, 0.75]);
        }
      }
    }
    if (hoverKey && dragged && game.destinations?.[dragged.key]?.includes(hoverKey)) {
      const w = keyToWorld(hoverKey);
      drawGeom(squareGeom, translation(w.x, 0.024, w.z), [0.95, 0.85, 0.3, 0.5]);
    }
    // Arrows lie on the board plane.
    for (const arrow of arrows) {
      const from = keyToWorld(arrow.from), to = keyToWorld(arrow.to);
      const dx = to.x - from.x, dz = to.z - from.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const ux = dx / len, uz = dz / len;
      const startX = from.x + ux * 0.2, startZ = from.z + uz * 0.2;
      const drawLen = Math.max(0.15, len - 0.42);
      const midX = startX + (ux * drawLen) / 2, midZ = startZ + (uz * drawLen) / 2;
      const model = multiply(
        translation(midX, 0.045, midZ),
        multiply(rotationY(Math.atan2(-uz, ux)), scaling(drawLen, 1, 1))
      );
      drawGeom(arrowGeom, model, arrow.color);
    }

    // Pieces (opaque, depth-tested).
    gl.depthMask(true);
    const drawPiece = (mesh: Piece3D) => {
      const pos = posAt(mesh, now);
      let lift = pos.lift;
      let scale = 1;
      let emissive: Vec3 = [0, 0, 0];
      if (mesh === dragged) lift += 0.4;
      else if (mesh.key === selected && !mesh.anim) lift += 0.07;
      if (mesh.key === checkKey && !mesh.anim) emissive = [0.22, 0.02, 0.02];
      const age = now - mesh.born;
      if (age >= 0 && age < 190 && !reducedMotion) scale *= 0.85 + 0.15 * (age / 190);
      if (mesh.dyingStart !== undefined) {
        const t = clamp((now - mesh.dyingStart) / 190, 0, 1);
        scale *= 1 - t * 0.75;
        lift -= t * 0.12;
      }
      // Knights face the board centre so their profile reads from either side.
      const facing = mesh.letter === "n"
        ? (mesh.key.charCodeAt(0) - 97 < 5 ? -Math.PI / 2 : Math.PI / 2)
        : mesh.color === "white" ? 0 : Math.PI;
      const model = multiply(
        translation(pos.x, lift, pos.z),
        multiply(rotationY(facing), scaling(0.84 * scale, scale, 0.84 * scale))
      );
      const base = mesh.color === "white" ? WHITE : BLACK;
      const geom = geomFor(mesh.letter);
      drawGeom(geom.bodyGL, model, [...base, 1], emissive);
      if (geom.accentGL) {
        const dark: [number, number, number] = [base[0] * 0.45, base[1] * 0.45, base[2] * 0.45];
        drawGeom(geom.accentGL, model, [...dark, 1], emissive);
      }
    };
    for (const mesh of pieces.values()) drawPiece(mesh);
    for (const mesh of dying) drawPiece(mesh);
  }

  function resize() {
    const rect = element.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      if (!userZoomed && rect.width && rect.height) {
        targetDistance = fitDistance(rect.width / rect.height);
        distance = targetDistance;
      }
    }
    canvasWidth = width;
    canvasHeight = height;
  }

  let raf = 0;
  const loop = () => {
    if (detached) return;
    resize();
    azimuth += (targetAzimuth - azimuth) * 0.14;
    distance += (targetDistance - distance) * 0.18;
    const cam = frame();
    const aspect = canvasHeight / Math.max(1, canvasWidth);
    viewProj = multiply(perspective(FOV, 1 / Math.max(0.01, aspect), 0.1, 100), cam.view);
    const now = performance.now();
    // Finalise finished animations and expirations.
    for (const mesh of [...pieces.values(), ...dying]) {
      if (mesh.anim && now >= mesh.anim.start + mesh.anim.dur) {
        mesh.x = mesh.anim.toX;
        mesh.z = mesh.anim.toZ;
        mesh.anim = undefined;
        if (mesh.pending) { mesh.letter = mesh.pending.letter; mesh.color = mesh.pending.color; mesh.pending = undefined; }
      }
    }
    dying = dying.filter((mesh) => now - (mesh.dyingStart ?? 0) < 200);
    gl.uniform3f(uCamPos, cam.eye[0], cam.eye[1], cam.eye[2]);
    draw(now);
    raf = requestAnimationFrame(loop);
  };

  sync(true);
  resize();
  raf = requestAnimationFrame(loop);

  return () => {
    detached = true;
    cancelAnimationFrame(raf);
    unsubscribe();
    canvas.remove();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
}
