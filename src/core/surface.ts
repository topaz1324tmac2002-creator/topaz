/**
 * 밴드 바깥면 질감 — 외부 파일 없이 코드로 만드는 노멀·러프니스 맵.
 *
 * 실무 도감(IMG_2456)의 마감 9종을 그대로 옮겼습니다:
 *   유광 · 무광 · 해머드 · 새틴 · 스톤 · 다이아몬드 더스팅 · 다이아몬드 컷 · 플로렌틴 · 아이스
 *
 * · 모든 필드는 네 축 모두에서 주기적(periodic)이라 텍스처가 이음매 없이 반복됩니다.
 * · 결과는 순수 배열(Uint8Array/Float32Array)이라 브라우저·Node 어디서나 같은 값이 나옵니다.
 *   (브라우저에서는 THREE.DataTexture 로 감싸고, 검증 스크립트는 같은 배열을 직접 읽습니다.)
 * · uv 는 밴드 표면 위 거리(mm) 기준입니다(ring.buildTubeGeometry 참고).
 */
import type { SurfaceTextureId } from './types'
import { surfaceTexture } from './catalog'

/* ── 결정적 난수 · 격자 노이즈 ─────────────────────────────── */

function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 4294967296
  }
}

const smooth = (t: number): number => t * t * (3 - 2 * t)

interface Lattice {
  period: number
  v: Float32Array
}

function makeLattice(period: number, rng: () => number): Lattice {
  const v = new Float32Array(period * period)
  for (let i = 0; i < v.length; i++) v[i] = rng()
  return { period, v }
}

/** 주기 격자 위 값을 부드럽게 보간해 읽습니다. x·y 는 격자 단위(0~period). */
function sampleLattice(l: Lattice, x: number, y: number): number {
  const p = l.period
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const tx = smooth(x - xi)
  const ty = smooth(y - yi)
  const x0 = ((xi % p) + p) % p
  const x1 = (x0 + 1) % p
  const y0 = ((yi % p) + p) % p
  const y1 = (y0 + 1) % p
  const a = l.v[y0 * p + x0]
  const b = l.v[y0 * p + x1]
  const c = l.v[y1 * p + x0]
  const d = l.v[y1 * p + x1]
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
}

/** 옥타브 합성 — 큰 결 + 잔 결. u,v 는 0~1 정규화 텍스처 좌표 */
function fbm(lattices: Lattice[], u: number, v: number): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  for (const l of lattices) {
    sum += amp * sampleLattice(l, u * l.period, v * l.period)
    norm += amp
    amp *= 0.5
  }
  return sum / (norm || 1)
}

/* ── 보로노이(주기) — 해머드·아이스·더스팅의 결정/오목면 ───── */

interface VoronoiField {
  cells: number
  cx: Float32Array
  cy: Float32Array
  rad: Float32Array
  /** 면마다의 기울기(패싯) */
  nx: Float32Array
  ny: Float32Array
}

function makeVoronoi(cells: number, jitter: number, rng: () => number, tilt: number): VoronoiField {
  const n = cells * cells
  const cx = new Float32Array(n)
  const cy = new Float32Array(n)
  const rad = new Float32Array(n)
  const nx = new Float32Array(n)
  const ny = new Float32Array(n)
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const k = j * cells + i
      cx[k] = i + 0.5 + (rng() - 0.5) * jitter
      cy[k] = j + 0.5 + (rng() - 0.5) * jitter
      rad[k] = 0.72 + rng() * 0.5
      const ang = rng() * Math.PI * 2
      const mag = (0.35 + rng() * 0.65) * tilt
      nx[k] = Math.cos(ang) * mag
      ny[k] = Math.sin(ang) * mag
    }
  }
  return { cells, cx, cy, rad, nx, ny }
}

interface VoronoiHit {
  /** 가장 가까운 중심까지 거리(격자 단위) */
  d: number
  id: number
  /** 그 면의 경계까지 거리(격자 단위) */
  edge: number
}

/** (u,v) 0~1 → 주기 보로노이 조회. edge 는 F2−F1(면 경계까지의 여유) */
function voronoiAt(f: VoronoiField, u: number, v: number): VoronoiHit {
  const c = f.cells
  const x = u * c
  const y = v * c
  const ci = Math.floor(x)
  const cj = Math.floor(y)
  let d1 = Infinity
  let d2 = Infinity
  let id = 0
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const ii = ((ci + di) % c + c) % c
      const jj = ((cj + dj) % c + c) % c
      const k = jj * c + ii
      const dx = f.cx[k] + (ci + di - ((ci + di) % c + c) % c) - x
      const dy = f.cy[k] + (cj + dj - ((cj + dj) % c + c) % c) - y
      const d = Math.hypot(dx, dy)
      if (d < d1) {
        d2 = d1
        d1 = d
        id = k
      } else if (d < d2) {
        d2 = d
      }
    }
  }
  return { d: d1, id, edge: Math.max(0, d2 - d1) }
}

/* ── 질감 생성 ─────────────────────────────────────────────── */

export interface SurfaceMaps {
  id: SurfaceTextureId
  size: number
  /** 노멀맵 — RGB 3바이트/텍셀, 접선공간 (+Z = 표면 바깥) */
  normal: Uint8Array
  /** 러프니스 — 1바이트/텍셀 (0~255 → 0~1) */
  roughness: Uint8Array
  /** 높이 필드 (−1~1) — 프리뷰 셰이딩·검증용 */
  height: Float32Array
  /** 맵을 쓰지 않는 매끈한 마감(유광)인지 */
  smooth: boolean
  stats: {
    /** 노멀 x·y 편차(0 = 완전히 평평) */
    normalVariance: number
    /** 러프니스 평균(0~1) */
    roughnessMean: number
    heightMean: number
    heightRange: number
  }
}

interface FieldResult {
  height: Float32Array
  /** 패싯 면(있으면 높이 미분 대신 이 값을 씁니다) */
  facetNx?: Float32Array
  facetNy?: Float32Array
  roughness: Uint8Array
}

function buildField(id: SurfaceTextureId, size: number): FieldResult {
  const n = size * size
  const height = new Float32Array(n)
  const roughness = new Uint8Array(n)
  const tex = surfaceTexture(id)
  const rng = makeRng(hashId(id))
  const lattices = [8, 16, 32, 64, 128, 256].map((p) => makeLattice(p, rng))
  const coat = (r: number, spread: number, noise: number): number => {
    const v = Math.min(1, Math.max(0, r + (noise - 0.5) * spread))
    return Math.round(v * 255)
  }

  switch (id) {
    case 'polish':
      height.fill(0)
      roughness.fill(Math.round(tex.roughness * 255))
      return { height, roughness }

    case 'matte': {
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const h = 0.6 * (fbm(lattices.slice(1, 5), u, v) - 0.5) + 0.25 * (sampleLattice(lattices[5], u * 256, v * 256) - 0.5)
          const k = y * size + x
          height[k] = h
          roughness[k] = coat(tex.roughness, 0.16, sampleLattice(lattices[2], u * 32, v * 32))
        }
      }
      break
    }

    case 'hammered': {
      // 망치 자국 — 세포마다 다른 기울기로 두드려 편 평평한 패싯.
      // (실제 해머드 마감은 둥근 돌기가 아니라 납작한 면이 어긋나 겹칩니다.)
      const f = makeVoronoi(9, 0.95, rng, 0.3)
      const facetNx = new Float32Array(n)
      const facetNy = new Float32Array(n)
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const hit = voronoiAt(f, u, v)
          const k = y * size + x
          const wobble = (fbm(lattices.slice(4, 5), u, v) - 0.5) * 0.12
          facetNx[k] = f.nx[hit.id] + wobble
          facetNy[k] = f.ny[hit.id] + wobble
          const t = Math.min(1, hit.d / Math.max(0.2, f.rad[hit.id] * 0.8))
          height[k] = 0.35 - Math.pow(t, 2) * 0.2 + (fbm(lattices.slice(5, 6), u, v) - 0.5) * 0.05
          roughness[k] = coat(tex.roughness * (0.7 + 0.7 * (1 - t)), 0.12, fbm(lattices.slice(2, 4), u, v))
        }
      }
      return { height, facetNx, facetNy, roughness }
    }

    case 'satin': {
      // 둘레 방향(u)으로 길게 늘어선 브러시 결 — v 방향으로만 촘촘합니다.
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const streak = sampleLattice(lattices[5], u * 24, v * 340)
          const streak2 = sampleLattice(lattices[4], u * 40, v * 150)
          const k = y * size + x
          height[k] = (streak - 0.5) * 0.9 + (streak2 - 0.5) * 0.35
          roughness[k] = coat(tex.roughness * (0.8 + 0.45 * streak), 0.1, streak2)
        }
      }
      break
    }

    case 'stone': {
      // 표면석 알갱이 — 촘촘한 결정 + 거친 잔결
      const f = makeVoronoi(26, 0.9, rng, 0.5)
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const hit = voronoiAt(f, u, v)
          const grain = Math.min(1, hit.d / 0.6)
          const k = y * size + x
          height[k] =
            (grain - 0.55) * 0.55 +
            (fbm(lattices.slice(3, 6), u, v) - 0.5) * 0.85 +
            (sampleLattice(lattices[5], u * 300, v * 300) - 0.5) * 0.25
          roughness[k] = coat(tex.roughness, 0.22, sampleLattice(lattices[2], u * 48, v * 48))
        }
      }
      break
    }

    case 'diamondDust': {
      // 다이아몬드 가루 — 아주 작은 패싯이 촘촘히 박혀 방향마다 반짝입니다.
      const f = makeVoronoi(64, 1, rng, 0.62)
      const facetNx = new Float32Array(n)
      const facetNy = new Float32Array(n)
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const hit = voronoiAt(f, u, v)
          const k = y * size + x
          const jitter = sampleLattice(lattices[4], u * 64, v * 64) - 0.5
          facetNx[k] = f.nx[hit.id] * 1.2 + jitter * 0.5
          facetNy[k] = f.ny[hit.id] * 1.2 + jitter * 0.5
          height[k] = Math.min(1, hit.edge / 0.35) * 0.35
          // 가루 알갱이 사이로 금속이 비치는 부분은 조금 거칠게 남깁니다.
          roughness[k] = coat(tex.roughness + (1 - Math.min(1, hit.edge / 0.5)) * 0.22, 0.08, sampleLattice(lattices[5], u * 128, v * 128))
        }
      }
      return { height, facetNx, facetNy, roughness }
    }

    case 'diamondCut': {
      // 다이아몬드 컷 — 마름모 격자로 깎아낸 큰 패싯. 높이를 쐐기형으로 두어
      // 패싯마다 기울기가 뚜렷하고 경계는 칼날처럼 날카롭습니다.
      const cols = 6
      const rows = 4
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const k = y * size + x
          const a = tri(u * cols + v * rows * 0.62)
          const b = tri(u * cols - v * rows * 0.62)
          height[k] = (Math.min(a, b) - 0.55) * 1.0
          roughness[k] = coat(tex.roughness * (0.9 + 0.5 * Math.max(a, b)), 0.1, sampleLattice(lattices[3], u * 24, v * 24))
        }
      }
      break
    }

    case 'florentine': {
      // 플로렌스 조각 — 가는 사선 두 방향이 교차하며 다이아몬드 격자를 만듭니다.
      const lines = 16
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const k = y * size + x
          const a = tri(u * lines + v * lines * 0.55)
          const b = tri(u * lines - v * lines * 0.55)
          const ridge = Math.min(a, b)
          height[k] = -Math.pow(1 - ridge, 2.2) * 0.85
          roughness[k] = coat(tex.roughness * (0.85 + 0.4 * (1 - ridge)), 0.1, sampleLattice(lattices[2], u * 32, v * 32))
        }
      }
      break
    }

    case 'ice': {
      // 얼음 결정 — 크고 각진 면이 무작위로 어긋나고, 면 경계는 칼날처럼 날카롭습니다.
      const f = makeVoronoi(16, 1, rng, 0.42)
      const facetNx = new Float32Array(n)
      const facetNy = new Float32Array(n)
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const hit = voronoiAt(f, u, v)
          const k = y * size + x
          facetNx[k] = f.nx[hit.id]
          facetNy[k] = f.ny[hit.id]
          height[k] = Math.min(1, hit.edge / 0.5) * 0.5
          roughness[k] = coat(tex.roughness * (0.7 + 0.6 * (0.5 + 0.5 * f.nx[hit.id])), 0.1, sampleLattice(lattices[3], u * 20, v * 20))
        }
      }
      return { height, facetNx, facetNy, roughness }
    }

    default:
      height.fill(0)
      roughness.fill(Math.round(tex.roughness * 255))
  }
  return { height, roughness }
}

/** 0..1 삼각파 — 능선 하나가 1, 골이 0 */
function tri(t: number): number {
  const f = t - Math.floor(t)
  return f < 0.5 ? f * 2 : 2 - f * 2
}

function hashId(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/* ── 공개 API ─────────────────────────────────────────────── */

const cache = new Map<string, SurfaceMaps>()

/** 질감 하나의 노멀·러프니스 맵 (결정적 — 같은 id·size 는 같은 배열) */
export function buildSurfaceMaps(id: SurfaceTextureId, size = 512): SurfaceMaps {
  const key = `${id}:${size}`
  const hit = cache.get(key)
  if (hit) return hit
  const tex = surfaceTexture(id)
  const smoothFinish = tex.smooth === true
  const field = buildField(id, size)
  const n = size * size
  const normal = new Uint8Array(n * 3)
  const height = field.height
  const slopeK = (tex.heightMm / Math.max(0.05, tex.patternMm)) * 0.5 * size

  // 높이 필드 → 노멀맵 (중심 차분, 타일링 경계는 반대로 감싸서 이음매 없음)
  const at = (x: number, y: number): number => height[(((y % size) + size) % size) * size + (((x % size) + size) % size)]
  let varSum = 0
  let hMin = Infinity
  let hMax = -Infinity
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const k = y * size + x
      let nx: number
      let ny: number
      if (field.facetNx && field.facetNy) {
        nx = field.facetNx[k] * tex.normalScale
        ny = field.facetNy[k] * tex.normalScale
      } else {
        nx = -(at(x + 1, y) - at(x - 1, y)) * slopeK
        ny = -(at(x, y + 1) - at(x, y - 1)) * slopeK
      }
      if (smoothFinish) {
        nx = 0
        ny = 0
      }
      const len = Math.hypot(nx, ny, 1)
      const ex = nx / len
      const ey = ny / len
      const ez = 1 / len
      normal[k * 3] = Math.round((ex * 0.5 + 0.5) * 255)
      normal[k * 3 + 1] = Math.round((ey * 0.5 + 0.5) * 255)
      normal[k * 3 + 2] = Math.round((ez * 0.5 + 0.5) * 255)
      varSum += ex * ex + ey * ey
      if (height[k] < hMin) hMin = height[k]
      if (height[k] > hMax) hMax = height[k]
    }
  }
  let rSum = 0
  for (let i = 0; i < n; i++) rSum += field.roughness[i] / 255
  let hSum = 0
  for (let i = 0; i < n; i++) hSum += height[i]

  const maps: SurfaceMaps = {
    id,
    size,
    normal,
    roughness: field.roughness,
    height,
    smooth: smoothFinish,
    stats: {
      normalVariance: varSum / n,
      roughnessMean: rSum / n,
      heightMean: hSum / n,
      heightRange: hMax - hMin,
    },
  }
  cache.set(key, maps)
  return maps
}

/** 검증·프리뷰용 캐시 비우기 */
export function clearSurfaceCache(): void {
  cache.clear()
}

/**
 * 텍스처 반복 횟수 — 둘레 방향은 정수 배로 맞춰 이음매가 생기지 않게 합니다.
 * uv 가 mm 단위이므로 repeat = (반복수 / 둘레, 1 / 무늬크기).
 */
export function textureRepeat(patternMm: number, circumferenceMm: number): { x: number; y: number } {
  const reps = Math.max(1, Math.round(circumferenceMm / Math.max(0.1, patternMm)))
  return { x: reps / Math.max(0.01, circumferenceMm), y: 1 / Math.max(0.1, patternMm) }
}

/** 노멀맵 샘플(타일링, 선형 보간) — 프리뷰 래스터라이저가 씁니다 */
export function sampleNormal(maps: SurfaceMaps, u: number, v: number): [number, number, number] {
  const s = maps.size
  const x = u * s
  const y = v * s
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const tx = x - x0
  const ty = y - y0
  const idx = (xx: number, yy: number): number => ((((yy % s) + s) % s) * s + (((xx % s) + s) % s)) * 3
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
  const fx = (xx: number, yy: number): number => maps.normal[idx(xx, yy)] / 127.5 - 1
  const fy = (xx: number, yy: number): number => maps.normal[idx(xx, yy) + 1] / 127.5 - 1
  const fz = (xx: number, yy: number): number => maps.normal[idx(xx, yy) + 2] / 127.5 - 1
  const nx = lerp(lerp(fx(x0, y0), fx(x0 + 1, y0), tx), lerp(fx(x0, y0 + 1), fx(x0 + 1, y0 + 1), tx), ty)
  const ny = lerp(lerp(fy(x0, y0), fy(x0 + 1, y0), tx), lerp(fy(x0, y0 + 1), fy(x0 + 1, y0 + 1), tx), ty)
  const nz = lerp(lerp(fz(x0, y0), fz(x0 + 1, y0), tx), lerp(fz(x0, y0 + 1), fz(x0 + 1, y0 + 1), tx), ty)
  const l = Math.hypot(nx, ny, nz) || 1
  return [nx / l, ny / l, nz / l]
}

/** 러프니스 맵 샘플(타일링, 선형 보간) */
export function sampleRoughness(maps: SurfaceMaps, u: number, v: number): number {
  const s = maps.size
  const x = u * s
  const y = v * s
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const tx = x - x0
  const ty = y - y0
  const idx = (xx: number, yy: number): number => (((yy % s) + s) % s) * s + (((xx % s) + s) % s)
  const a = maps.roughness[idx(x0, y0)]
  const b = maps.roughness[idx(x0 + 1, y0)]
  const c = maps.roughness[idx(x0, y0 + 1)]
  const d = maps.roughness[idx(x0 + 1, y0 + 1)]
  const top = a + (b - a) * tx
  const bot = c + (d - c) * tx
  return (top + (bot - top) * ty) / 255
}
