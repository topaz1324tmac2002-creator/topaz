/**
 * 스톤 & 세팅 생성기 — 보석 형상(브릴리언트/스텝/캐보션) + 세팅 금속부(프롱·V프롱·베젤·헤일로·채널).
 *
 * 스톤 로컬 좌표계: +Y 가 "바깥(반지 반경 방향)", 원점은 거들(girdle) 평면 중심.
 *   x = 긴 축(접선 방향), y = 바깥 방향, z = 폭(반지 축 방향)
 * 반지 위 배치: 각도 θ 위치의 바깥면에 로컬 +Y 가 방사방향을 향하도록 놓습니다.
 *
 * 브릴리언트 컷은 실제 커팅 비례를 따릅니다:
 *   · 테이블 지름 = 폭의 56%
 *   · 크라운 높이 = 폭의 15.5% (거들 위)
 *   · 파빌리온 깊이 = 폭의 43.5% (거들 아래)
 *   · 거들 = 폭의 2.5% (얇은 면 거들)
 *   · 8 카이트(비젤) + 8 스타 + 16 어퍼 거들 + 16 로어 거들 + 8 파빌리온 메인 + 큐렛
 *   · 로어 거들 팁과 스타 팁은 파빌리온·크라운 원뿔면 위에 올려 옆모습이 톱니처럼 튀지 않습니다
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { ProngCount, ProngOrient, ProngType, StoneCut, StoneParams, StoneShape } from './types'
import { stoneShape } from './catalog'
import {
  offsetOutline,
  outlineArea,
  outlineAtAngle,
  outlineNormals,
  outlinePerimeter,
  outlineExtents,
  outlineRadiusAt,
  sampleOutline,
  sampleTs,
  scaleOutline,
  stoneOutline,
  stoneOutlineMm,
  type Outline,
} from './shapes'
import { signedVolume, type BandPocket, type Vec2 } from './ring'
import { usesProngs } from './catalog'

export interface MeshPart {
  geometry: THREE.BufferGeometry
  matrix: THREE.Matrix4
}

export interface StoneLayout {
  /** 보석(중량 계산·주물 STL에서 제외) — 메레 스톤 포함 */
  gems: MeshPart[]
  /** 세팅 금속부(프롱·V프롱·베젤·시트·헤일로 갤러리·채널 벽) */
  metals: MeshPart[]
  warnings: string[]
  /** 보석 1개(센터)의 겉보기 외접 지름 mm — 세팅 금속부까지 포함한 접선 방향 폭 */
  stoneFootprintMm: number
  stepDeg: number
  /** 세팅별 실측값(검증·보고용) — 채널이면 channel, 헤일로면 halo, 프롱이면 prongs */
  info: SettingInfo
  /** 플러쉬 세팅 — 밴드에 파낼 자리(반지를 만들 때 buildRing 에 넘깁니다) */
  pockets: BandPocket[]
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/* ── 공통 유틸 ─────────────────────────────────────────────── */

type Ring = { pts: Vec2[]; y: number | number[] }
type Tri = [number, number, number]

/** 고리 위 i번 점의 높이 — 고리마다 균일(y:number)하거나 점마다(y:number[]) 다를 수 있습니다. */
const ringY = (ring: Ring, i: number): number => (Array.isArray(ring.y) ? ring.y[i] : ring.y)
const ringYAvg = (ring: Ring): number =>
  Array.isArray(ring.y) ? ring.y.reduce((s, v) => s + v, 0) / Math.max(1, ring.y.length) : ring.y

function outward(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (signedVolume(geo) >= 0) return geo
  const idx = geo.getIndex()
  if (!idx) {
    // 비색인: 삼각형 순서를 직접 뒤집습니다.
    const pos = geo.getAttribute('position') as THREE.BufferAttribute
    const arr = pos.array as Float32Array
    for (let i = 0; i < arr.length; i += 9) {
      for (let k = 0; k < 3; k++) {
        const t = arr[i + 3 + k]
        arr[i + 3 + k] = arr[i + 6 + k]
        arr[i + 6 + k] = t
      }
    }
    pos.needsUpdate = true
    return geo
  }
  const a = idx.array as Uint16Array | Uint32Array
  for (let i = 0; i < a.length; i += 3) {
    const t = a[i + 1]
    a[i + 1] = a[i + 2]
    a[i + 2] = t
  }
  idx.needsUpdate = true
  return geo
}

/**
 * 정점 목록 + 삼각형 목록 → 수밀하고 법선이 바깥을 향하는 비색인(플랫 셰이딩) 지오메트리.
 * 1) 이웃 삼각형이 공유 엣지를 반대 방향으로 지나가도록 감기를 전파시키고
 * 2) 전체 부피가 양수가 되도록 한 번 더 뒤집습니다.
 */
function facetGeometry(verts: number[], tris: Tri[]): THREE.BufferGeometry {
  const out = tris.map((t) => [t[0], t[1], t[2]] as Tri)
  const edgeKey = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`)
  const edges = new Map<string, { t: number; dir: number }[]>()
  out.forEach((tri, ti) => {
    for (let k = 0; k < 3; k++) {
      const a = tri[k]
      const b = tri[(k + 1) % 3]
      if (a === b) continue
      const key = edgeKey(a, b)
      const list = edges.get(key) ?? []
      list.push({ t: ti, dir: a < b ? 1 : -1 })
      edges.set(key, list)
    }
  })
  const visited = new Array(out.length).fill(false)
  for (let seed = 0; seed < out.length; seed++) {
    if (visited[seed]) continue
    visited[seed] = true
    const queue = [seed]
    while (queue.length) {
      const ti = queue.pop() as number
      const tri = out[ti]
      for (let k = 0; k < 3; k++) {
        const a = tri[k]
        const b = tri[(k + 1) % 3]
        const dir = a < b ? 1 : -1
        const list = edges.get(edgeKey(a, b)) ?? []
        for (const nb of list) {
          if (nb.t === ti || visited[nb.t]) continue
          if (nb.dir === dir) {
            const n = out[nb.t]
            const swap = n[1]
            n[1] = n[2]
            n[2] = swap
            nb.dir = -nb.dir
          }
          visited[nb.t] = true
          queue.push(nb.t)
        }
      }
    }
  }
  // 부피 부호 확인
  let vol = 0
  for (const tri of out) {
    const p0 = tri[0] * 3
    const p1 = tri[1] * 3
    const p2 = tri[2] * 3
    vol +=
      (verts[p0] * (verts[p1 + 1] * verts[p2 + 2] - verts[p1 + 2] * verts[p2 + 1]) +
        verts[p0 + 1] * (verts[p1 + 2] * verts[p2] - verts[p1] * verts[p2 + 2]) +
        verts[p0 + 2] * (verts[p1] * verts[p2 + 1] - verts[p1 + 1] * verts[p2])) /
      6
  }
  const flip = vol < 0
  const positions = new Float32Array(out.length * 9)
  out.forEach((tri, i) => {
    const order = flip ? [tri[0], tri[2], tri[1]] : tri
    for (let k = 0; k < 3; k++) {
      const p = order[k] * 3
      positions[i * 9 + k * 3] = verts[p]
      positions[i * 9 + k * 3 + 1] = verts[p + 1]
      positions[i * 9 + k * 3 + 2] = verts[p + 2]
    }
  })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/**
 * 고리(ring) 목록을 잇는 셸을 만듭니다.
 * rings 는 아래에서 위로 정렬되어 있고 같은 점 개수를 가집니다.
 */
function buildShell(rings: Ring[], opts: { capTop: boolean; culetY?: number | null }): THREE.BufferGeometry {
  const n = rings[0].pts.length
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const ringCount = rings.length

  for (let r = 0; r < ringCount; r++) {
    const { pts } = rings[r]
    for (let i = 0; i < n; i++) {
      positions.push(pts[i][0], ringY(rings[r], i), pts[i][1])
      uvs.push(i / n, r / Math.max(1, ringCount - 1))
    }
  }
  for (let r = 0; r < ringCount - 1; r++) {
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n
      const a = r * n + i
      const b = r * n + i2
      const c = (r + 1) * n + i2
      const d = (r + 1) * n + i
      indices.push(a, b, d, b, c, d)
    }
  }
  if (opts.capTop) {
    const top = rings[ringCount - 1]
    const center = top.pts.reduce<Vec2>((acc, p) => [acc[0] + p[0] / n, acc[1] + p[1] / n], [0, 0])
    const centerIdx = positions.length / 3
    positions.push(center[0], ringYAvg(top), center[1])
    uvs.push(0.5, 1)
    const base = (ringCount - 1) * n
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n
      indices.push(base + i, base + i2, centerIdx)
    }
  }
  if (opts.culetY !== undefined && opts.culetY !== null) {
    const first = rings[0]
    const center = first.pts.reduce<Vec2>((acc, p) => [acc[0] + p[0] / n, acc[1] + p[1] / n], [0, 0])
    const centerIdx = positions.length / 3
    positions.push(center[0], opts.culetY === undefined ? ringYAvg(first) : opts.culetY, center[1])
    uvs.push(0.5, 0)
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n
      indices.push(centerIdx, i2, i)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  outward(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/**
 * 닫힌 금속 띠 — 고리(ring) 목록을 따라 닫힌 튜브를 만듭니다.
 *  · 고리를 4개 주면 예전 buildBand 와 같은 "바닥 두 고리 + 윗면 두 고리" 홈이 되고,
 *  · 7~8개 주면 베젤의 말린 테두리(rolled rim)처럼 단면이 도는 형태도 만들 수 있습니다.
 */
function buildRibbon(rings: Ring[]): THREE.BufferGeometry {
  const n = rings[0].pts.length
  const R = rings.length
  const positions: number[] = []
  const indices: number[] = []
  for (let r = 0; r < R; r++) {
    for (let i = 0; i < n; i++) positions.push(rings[r].pts[i][0], ringY(rings[r], i), rings[r].pts[i][1])
  }
  for (let r = 0; r < R; r++) {
    const r2 = (r + 1) % R
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n
      const a = r * n + i
      const b = r * n + i2
      const c = r2 * n + i2
      const d = r2 * n + i
      indices.push(a, b, d, b, c, d)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setIndex(indices)
  outward(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

function buildBand(
  innerBottom: Outline,
  outerBottom: Outline,
  outerTop: Outline,
  innerTop: Outline,
  yBottom: number,
  yTop: number,
): THREE.BufferGeometry {
  // 안쪽 벽 → 바닥 → 바깥 벽 → 윗면 → 다시 안쪽 벽으로 닫는 고리(토러스) 형상
  return buildRibbon([
    { pts: innerBottom, y: yBottom },
    { pts: outerBottom, y: yBottom },
    { pts: outerTop, y: yTop },
    { pts: innerTop, y: yTop },
  ])
}


/* ── 보석 형상 ─────────────────────────────────────────────── */

/**
 * 브릴리언트 컷 — 실제 비율의 크라운·거들·파빌리온.
 *
 *  · 테이블 = 폭의 56%, 크라운 높이 = 폭의 15.5%, 파빌리온 깊이 = 폭의 43.5%
 *  · 거들 = 폭의 2.4% (얇은 면 거들)
 *  · 거들 둘레 16점: 짝수 = 카이트(비젤) 8개, 홉수 = 스타·어퍼/로어 거들 방향
 *  · 로어 거들 팁은 파빌리온 원뿔면 위에 놓아, 옆에서 봐도 톱니처럼 튀어나오지 않습니다.
 *  · 링 분배는 sampleTs(곡률 가중) — 페어·마퀴즈 팁이 뭉툭해지지 않습니다.
 */
function brilliant(outline: Outline, sizeMm: number): THREE.BufferGeometry {
  const N = 16
  const M = N / 2
  const size = sizeMm
  const girdle = Math.max(0.04, size * 0.024)
  const crownH = size * 0.155
  const pavH = size * 0.435
  const tableK = 0.56
  const starK = 0.79
  const starH = crownH * 0.52
  // 로어 거들 팁 깊이(파빌리온 깊이 대분) — 원뿔면과 같은 반지름에 놓습니다.
  const lowerFrac = 0.68
  const lowerK = 1 - lowerFrac + 0.02
  const lowerY = -(girdle / 2 + pavH * lowerFrac)

  const verts: number[] = []
  const at = (x: number, y: number, z: number): number => verts.push(x, y, z) / 3 - 1

  const ts = sampleTs(outline, N)
  const girdleTop: number[] = []
  const girdleBot: number[] = []
  const table: number[] = []
  const star: number[] = []
  const lower: number[] = []
  for (let i = 0; i < N; i++) {
    const s = sampleOutline(outline, ts[i])
    girdleBot.push(at(s.x, -girdle / 2, s.z))
    girdleTop.push(at(s.x, girdle / 2, s.z))
  }
  for (let m = 0; m < M; m++) {
    const s = sampleOutline(outline, ts[2 * m])
    table.push(at(s.x * tableK, crownH, s.z * tableK))
  }
  for (let m = 0; m < M; m++) {
    const s = sampleOutline(outline, ts[2 * m + 1])
    star.push(at(s.x * starK, girdle / 2 + starH, s.z * starK))
    lower.push(at(s.x * lowerK, lowerY, s.z * lowerK))
  }
  const culet = at(0, -(girdle / 2 + pavH), 0)

  const tris: Tri[] = []
  const tri = (a: number, b: number, c: number): void => {
    tris.push([a, b, c])
  }
  const quad = (a: number, b: number, c: number, d: number): void => {
    tris.push([a, b, c])
    tris.push([a, c, d])
  }

  // 테이블(팔각형 — 크라운 꼭대기 평면)
  for (let m = 1; m < M - 1; m++) tri(table[0], table[m], table[m + 1])
  // 카이트(비젤) + 스타
  for (let m = 0; m < M; m++) {
    const next = (m + 1) % M
    const prev = (m - 1 + M) % M
    void next
    quad(table[m], star[m], girdleTop[2 * m], star[prev])
    tri(table[m], table[next], star[m])
  }
  // 어퍼 거들(16) — 거들 한 칸 + 스타 아래 삼각
  for (let m = 0; m < M; m++) {
    const i0 = 2 * m
    const i1 = 2 * m + 1
    const i2 = (2 * m + 2) % N
    tri(girdleTop[i0], girdleTop[i1], star[m])
    tri(girdleTop[i1], girdleTop[i2], star[m])
  }
  // 얇은 거들 띠
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N
    quad(girdleTop[i], girdleTop[j], girdleBot[j], girdleBot[i])
  }
  // 파빌리온 메인(8) + 로어 거들(16)
  for (let m = 0; m < M; m++) {
    const prev = (m - 1 + M) % M
    quad(girdleBot[2 * m], lower[m], culet, lower[prev])
    tri(girdleBot[2 * m], girdleBot[2 * m + 1], lower[m])
    tri(girdleBot[2 * m + 1], girdleBot[(2 * m + 2) % N], lower[m])
  }
  return facetGeometry(verts, tris)
}

/** 스텝 컷(에메랄드) — 계단형 사각 패싯 */
function stepCut(outline: Outline, sizeMm: number): THREE.BufferGeometry {
  const girdle = Math.max(0.05, sizeMm * 0.028)
  const crownH = sizeMm * 0.17
  const pavH = sizeMm * 0.43
  const k = (f: number): Vec2[] => outline.map(([x, z]) => [x * f, z * f] as Vec2)
  const rings: Ring[] = [
    { pts: k(0.52), y: -pavH * 0.55 },
    { pts: k(0.74), y: -pavH * 0.26 },
    { pts: k(0.93), y: -pavH * 0.07 },
    { pts: k(1), y: -girdle / 2 },
    { pts: k(1), y: girdle / 2 },
    { pts: k(0.94), y: crownH * 0.34 },
    { pts: k(0.85), y: crownH * 0.68 },
    { pts: k(0.76), y: crownH },
  ]
  const geo = buildShell(rings, { capTop: true, culetY: -pavH })
  const flat = geo.toNonIndexed()
  flat.computeVertexNormals()
  flat.computeBoundingSphere()
  return flat
}

/** 캐보션 — 패싯 없는 매끈한 돔 + 평평한 바닥 */
function cabochon(outline: Outline, sizeMm: number): THREE.BufferGeometry {
  const domeH = sizeMm * 0.42
  const baseH = sizeMm * 0.12
  const scales = [0.985, 0.955, 0.9, 0.82, 0.7, 0.55, 0.36, 0.14]
  const rings: Ring[] = [
    { pts: outline.map(([x, z]) => [x * 0.95, z * 0.95] as Vec2), y: -baseH },
    { pts: outline.map(([x, z]) => [x, z] as Vec2), y: 0 },
  ]
  for (const s of scales) {
    const y = domeH * Math.sqrt(Math.max(0, 1 - s * s))
    rings.push({ pts: outline.map(([x, z]) => [x * s, z * s] as Vec2), y })
  }
  const geo = buildShell(rings, { capTop: true, culetY: -baseH })
  geo.computeVertexNormals() // 매끈한 곡면 — 색인 유지
  geo.computeBoundingSphere()
  return geo
}

export function buildGemGeometry(shape: StoneShape, sizeMm: number): THREE.BufferGeometry {
  const outline = stoneOutlineMm(shape, sizeMm)
  const cut = stoneShape(shape).cut
  if (cut === 'step') return stepCut(outline, sizeMm)
  if (cut === 'cabochon') return cabochon(outline, sizeMm)
  return brilliant(outline, sizeMm)
}

/** 메레(작은 보석) — 항상 라운드 브릴리언트 */
export function buildMeleeGeometry(sizeMm: number): THREE.BufferGeometry {
  return brilliant(stoneOutlineMm('round', sizeMm), sizeMm)
}

/* ── 세팅 금속부 ───────────────────────────────────────────── */

/** 로컬 좌표에 놓인 부품 — 반지 좌표로 옮길 때 각 부품의 접선 오프셋·기울기까지 반영합니다. */
interface Placed {
  geometry: THREE.BufferGeometry
  x: number
  y: number
  z: number
  /** 스톤 로컬 기준 추가 회전(메레 스톤 기울기 등) */
  rot?: THREE.Matrix4
}

/** 뾰족한 끝(팁) 지점 — 윤곽의 ±x 극점. 각이등분 법선과 호길이 t 를 함께 돌려줍니다. */
interface TipSite {
  t: number
  x: number
  z: number
  nx: number
  nz: number
}

/**
 * 팁 후보 — 윤곽의 x 극점 두 곳(긴 축 양 끝).
 * 정점을 그대로 쓰므로 페어·마퀴즈의 뾰족한 꼭짓점에서 정확히 시작합니다.
 * (sampleOutline 은 꼭짓점 대신 변의 법선을 주므로 팁에서는 각이등분 법선이 아닙니다.)
 */
function tipSites(outline: Outline): TipSite[] {
  const normals = outlineNormals(outline)
  const n = outline.length
  const cum: number[] = [0]
  for (let i = 0; i < n; i++) {
    const a = outline[i]
    const b = outline[(i + 1) % n]
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]))
  }
  const per = cum[n] || 1
  let hi = 0
  let lo = 0
  for (let i = 1; i < n; i++) {
    if (outline[i][0] > outline[hi][0]) hi = i
    if (outline[i][0] < outline[lo][0]) lo = i
  }
  const at = (i: number): TipSite => ({
    t: cum[i] / per,
    x: outline[i][0],
    z: outline[i][1],
    nx: normals[i][0],
    nz: normals[i][1],
  })
  return [at(hi), at(lo)]
}

/** 모양별 팁 — 페어는 뾰족한 +x 한 곳, 마퀴즈는 양 끝 두 곳 */
function tipSitesFor(shape: StoneShape, outline: Outline): TipSite[] {
  if (shape === 'pear') return [tipSites(outline)[0]]
  if (shape === 'marquise') return tipSites(outline)
  return []
}

/* ── 프롱(발) ─────────────────────────────────────────────── */

/**
 * 크라운 반지름 비율 — 거들면(y=0)에서 테이블로 올라가며 윤곽 반지름이 줄어드는 정도.
 *  · 브릴리언트: 거들 1.0 → 스타(52% 높이) 0.79 → 테이블 0.56
 *  · 스텝: 거들 1.0 → 테이블 0.76
 *  · 캐보션: 돔(높이 42%)
 */
function crownFactor(cut: StoneCut, y: number, sizeMm: number): number {
  if (y <= 0) return 1
  if (cut === 'step') return 1 - 0.24 * Math.min(1, y / (sizeMm * 0.17))
  if (cut === 'cabochon') {
    const t = Math.min(1, y / (sizeMm * 0.42))
    return Math.sqrt(Math.max(0, 1 - t * t))
  }
  const h = sizeMm * 0.155
  const star = h * 0.52
  if (y >= h) return 0.56
  if (y <= star) return 1 - 0.21 * (y / star)
  return 0.79 - 0.23 * ((y - star) / (h - star))
}

/** 스톤 높이별 크라운 높이(mm) */
function crownHeight(cut: StoneCut, sizeMm: number): number {
  return sizeMm * (cut === 'step' ? 0.17 : cut === 'cabochon' ? 0.42 : 0.155)
}

/**
 * 곡선을 따라 굵기가 변하는 관 — 프롱 몸통.
 * 스테이션은 (x=바깥, y=높이) 평면 위 중심선이고, 단면은 그 접선에 수직인 원입니다.
 * 끝은 반구(돔)로 닫아 둥근 클로 발톱이 됩니다.
 */
function tubeAlong(
  stations: { x: number; y: number; r: number }[],
  segs: number,
  flatten = 1,
  tip: 'round' | 'point' = 'round',
): THREE.BufferGeometry {
  const n = stations.length
  const pos: number[] = []
  const idx: number[] = []
  const frame = (i: number): { cx: number; cy: number; r: number; nx: number; ny: number } => {
    const a = stations[Math.max(0, i - 1)]
    const b = stations[Math.min(n - 1, i + 1)]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const l = Math.hypot(dx, dy) || 1
    // 단면이 놓이는 면의 두 축: z 축과, 중심선 접선에 수직인 평면 내 축
    return { cx: stations[i].x, cy: stations[i].y, r: stations[i].r, nx: dy / l, ny: -dx / l }
  }
  const pushRing = (cx: number, cy: number, r: number, nx: number, ny: number): void => {
    for (let k = 0; k < segs; k++) {
      const th = (k / segs) * Math.PI * 2
      const c = Math.cos(th) * r * flatten
      const s = Math.sin(th) * r
      pos.push(cx + nx * c, cy + ny * c, s)
    }
  }
  for (let i = 0; i < n; i++) {
    const f = frame(i)
    pushRing(f.cx, f.cy, f.r, f.nx, f.ny)
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < segs; k++) {
      const k2 = (k + 1) % segs
      const a = i * segs + k
      const b = i * segs + k2
      const c = (i + 1) * segs + k2
      const d = (i + 1) * segs + k
      idx.push(a, b, d, b, c, d)
    }
  }
  // 밑동 캡(시트 속에 묻히는 면)
  const base = frame(0)
  const b0 = pos.length / 3
  pos.push(base.cx, base.cy, 0)
  for (let k = 0; k < segs; k++) idx.push(b0, (k + 1) % segs, k)
  // 발톱 끝 돔 — 중심선 방향으로 반구를 닫습니다.
  const end = frame(n - 1)
  const dx = end.cx - stations[n - 2].x
  const dy = end.cy - stations[n - 2].y
  const dl = Math.hypot(dx, dy) || 1
  const tx = dx / dl
  const ty = dy / dl
  const last = (n - 1) * segs
  let prev = last
  if (tip === 'point') {
    // 뾰족한 클로 — 반구 대신 원뿔로 닫아 스톤 모서리를 파고드는 발톱이 됩니다.
    const tipIdx = pos.length / 3
    pos.push(end.cx + tx * end.r * 1.05, end.cy + ty * end.r * 1.05, 0)
    for (let k = 0; k < segs; k++) idx.push(last + k, last + ((k + 1) % segs), tipIdx)
  } else {
    const domeSteps = [0.5, 0.84, 0.975]
    const domeRad = [0.866, 0.54, 0.22]
    for (let d = 0; d < domeSteps.length; d++) {
      const rr = end.r * domeRad[d]
      const start = pos.length / 3
      pushRing(end.cx + tx * end.r * domeSteps[d], end.cy + ty * end.r * domeSteps[d], rr, end.nx, end.ny)
      for (let k = 0; k < segs; k++) {
        const k2 = (k + 1) % segs
        idx.push(prev + k, prev + k2, start + k, prev + k2, start + k2, start + k)
      }
      prev = start
    }
    const tipIdx = pos.length / 3
    pos.push(end.cx + tx * end.r, end.cy + ty * end.r, 0)
    for (let k = 0; k < segs; k++) idx.push(prev + k, prev + ((k + 1) % segs), tipIdx)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setIndex(idx)
  outward(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/**
 * V 프롱 — 뾰족한 팁(페어 1곳, 마퀴즈 2곳)을 V자로 받치는 발톱.
 *
 *  · 팁을 중심으로 양쪽 숄더를 따라가는 **다섯 점 단면 리본 하나**로 만듭니다:
 *    (밑동 안쪽 → 밑동 바깥 → 거들 높이 바깥 → 윗면 바깥 → 능선)
 *  · 높이가 팁에서 가장 낮고(거들 바로 위) 양팔로 갈수록 높아집니다 — 스톤의 뾰족한 끝이
 *    V자의 골에 앉고, 두 팔이 그 양옆을 감싸 올라갑니다(실제 마퀴즈·페어 V 프롱 모양).
 *  · 능선은 각 높이의 크라운 표면을 따라 안쪽으로 물러나, 금속이 스톤 경사에 딱 붙습니다.
 *  · 팔 끝은 살짝 가늘어지며 바스켓 테두리로 내려가 금속이 끊김 없이 이어집니다.
 */
function buildVProng(
  outline: Outline,
  tip: TipSite,
  sizeMm: number,
  prongMm: number,
  cut: StoneCut,
  yPlate: number,
): THREE.BufferGeometry {
  const pw = prongMm
  const d = sizeMm
  const per = outlinePerimeter(outline)
  const armMm = clamp(d * 0.22, 0.6, 1.8)
  const step = armMm / per
  const cH = crownHeight(cut, d)
  const yBot = yPlate - d * 0.045
  const yValley = cH * 0.06
  const yArm = cH * 0.42
  const thick = pw * 0.46
  const N = 19
  const eps = 1e-4

  // 꼭짓점의 마이터 — 양옆 법선이 이루는 각의 코사인 보정
  const side = sampleOutline(outline, tip.t - eps)
  const miter = Math.min(1.06, 1 / Math.max(0.35, tip.nx * side.nx + tip.nz * side.nz))

  interface St {
    x: number
    z: number
    nx: number
    nz: number
    s: number
    yTop: number
    proj: number
    mi: number
  }
  const st: St[] = []
  for (let j = 0; j < N; j++) {
    const u = -1 + (2 * j) / (N - 1)
    const s = Math.abs(u)
    let x: number
    let z: number
    let nx: number
    let nz: number
    let mi: number
    if (j * 2 === N - 1) {
      x = tip.x
      z = tip.z
      nx = tip.nx
      nz = tip.nz
      mi = miter
    } else {
      const q = sampleOutline(outline, tip.t + u * step)
      x = q.x
      z = q.z
      nx = q.nx
      nz = q.nz
      mi = 1
    }
    // V 골(팁)이 가장 낮고 팔로 갈수록 올라갑니다 — 스톤의 뾰족한 끝이 골에 앉습니다.
    const rise = Math.pow(s, 1.15)
    const yTop = yValley + (yArm - yValley) * rise
    const proj = Math.max(0.05, x * nx + z * nz)
    st.push({ x, z, nx, nz, s, yTop: Math.max(yBot + pw * 0.5, yTop), proj, mi })
  }

  const pos: number[] = []
  const idx: number[] = []
  for (const q of st) {
    // 크라운 표면에서 retro 만큼 안쪽이 그 높이의 스톤 표면입니다.
    const retroAt = (y: number): number => (1 - crownFactor(cut, Math.max(0, y), d)) * q.proj
    const rTop = retroAt(q.yTop)
    // 그 높이의 크라운 경사(dr/dy) — 발톱 두께를 경사에 수직으로 재기 위해 필요합니다.
    const dy = Math.max(0.02, d * 0.02)
    const rp = (retroAt(q.yTop + dy) - retroAt(Math.max(0, q.yTop - dy))) / (2 * dy)
    const nl = Math.hypot(1, rp)
    const th = thick * q.mi * (1 - 0.4 * Math.pow(q.s, 2.2)) // 팔 끝으로 갈수록 가늘게
    const bite = pw * 0.05
    const xE = -rTop - bite // 능선 안쪽 끝(크라운을 살짝 물음)
    const xD = xE + th / nl // 윗면 바깥 끝 — 경사에 수직으로 th 만큼
    const yD = q.yTop + (th * rp) / nl
    // A 밑동 안쪽 — 바스켓 속에 묻힙니다.
    pos.push(q.x - q.nx * (th * 1.2), yBot, q.z - q.nz * (th * 1.2))
    // B 밑동 바깥
    pos.push(q.x + q.nx * (th * 0.2), yBot, q.z + q.nz * (th * 0.2))
    // C 거들 높이 바깥 — 거들 모서리를 감싸는 두께
    pos.push(q.x + q.nx * (th * 0.5), 0, q.z + q.nz * (th * 0.5))
    // D 윗면 바깥 — 경사에 수직으로 th 만큼 벗어난 발톱 날
    pos.push(q.x + q.nx * xD, yD, q.z + q.nz * xD)
    // E 능선 — 크라운 표면에 살짝 닿는 안쪽 끝
    pos.push(q.x + q.nx * xE, q.yTop, q.z + q.nz * xE)
  }
  const SIDES = 5
  for (let j = 0; j < N - 1; j++) {
    const a = j * SIDES
    const b = (j + 1) * SIDES
    for (let k = 0; k < SIDES; k++) {
      const k2 = (k + 1) % SIDES
      idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k)
    }
  }
  // 양 끝 단면 캡(오각형 → 삼각형 3개)
  const last = (N - 1) * SIDES
  idx.push(0, 1, 2, 0, 2, 3, 0, 3, 4)
  idx.push(last, last + 2, last + 1, last, last + 3, last + 2, last, last + 4, last + 3)

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setIndex(idx)
  outward(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/**
 * 프롱(발) — 바스켓 테두리에서 매끈하게 올라와 크라운을 감싸 무는 클로 프롱.
 * 로컬 프레임: +x = 바깥(스톤 중심 반대), +y = 크라운 높이, 원점은 거들 윤곽 위.
 *
 *  · 밑동은 바스켓 속에 묻히고, 거들 옆에서 바깥 실루엣을 이루다가
 *    크라운 경사를 따라 안쪽으로 기울며 올라갑니다.
 *  · 끝은 반구(발톱 돔)로 닫히고, 그 중심은 크라운 표면 바로 바깥
 *    (proj 로 계산한 크라운 물러남 + 0.16×프롱지름)에 두어 거들 모서리를 살짝 물게 합니다.
 *  · 발톱 꼭대기는 크라운 높이의 0.62 + 볼 반지름 — 테이블 아래에서 멈춥니다(실무 높이).
 */
function prongGeometry(
  sizeMm: number,
  prongMm: number,
  cut: StoneCut,
  proj: number,
  yBase: number,
  tipStyle: 'ball' | 'claw' = 'ball',
): THREE.BufferGeometry {
  const pw = prongMm
  const d = sizeMm
  const cH = crownHeight(cut, d)
  /** 높이 y 에서 크라운 표면이 거들 윤곽선에서 안쪽으로 물러난 거리(mm) */
  const retreat = (y: number): number => (1 - crownFactor(cut, y, d)) * Math.max(0.2, proj)
  // 발톱 꼭대기(볼 끝)가 테이블 높이를 넘지 않도록 — 굵은 프롱은 그만큼 짧게 섭니다.
  const yTip = Math.max(cH * 0.55, Math.min(cH * 0.8, cH - pw * 0.26))
  // 프롱 중심선 — 크라운 표면에서 "ride" 만큼 **바깥**을 지나며 경사를 그대로 따라갑니다.
  //  · 거들 높이: 0.16pw 바깥(발 안쪽 면이 거들 모서리를 0.28pw 덮어 물어잡음).
  //  · 발톱 끝: −0.10pw — 볼 중심이 크라운 표면을 살짝 파고들어 발톱이 스톤을 물고 있는 모습.
  // (예전에는 끝이 −0.24pw 로 깊이 박혀 발톱이 사라지고 기둥처럼 보였습니다.)
  const rideAt = (y: number): number =>
    pw * (0.16 - 0.26 * clamp(y / Math.max(0.2, yTip), 0, 1))
  const cx = (y: number): number => -retreat(y) + rideAt(y)
  const tipR = tipStyle === 'claw' ? 0.16 : 0.22
  const stations = [
    // 밑동은 바스켓 벽 속으로 매끈하게 기울어 들어갑니다(밖으로 삐져나오지 않음).
    { x: -d * 0.12, y: yBase, r: pw * 0.48 },
    { x: -d * 0.06, y: yBase + d * 0.07, r: pw * 0.48 },
    { x: -d * 0.02, y: -d * 0.04, r: pw * 0.44 },
    { x: cx(0), y: 0, r: pw * 0.4 },
    { x: cx(cH * 0.3), y: cH * 0.3, r: pw * 0.33 },
    { x: cx(cH * 0.58), y: cH * 0.58, r: pw * 0.27 },
    { x: cx(yTip), y: yTip, r: pw * tipR },
  ]
  return tubeAlong(stations, tipStyle === 'claw' ? 14 : 20, 0.78, tipStyle === 'claw' ? 'point' : 'round')
}

export interface ProngInfo {
  /** 프롱이 놓인 방향(도) — 스톤 로컬 +x(접선) 기준, 90°가 폭 방향 */
  anglesDeg: number[]
  /** 팁 V 프롱 수 */
  vProngs: number
  /** 윤곽 호길이 위치(t)에 놓인 숄더 프롱 수 — 페어·마퀴즈 단석이 씁니다 */
  shoulderProngs: number
  /** 발톱 끝이 거들 윤곽보다 들어간 깊이(mm) */
  tipInsetMm: number
  /** 발 기둥이 거들 바로 밖으로 나간 거리(mm) */
  baseOffsetMm: number
  /** 발 밑동 높이(mm, 거들면 기준) */
  baseY: number
  /** 이웃 스톤을 향한 발의 최대 접선 반경(mm) */
  extentMm: number
  /** 자리(위치) 수 = 각도 + V 프롱 + 숄더 */
  positions: number
  /** 실제 프롱 부품 수 — 더블·트리플은 자리마다 2·3개 */
  prongs: number
  type: ProngType
  count: ProngCount
}

const asProngCount = (n: number): ProngCount => (n <= 2 ? 2 : n <= 4 ? 4 : n <= 6 ? 6 : 8)

/** 단석 프롱 각도 — 개수·방향(도감의 Prong Count & Orientation) */
function singleAngles(count: ProngCount, orient: ProngOrient): number[] {
  if (count === 2) return orient === 'horizontal' ? [0, 180] : [90, 270]
  if (count === 4) return orient === 'compass' ? [0, 90, 180, 270] : [45, 135, 225, 315]
  if (count === 6) return [30, 90, 150, 210, 270, 330]
  return Array.from({ length: 8 }, (_, k) => 22.5 + 45 * k)
}

/** 다석 프롱 각도 — 이웃 스톤과 마주보는 접선 축(0°/180°)을 비웁니다. */
function multiAngles(count: ProngCount): number[] {
  if (count === 2) return [90, 270]
  if (count === 4) return [60, 120, 240, 300]
  if (count === 6) return [60, 90, 120, 240, 270, 300]
  return [55, 75, 105, 125, 235, 255, 285, 305]
}

/** 호길이 구간들에 n개의 위치를 고르게 폅니다(팁·이음매는 피함). */
function distributeOverIntervals(intervals: [number, number][], n: number): number[] {
  if (n <= 0) return []
  const total = intervals.reduce((s, [a, b]) => s + (b - a), 0)
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    let s = ((i + 0.5) / n) * total
    for (const [a, b] of intervals) {
      const len = b - a
      if (s <= len) {
        out.push(a + Math.min(len, s))
        break
      }
      s -= len
    }
  }
  return out
}

/** 윤곽 위에서 각도 θ 에 가장 가까운 호길이 t */
function tAtAngle(outline: Outline, theta: number): number {
  let best = 0
  let bestD = Infinity
  const N = 144
  for (let i = 0; i < N; i++) {
    const t = i / N
    const s = sampleOutline(outline, t)
    const ang = Math.atan2(s.z, s.x)
    const d = Math.abs(Math.atan2(Math.sin(ang - theta), Math.cos(ang - theta)))
    if (d < bestD) {
      bestD = d
      best = t
    }
  }
  return best
}

/**
 * 프롱 배치 — 팁 V 프롱 + 개수·방향별 배치, 타입별 싱글/더블/트리플/클로/데코.
 *  · 더블·트리플은 자리마다 윤곽 접선 방향으로 나란히 세워 한 자리를 함께 잡습니다.
 *  · 데코는 더블 사이에 장식 비드를 얹습니다.
 */
function buildProngParts(
  params: StoneParams,
  outline: Outline,
  opts: { multi: boolean; yBase: number; cut: StoneCut; yPlate: number; vStyle?: boolean },
): { parts: Placed[]; info: ProngInfo } {
  const shape = params.shape
  const count = asProngCount(params.prongCount)
  const type = params.prongType
  const size = params.sizeMm
  // 프롱 굵기는 스톤 크기에 비례해야 합니다 — 2mm 짜리 스톤에 0.9mm 프롱을 세우면
  // 프롱이 스톤을 덮어 구슬처럼 보입니다(실무는 지름의 0.3~0.35배).
  const pw = Math.min(params.prongMm, size * 0.34)
  const parts: Placed[] = []
  let prongParts = 0

  // 팁 V 프롱 — 페어 1개, 마퀴즈 2개
  const tips = tipSitesFor(shape, outline)
  for (const tip of tips) {
    parts.push({ geometry: buildVProng(outline, tip, size, pw, opts.cut, opts.yPlate), x: 0, y: 0, z: 0 })
    prongParts++
  }

  const anglesDeg: number[] = []
  const shoulderT: number[] = []
  if (opts.multi) {
    // 다석 — 이웃 스톤과 부딪히지 않는 안전한 각도만 씁니다.
    anglesDeg.push(...multiAngles(count))
  } else if (tips.length > 0) {
    // 페어·마퀴즈 단석 — 팁은 V 프롱이 잡고, 나머지는 숄더에 고르게.
    const intervals: [number, number][] = shape === 'marquise' ? [[0.1, 0.4], [0.6, 0.9]] : [[0.12, 0.88]]
    shoulderT.push(...distributeOverIntervals(intervals, Math.max(0, count - tips.length)))
  } else {
    anglesDeg.push(...singleAngles(count, params.prongOrient))
  }

  const targets: { x: number; z: number; nx: number; nz: number }[] = []
  for (const a of anglesDeg) targets.push(outlineAtAngle(outline, (a * Math.PI) / 180))
  for (const t of shoulderT) targets.push(sampleOutline(outline, t))

  const sub = type === 'double' || type === 'decorative' ? 0.62 : type === 'triple' ? 0.5 : 1
  const offsets =
    type === 'double' || type === 'decorative' ? [-0.34, 0.34] : type === 'triple' ? [-0.36, 0, 0.36] : [0]
  const beadGeo = type === 'decorative' ? new THREE.SphereGeometry(pw * 0.34, 12, 9) : null

  // 발마다 그 자리의 윤곽 반지름(proj)이 달라 크라운 경사도 다릅니다 — 발별로 만듭니다.
  let extent = 0
  for (const s of targets) {
    const proj = Math.max(0.05, s.x * s.nx + s.z * s.nz)
    const rot = new THREE.Matrix4().makeRotationY(Math.atan2(-s.nz, s.nx))
    // 윤곽 접선(로컬) — 더블·트리플을 나란히 세우는 축
    const tx = -s.nz
    const tz = s.nx
    if (opts.vStyle) {
      const tip: TipSite = { t: tAtAngle(outline, Math.atan2(s.z, s.x)), x: s.x, z: s.z, nx: s.nx, nz: s.nz }
      const part: Placed = {
        geometry: buildVProng(outline, tip, size, pw, opts.cut, opts.yPlate),
        x: 0,
        y: 0,
        z: 0,
      }
      parts.push(part)
      prongParts++
      extent = Math.max(extent, partExtentX(part))
      continue
    }
    for (const o of offsets) {
      const geo = prongGeometry(size, pw * sub, opts.cut, proj, opts.yBase, type === 'claw' ? 'claw' : 'ball')
      const part: Placed = { geometry: geo, x: s.x + tx * o * pw, y: 0, z: s.z + tz * o * pw, rot }
      parts.push(part)
      prongParts++
      // 실측 발끝 범위(회전 반영) — 이웃 스톤의 발과 부딪히지 않는지 검사에 씁니다.
      extent = Math.max(extent, partExtentX(part))
    }
    if (beadGeo) {
      // 장식 비드 — 두 발 사이, 거들 모서리에 살짝 물리는 자리
      parts.push({ geometry: beadGeo, x: s.x - s.nx * pw * 0.12, y: crownHeight(opts.cut, size) * 0.16, z: s.z - s.nz * pw * 0.12 })
    }
  }
  const tipInset = pw * 0.33

  return {
    parts,
    info: {
      anglesDeg,
      vProngs: tips.length,
      shoulderProngs: shoulderT.length,
      tipInsetMm: tipInset,
      baseOffsetMm: pw * 0.45,
      baseY: opts.yBase,
      extentMm: extent,
      positions: tips.length + targets.length,
      prongs: prongParts,
      type,
      count,
    },
  }
}

/** 스톤 아래 시트(받침) — 밴드와 스톤을 연결하는 닫힌 금속 블록.
 *  topOutline(있으면) 을 윗면으로 삼아 헤일로 레일·베젤 벽 밑면과 맞닿습니다.
 */
function buildSeat(
  outline: Outline,
  sizeMm: number,
  yTop = -sizeMm * 0.05,
  topOutline?: Outline,
  depth = 0.42,
  /** 밑동을 더 내리지 않을 최저 높이(스톤 로컬 y) — 손가락 구멍(내경)을 뚫지 않게 */
  minY = -Infinity,
): THREE.BufferGeometry {
  const top = topOutline ?? scaleOutline(outline, 0.86)
  const yLow = Math.max(minY, yTop - sizeMm * depth)
  const rings: Ring[] = [
    { pts: scaleOutline(top, 0.5), y: yLow },
    { pts: scaleOutline(top, 0.86), y: Math.max(yLow, yTop - sizeMm * 0.12) },
    { pts: top, y: yTop },
  ]
  return buildShell(rings, { capTop: true, culetY: Math.max(minY, yLow - sizeMm * 0.02) })
}

/**
 * 콜렛(난집) — 스톤을 받치는 금속 그릇.
 *
 *  · 윗면(베어링 립)은 거들 바로 아래에서 스톤 가장자리를 받치고,
 *  · 아래로 오므라들며 파빌리온 윗부분을 감싼 뒤 갈라집니다(오픈 갤러리).
 *  · 밴드와 만나는 아래쪽은 buildGalleryLegs 의 다리(스트럿)가 잇습니다 —
 *    다리는 밴드 바깥 곡면을 뚫고 들어가 금속이 끊김 없이 이어지고, 창이 열려 가볍게 보입니다.
 *  · 콜렛 밑동은 손가락 구멍(내경) 위에 머뭅니다.
 */
function buildCollet(
  outline: Outline,
  sizeMm: number,
  yPlate: number,
  opts: {
    /** 콜렛만 있고 다리 없이 끝나는 높이(mm) — 주면 오므라든 바닥으로 닫습니다 */
    footY?: number
    /** 갤러리 꽃잎 수 — 데코레이티브 장식 */
    lobes?: number
    /** 콜렛 허리 높이(mm, 거들면 기준) */
    beltY?: number
    /** 곡선을 매끄럽게 다듬는 단계 수(장식용) */
    lobesAmp?: number
  },
): THREE.BufferGeometry {
  const d = sizeMm
  const lobes = opts.lobes ?? 0
  const lobeAmp = lobes ? (opts.lobesAmp ?? 0.05) : 0
  const ringAt = (kx: number, kz: number, y: number): Ring => ({
    pts: scaleOutline(outline, kx, kz).map(([x, z]) => {
      if (!lobeAmp) return [x, z] as Vec2
      const a = Math.atan2(z, x)
      const f = 1 + lobeAmp * Math.cos(lobes * a)
      return [x * f, z * f] as Vec2
    }),
    y,
  })
  const beltY = opts.beltY ?? yPlate - d * 0.2
  const rings: Ring[] = [
    // 베어링 립 → 목 → 허리 — 위에서 아래로 오므라드는 바스켓 실루엣
    ringAt(1.0, 1.0, yPlate),
    ringAt(0.96, 0.96, yPlate - d * 0.05),
    ringAt(0.88, 0.88, yPlate - d * 0.13),
    ringAt(0.64, 0.64, beltY),
  ]
  if (opts.footY === undefined) {
    rings.push(ringAt(0.44, 0.44, yPlate - d * 0.26))
    return buildShell(rings, { capTop: true, culetY: yPlate - d * 0.28 })
  }
  rings.push(ringAt(0.5, 0.5, opts.footY))
  return buildShell(rings, { capTop: true, culetY: opts.footY - d * 0.02 })
}

/**
 * 갤러리 다리 — 콜렛 허리에서 밴드 바깥 곡면까지 내려가는 스트럿.
 *  · 단석은 네 다리(스톤 대각), 다석은 폭 방향 두 다리만 세워 이웃 스톤과 부딪히지 않게 합니다.
 *  · 다리 끝은 밴드 표면보다 0.2mm 더 들어가 금속이 한 덩어리로 이어집니다.
 */
function buildGalleryLegs(
  outline: Outline,
  sizeMm: number,
  yPlate: number,
  opts: { bandY: (z: number) => number; halfWidthMm: number; multi: boolean; angles?: number[] },
): THREE.BufferGeometry {
  const d = sizeMm
  const legs = opts.angles ?? (opts.multi ? [90, 270] : [45, 135, 225, 315])
  const top = yPlate - d * 0.17
  const r = clamp(d * 0.075, 0.12, 0.34)
  const parts: THREE.BufferGeometry[] = []
  for (const deg of legs) {
    const s = outlineAtAngle(outline, (deg * Math.PI) / 180)
    const lim = Math.max(0.2, opts.halfWidthMm - 0.3 - r)
    const clampZ = (v: number): number => Math.max(-lim, Math.min(lim, v))
    const tx = s.x * 0.72
    const tz = clampZ(s.z * 0.72)
    const bx = s.x * 0.86
    const bz = clampZ(s.z * 0.86)
    const by = opts.bandY(bz) - 0.2
    parts.push(rod(new THREE.Vector3(tx, top, tz), new THREE.Vector3(bx, by, bz), r))
  }
  const merged = mergeGeometries(parts, false)
  for (const g of parts) g.dispose()
  return merged ?? new THREE.BufferGeometry()
}

/**
 * 반원 아크 벽 — 하프 베젤처럼 윤곽의 일부 구간만 감싸는 금속 벽.
 * 단면은 베젤과 같은 5점(안쪽 밑동 → 바깥 밑동 → 배 → 거들 → 말린 테두리)이며
 * 양 끝은 단면 캡으로 닫아 수밀을 유지합니다.
 */
function buildArcWall(
  outline: Outline,
  sizeMm: number,
  wall: number,
  t0: number,
  t1: number,
  yBottom: (z: number) => number,
): THREE.BufferGeometry {
  const d = sizeMm
  const N = 18
  const pos: number[] = []
  const idx: number[] = []
  const SIDES = 5
  for (let j = 0; j <= N; j++) {
    const t = t0 + ((t1 - t0) * j) / N
    const s = sampleOutline(outline, t)
    const x = s.x
    const z = s.z
    const nx = s.nx
    const nz = s.nz
    const yb = yBottom(z)
    const prof: [number, number][] = [
      [-0.02, yb],
      [wall * 0.5, yb],
      [wall * 0.98, -d * 0.02],
      [wall * 0.62 + 0.02, d * 0.02],
      [-0.014, d * 0.014],
    ]
    for (const [off, y] of prof) pos.push(x + nx * off, y, z + nz * off)
  }
  for (let j = 0; j < N; j++) {
    const a = j * SIDES
    const b = (j + 1) * SIDES
    for (let k = 0; k < SIDES; k++) {
      const k2 = (k + 1) % SIDES
      idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k)
    }
  }
  // 양 끝 단면 캡 — 5각형을 3삼각형으로 닫습니다.
  idx.push(0, 1, 2, 0, 2, 3, 0, 3, 4)
  const last = N * SIDES
  idx.push(last, last + 2, last + 1, last, last + 3, last + 2, last, last + 4, last + 3)
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setIndex(idx)
  outward(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/**
 * 일루전 플레이트 — 스톤 거들에서 바깥으로 넓게 깔리는 반사 각면 금속판.
 * 각도에 따라 반지름을 출렁이게 해(12 플루트) 빛을 조각내고, 작은 스톤을 크게 보이게 합니다.
 */
function buildIllusionPlate(outline: Outline, sizeMm: number): THREE.BufferGeometry {
  const d = sizeMm
  const ext = outlineExtents(outline)
  const kx = 1 + (d * 0.17) / Math.max(0.2, ext.hx)
  const kz = 1 + (d * 0.17) / Math.max(0.2, ext.hz)
  const flutes = 12
  const fluted = (kx2: number, kz2: number): Vec2[] =>
    scaleOutline(outline, kx2, kz2).map(([x, z]) => {
      const a = Math.atan2(z, x)
      const f = 1 + 0.05 * Math.cos(flutes * a)
      return [x * f, z * f] as Vec2
    })
  const rings: Ring[] = [
    { pts: scaleOutline(outline, 0.72), y: -d * 0.1 },
    { pts: scaleOutline(outline, 0.9), y: -d * 0.088 },
    { pts: fluted(kx * 0.98, kz * 0.98), y: -d * 0.062 },
    { pts: fluted(kx, kz), y: -d * 0.018 },
    { pts: scaleOutline(outline, 0.995), y: d * 0.01 },
  ]
  return buildShell(rings, { capTop: true, culetY: -d * 0.105 })
}

export function haloMelee(sizeMm: number): number {
  return clamp(sizeMm * 0.2, 0.8, 1.5)
}

/** 헤일로가 센터 스톤 바깥으로 더 차지하는 반지름(mm) */
export function haloExtentMm(sizeMm: number): number {
  return haloMelee(sizeMm) * 0.96 + 0.04
}

export interface HaloInfo {
  meleeMm: number
  meleeCount: number
  /** 메레 중심 고리가 센터 스톤 윤곽에서 나간 거리(mm) */
  meleeOffsetMm: number
  /** 비드 중심이 메레 중심보다 바깥으로 나간 거리(mm) */
  beadOffsetMm: number
  beadRadiusMm: number
  /** 레일 윗면 높이(mm, 거들면 기준) */
  railTopY: number
}

/**
 * 헤일로 — 센터 스톤 윤곽을 그대로 따라가는 섬세한 파베 링.
 *  · 센터 스톤 거들에 맞닿도록 메레 중심 고리(offset = d/2 + 0.04)를 잡고
 *  · 둘레 길이에 맞춰 메레를 서로 맞닿게 배치한 뒤
 *  · 메레 사이마다 공유 비드(프롱) 하나를 **바깥 테두리(outer rim)** 에 세워
 *    두 스톤의 거들 바깥 모서리를 함께 물립니다 — 비드가 안쪽으로 돌지 않습니다.
 */
function buildHalo(params: StoneParams, outline: Outline): { gems: Placed[]; metals: Placed[]; info: HaloInfo } {
  const size = params.sizeMm
  const d = haloMelee(size)
  const inset = d * 0.5 + 0.04
  const path = offsetOutline(outline, inset)
  const per = outlinePerimeter(path)

  // 메레 지름은 하나로 유지하고, 개수를 둘레에 맞춰 정합니다.
  // 뾰족한 팁에서는 같은 지름으로 밀어 넣으면 서로 파고들므로, 이옷 간격이 지름의 82% 보다
  // 좁아지면 한 쌍씩 빼서 팁 약간의 여유만 남깁니다(실제 헤일로도 팁에는 한 칸씩 빕니다).
  const place = (n: number): ReturnType<typeof sampleOutline>[] =>
    Array.from({ length: n }, (_, k) => sampleOutline(path, k / n))
  const minChord = (pts: { x: number; z: number }[]): number => {
    let m = Infinity
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k]
      const b = pts[(k + 1) % pts.length]
      m = Math.min(m, Math.hypot(a.x - b.x, a.z - b.z))
    }
    return m
  }
  let count = clamp(Math.round(per / d), 12, 40)
  if (count % 2 === 1) count += 1
  let at = place(count)
  while (count > 12 && minChord(at) < d * 0.82) {
    count -= 2
    at = place(count)
  }

  const meleeGeo = buildMeleeGeometry(d)
  // 메레는 센터 스톤 거들보다 살짝 낮게(0.1d) 앉혀 센터 스톤이 헤일로 위로 솟아 보이게 합니다.
  const meleeY = -d * 0.1
  const tilt = (5 * Math.PI) / 180
  const gems: Placed[] = []
  for (let k = 0; k < count; k++) {
    const s = at[k]
    // 바깥으로 살짝 기울이기: 접선축 회전(테이블이 센터 스톤 반대쪽을 향하게)
    const axis = new THREE.Vector3(s.nz, 0, -s.nx).normalize()
    const rot = new THREE.Matrix4().makeRotationAxis(axis, tilt)
    gems.push({ geometry: meleeGeo, x: s.x, y: meleeY, z: s.z, rot })
  }

  // 공유 비드(프롱) — 메레 사이마다 하나, 중심이 아니라 **바깥 테두리**에서 두 스톤을 함께 잡습니다.
  // 이웃 두 메레와 같은 거리(√(0.34² + 0.5²)·d)에 두어 거들 바깥 모서리에 살짝 물리고,
  // 아래로는 레일 윗면에 닿아 금속이 이어집니다.
  const beadR = d * 0.16
  const beadOut = d * 0.34
  const beadY = -d * 0.18
  const beadGeo = new THREE.SphereGeometry(beadR, 10, 8)
  const metals: Placed[] = []
  for (let k = 0; k < count; k++) {
    const s = sampleOutline(path, (k + 0.5) / count)
    metals.push({
      geometry: beadGeo,
      x: s.x + s.nx * beadOut,
      y: beadY,
      z: s.z + s.nz * beadOut,
    })
  }

  // 레일 — 메레 파빌리온을 받치는 얇은 금속 띠. 윗면을 거들 아래로 내려 메레를 세워 보이게 하고,
  // 바깥 경계는 메레 바깥면과 거의 맞춥니다(넓적한 접시가 아니라 링).
  const railInner = offsetOutline(outline, -size * 0.02)
  const railOuter = offsetOutline(path, d * 0.46, 1.2)
  const railTop = -d * 0.34
  const railBottom = -d * 0.68
  const gallery = buildBand(
    railInner,
    railOuter,
    offsetOutline(path, d * 0.38, 1.2),
    railInner,
    railBottom,
    railTop,
  )
  const metals2: Placed[] = [
    { geometry: gallery, x: 0, y: 0, z: 0 },
    // 받침은 얕은 오므라드는 갤러리 — 예전처럼 깊은 사발이 되지 않게 0.15d 로 둡니다.
    { geometry: buildSeat(outline, size, railBottom + 0.02, railOuter, 0.15), x: 0, y: 0, z: 0 },
  ]
  return {
    gems,
    metals: [...metals, ...metals2],
    info: {
      meleeMm: d,
      meleeCount: count,
      meleeOffsetMm: inset,
      beadOffsetMm: beadOut,
      beadRadiusMm: beadR,
      railTopY: railTop,
    },
  }
}

export interface ChannelInfo {
  meleeMm: number
  /** 메레 사이 중심 간격(mm) */
  pitchMm: number
  perSide: number
  /** 레일 안쪽 면의 폭 방향 위치(mm) — 메레 거들(0.5d)보다 안쪽이라 거들 가장자리를 물습니다 */
  railInnerZ: number
  railWidthMm: number
  /** 레일 윗면 높이(mm, 거들면 기준) */
  railTopY: number
  railBottomY: number
  /** 첫 메레까지의 거리(mm) */
  firstGapMm: number
  /** 스톤 사이 가로 막대(바) 수 — 바 채널이면 스톤 사이마다 하나 */
  bars: number
  barMm: number
}

/**
 * 채널 — 숄더 양쪽으로 두 개의 금속 레일 사이 홈에 메레 스톤 줄을 물립니다.
 *  · 레일 단면은 밑동이 넓고 윗면이 좁은 테이퍼 + 안쪽으로 살짝 말린 립(lip) —
 *    돌아간 거들 가장자리를 금속이 덮어 스톤이 빠지지 않습니다.
 *  · 레일 안쪽 면은 거들 가장자리보다 0.08d 안쪽으로 물려(립) 스톤이 빠지지 않게 잡습니다.
 *  · 레일은 밴드 표면까지 내려가 밴드와 이어집니다.
 *  · 바 채널(barChannel)은 스톤 사이마다 가로 막대를 세워 스톤을 하나씩 고정합니다.
 */
function buildChannel(
  params: StoneParams,
  lift: number,
  withBars: boolean,
): { gems: Placed[]; metals: Placed[]; info: ChannelInfo } {
  const size = params.sizeMm
  const melee = clamp(size * 0.2, 0.5, 1.2)
  const pitch = melee * (withBars ? 1.22 : 1.08)
  const perSide = 3
  const aspect = stoneShape(params.shape).aspect
  const half = size * aspect * 0.5
  const first = half + melee * 0.5 + 0.22
  const gems: Placed[] = []
  const metals: Placed[] = []
  const meleeGeo = buildMeleeGeometry(melee)

  const railInnerZ = melee * 0.42
  const railW = clamp(melee * 0.45, 0.18, 0.55)
  const railTopY = melee * 0.03
  const railBottomY = -(lift + 0.3)
  const lens = pitch * 1.06
  const lip = Math.min(0.07, melee * 0.06)

  // 테이퍼 레일 단면 — (z, y) 목록. 밑동은 넓고 윗면은 좁으며 톱니가 스톤 쪽으로 말립니다.
  const railProfile = (s: number): Vec2[] => {
    const zIn = s * railInnerZ
    const zOut = s * (railInnerZ + railW)
    return [
      [zIn, railBottomY],
      [zOut, railBottomY],
      [zOut + s * railW * 0.12, railBottomY + (railTopY - railBottomY) * 0.55],
      [zOut - s * railW * 0.04, railTopY],
      [s * (railInnerZ - lip), railTopY + 0.02],
      [zIn, railTopY * 0.55],
    ]
  }
  const unitParts: THREE.BufferGeometry[] = [
    extrudeZ(railProfile(-1), -lens / 2, lens / 2),
    extrudeZ(railProfile(1), -lens / 2, lens / 2),
  ]
  const unitGeo = mergeGeometries(unitParts, false)
  for (const g of unitParts) g.dispose()

  let bars = 0
  const barMm = melee * 0.22
  for (const dir of [-1, 1]) {
    for (let k = 0; k < perSide; k++) {
      const x = dir * (first + pitch * k)
      gems.push({ geometry: meleeGeo, x, y: 0, z: 0 })
      if (unitGeo) metals.push({ geometry: unitGeo, x, y: 0, z: 0 })
    }
    if (withBars && unitGeo) {
      // 스톤 사이 가로 막대 — 레일 높이까지 올라와 스톤 하나씩을 잡습니다.
      for (let k = 0; k < perSide - 1; k++) {
        const x = dir * (first + pitch * (k + 0.5))
        const height = railTopY + melee * 0.18 - railBottomY
        const bar = new THREE.BoxGeometry(barMm, height, railInnerZ * 2 + railW * 1.3)
        bar.translate(0, railBottomY + height / 2, 0)
        metals.push({ geometry: bar, x, y: 0, z: 0 })
        bars++
      }
    }
  }
  return {
    gems,
    metals,
    info: {
      meleeMm: melee,
      pitchMm: pitch,
      perSide,
      railInnerZ,
      railWidthMm: railW,
      railTopY,
      railBottomY,
      firstGapMm: first,
      bars,
      barMm,
    },
  }
}

export interface PaveInfo {
  meleeMm: number
  rows: number
  perRow: number
  total: number
  railWidthMm: number
  railCount: number
  beadRadiusMm: number
  beads: number
  tableProudMm: number
  firstRowZ: number
  lastRowZ: number
  fitsWidth: boolean
  arcDeg: number
}

/**
 * 파베 — 밴드 상단에 2~3줄 메레 스톤을 지그재그로 **파묻고**(플러쉬처럼 자리를 파냄),
 * 양옆 테두리 레일과 스톤 사이 공유 비드로 잡는 세팅(도감 IMG_2454).
 *
 *  · 스톤은 밴드 속에 앉아 테이블만 0.03mm 위로 나오므로 걸리적거리지 않습니다.
 *  · 줄은 폭 방향으로 놓고, 홀수 줄은 반 피치씩 엇갈려 벌집(honeycomb) 배치가 됩니다.
 *  · 테두리 레일은 밴드 바깥면 곡선을 따라가는 원형 돌기 두 줄입니다.
 */
function buildPave(
  params: StoneParams,
  s: SurfaceInfo,
): { gems: MeshPart[]; metals: MeshPart[]; pockets: BandPocket[]; info: PaveInfo; warnings: string[] } {
  const warnings: string[] = []
  const melee = clamp(params.sizeMm, 0.8, 1.6)
  const hw = s.widthMm / 2
  const t = s.thicknessMm
  const Rb = s.outerRadiusMm
  const surfaceAt = (z: number): number => (s.outerRadiusAt ? s.outerRadiusAt(z) : Rb)
  const crownH = melee * 0.155
  const pavH = melee * 0.435
  const tableProud = 0.03
  const seat = crownH - tableProud
  const bore = Math.min(t - 0.28, seat + pavH * 0.92)
  if (seat + pavH * 0.6 > t - 0.2) {
    warnings.push(
      `파베: 메레 ${melee.toFixed(2)}mm 의 파빌리온이 밴드 두께 ${t.toFixed(1)}mm 를 넘칩니다 — 스톤을 작게(1.5mm 이하)하거나 밴드를 두껍게 해 주세요.`,
    )
  }

  const railR = clamp(melee * 0.15, 0.1, 0.22)
  const railZ = hw - railR * 1.55
  const fieldHalf = Math.max(0, railZ - railR * 1.7 - melee * 0.52)

  let rows = s.widthMm >= 3.6 ? 3 : 2
  if (!(fieldHalf > 0)) {
    rows = 1
    warnings.push(`파베: 밴드 폭 ${s.widthMm.toFixed(1)}mm 가 메레 ${melee.toFixed(2)}mm 두 줄을 담기엔 좁습니다.`)
  } else if (rows === 3 && fieldHalf * 2 < melee * 1.7) {
    rows = 2
  }
  const rowZ: number[] = []
  if (rows === 1) rowZ.push(0)
  else if (rows === 2) rowZ.push(-fieldHalf * 0.62, fieldHalf * 0.62)
  else rowZ.push(-fieldHalf, 0, fieldHalf)

  const perRow = clamp(Math.round(params.count) + 5, 6, 12)
  const pitch = melee * 1.14
  const stepRad = pitch / Math.max(2, Rb)
  const arc = (perRow - 1) * stepRad
  if (arc > Math.PI * 0.9) {
    warnings.push(`파베: ${perRow}개씩 ${rows}줄은 밴드 원주를 넘어섭니다 — 스톤을 줄여 주세요.`)
  }

  const meleeGeo = buildMeleeGeometry(melee)
  const gems: MeshPart[] = []
  const metals: MeshPart[] = []
  const pockets: BandPocket[] = []
  const centres: { theta: number; z: number }[] = []

  for (let r = 0; r < rows; r++) {
    const z = rowZ[r]
    const stagger = r % 2 === 1 ? stepRad * 0.5 : 0
    const radius = surfaceAt(z) - seat
    for (let k = 0; k < perRow; k++) {
      const theta = (k - (perRow - 1) / 2 + (stagger ? 0.5 : 0)) * stepRad
      gems.push({ geometry: meleeGeo, matrix: ringMatrix(theta, radius, 0, 0, z) })
      centres.push({ theta, z })
      // 자리(pocket) — 거들 가장자리보다 0.02mm 안쪽까지 파서 금속이 스톤을 물게 합니다.
      pockets.push({
        theta,
        z,
        radiusAt: () => melee / 2 - 0.02,
        depthAt: (frac: number) => {
          const f = clamp(frac, 0, 1)
          const tOut = clamp(((1 - f) * melee) / 0.35, 0, 1)
          const outer = seat * tOut * tOut * (3 - 2 * tOut)
          const tBore = clamp((1 - f) / 0.5, 0, 1)
          const b = bore * tBore * tBore * (3 - 2 * tBore)
          return Math.max(outer, b)
        },
        wallMm: melee * 0.3,
        axialLimit: Math.max(0.4, hw - 0.08),
      })
    }
  }

  // 테두리 레일 — 스톤 필드 양옆으로 밴드 곡선을 따라가는 원형 돌기
  const thetaMin = -arc / 2 - stepRad * 1.1
  const thetaMax = arc / 2 + stepRad * 1.1
  const steps = Math.max(12, Math.round((thetaMax - thetaMin) * Rb * 2.5))
  const railGeos = [-1, 1].map((sz) => buildArcRidge(surfaceAt, sz * railZ, thetaMin, thetaMax, railR, steps))
  for (const g of railGeos) metals.push({ geometry: g, matrix: new THREE.Matrix4() })

  // 공유 비드 — 이웃한 스톤(같은 줄·윗줄) 사이 중점에 하나, 두 거들을 함께 물립니다.
  // (개수가 수십 개라 메쉬 하나로 합쳐 그립니다 — 드로우콜을 아끼기 위해)
  const beadR = Math.max(0.09, melee * 0.12)
  const beadGeo = new THREE.SphereGeometry(beadR, 10, 8)
  const seen = new Set<string>()
  const beadParts: THREE.BufferGeometry[] = []
  let beads = 0
  for (let i = 0; i < centres.length; i++) {
    for (let j = i + 1; j < centres.length; j++) {
      const a = centres[i]
      const b = centres[j]
      const dth = (a.theta - b.theta) * Rb
      const dist = Math.hypot(dth, a.z - b.z)
      if (dist > pitch * 1.08) continue
      const theta = (a.theta + b.theta) / 2
      const z = (a.z + b.z) / 2
      const key = `${theta.toFixed(3)}:${z.toFixed(3)}`
      if (seen.has(key)) continue
      seen.add(key)
      beadParts.push(beadGeo.clone().applyMatrix4(ringMatrix(theta, surfaceAt(z) + beadR * 0.25, 0, 0, z)))
      beads++
    }
  }
  beadGeo.dispose()
  if (beadParts.length) {
    const merged = mergeGeometries(beadParts, false)
    for (const g of beadParts) g.dispose()
    if (merged) metals.push({ geometry: merged, matrix: new THREE.Matrix4() })
  }

  const fitsWidth = s.widthMm >= melee * (rows === 1 ? 1.2 : 1.6)
  return {
    gems,
    metals,
    pockets,
    warnings,
    info: {
      meleeMm: melee,
      rows,
      perRow,
      total: gems.length,
      railWidthMm: railR * 2,
      railCount: railGeos.length,
      beadRadiusMm: beadR,
      beads,
      tableProudMm: tableProud,
      firstRowZ: rowZ[0],
      lastRowZ: rowZ[rowZ.length - 1],
      fitsWidth,
      arcDeg: ((thetaMax - thetaMin) * 180) / Math.PI,
    },
  }
}

export interface SharedProngInfo {
  stoneCount: number
  /** 이웃 스톤 사이에 선 공유 프롱 수(한 쌍 = 2개) */
  sharedPairs: number
  endProngs: number
  pitchMm: number
  gapMm: number
  postRmm: number
  barSpanMm: number
  rowArcMm: number
}

/**
 * 공유 프롱 — 스톤을 한 줄로 세우고 이웃한 두 스톤이 프롱 한 쌍(가로 막대 포함)을 함께 씁니다.
 * 도감(IMG_2458)의 Shared Prong 처럼 금속이 '덤벨' 모양으로 스톤 사이에 걸립니다.
 */
function buildSharedProng(
  params: StoneParams,
  s: SurfaceInfo,
  lift: number,
): { gems: MeshPart[]; metals: MeshPart[]; info: SharedProngInfo; warnings: string[] } {
  const warnings: string[] = []
  const size = params.sizeMm
  const n = clamp(Math.round(params.count), 2, 9)
  if (Math.round(params.count) < 2) {
    warnings.push('공유 프롱은 스톤이 2개 이상이어야 합니다 — 스톤 개수를 2개 이상으로 두었습니다.')
  }
  const aspect = stoneShape(params.shape).aspect
  const gap = clamp(size * 0.1, 0.12, 0.34)
  const pitch = size * aspect + gap
  const postR = clamp(gap * 0.5 + 0.05, 0.1, 0.26)
  const crownH = size * (stoneShape(params.shape).cut === 'step' ? 0.17 : 0.155)
  const Rb = s.outerRadiusMm
  const radius = Rb + lift
  const yBand = -lift

  const gemGeo = buildGemGeometry(params.shape, size)
  const gems: MeshPart[] = []
  const metals: MeshPart[] = []
  const post = (x: number, z: number, top: number): THREE.BufferGeometry => {
    const y0 = yBand - 0.12
    const y1 = top
    const dome = postR * 1.05
    const profile: THREE.Vector2[] = [
      new THREE.Vector2(0, y0),
      new THREE.Vector2(postR, y0),
      new THREE.Vector2(postR * 0.95, y1 - dome * 0.45),
      new THREE.Vector2(postR * 0.9, y1),
      new THREE.Vector2(postR * 0.56, y1 + dome * 0.8),
      new THREE.Vector2(0, y1 + dome),
    ]
    const geo = new THREE.LatheGeometry(profile, 12)
    geo.translate(0, 0, z)
    return orientRadial(geo, x, radius)
  }
  const bar = (x: number, y: number, len: number): THREE.BufferGeometry => {
    const a = localToRing(x, y, -len / 2, radius)
    const b = localToRing(x, y, len / 2, radius)
    return rod(a, b, postR * 0.62)
  }

  const xs: number[] = []
  for (let k = 0; k < n; k++) xs.push((k - (n - 1) / 2) * pitch)
  for (const x of xs) gems.push({ geometry: gemGeo, matrix: ringMatrix(0, radius, x, 0, 0) })

  const zOff = size * 0.36
  const topY = crownH * 0.42
  const parts: THREE.BufferGeometry[] = []
  // 이웃 스톤 사이 한 쌍의 프롱 + 가로 막대 (공유 프롱)
  for (let k = 0; k < n - 1; k++) {
    const x = (xs[k] + xs[k + 1]) / 2
    for (const sz of [-1, 1]) parts.push(post(x, sz * zOff, topY))
    parts.push(bar(x, topY - postR * 0.35, zOff * 2))
  }
  // 줄 끝 스톤 바깥면 프롱 (바깥쪽으로 살짝 기울지 않고 수직)
  for (const dir of [-1, 1]) {
    const x = dir * (xs[n - 1] + size * aspect * 0.5 + postR * 0.9)
    for (const sz of [-1, 1]) parts.push(post(x, sz * zOff * 0.92, topY * 0.96))
  }
  const merged = mergeGeometries(parts, false)
  for (const g of parts) g.dispose()
  if (merged) metals.push({ geometry: merged, matrix: new THREE.Matrix4() })

  const rowArc = pitch * (n - 1) + size * aspect
  if (rowArc > Math.PI * Rb * 0.95) {
    warnings.push(`공유 프롱: 스톤 ${n}개 줄이 밴드 둘레를 넘습니다 — 개수를 줄이거나 스톤을 작게 해 주세요.`)
  }
  return {
    gems,
    metals,
    warnings,
    info: {
      stoneCount: n,
      sharedPairs: n - 1,
      endProngs: 4,
      pitchMm: pitch,
      gapMm: gap,
      postRmm: postR,
      barSpanMm: zOff * 2,
      rowArcMm: rowArc,
    },
  }
}

/** 스톤 로컬 (x,y,z) → 반지 좌표 — x 는 반지름 radius 에서의 호길이 오프셋입니다. */
function localToRing(x: number, y: number, z: number, radius: number): THREE.Vector3 {
  const ang = x / radius
  return new THREE.Vector3(Math.sin(ang) * (radius + y), Math.cos(ang) * (radius + y), z)
}

/** 로컬 +Y 축이 그 위치의 방사방향이 되도록 돌려 반지 좌표에 놓습니다(포스트·레일용). */
function orientRadial(geo: THREE.BufferGeometry, x: number, radius: number): THREE.BufferGeometry {
  const ang = x / radius
  const u = new THREE.Vector3(Math.sin(ang), Math.cos(ang), 0)
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), u))
  const pos = new THREE.Vector3(Math.sin(ang) * radius, Math.cos(ang) * radius, 0)
  geo.translate(pos.x, pos.y, pos.z)
  return geo
}

/** 두 점을 잇는 원기둥 막대(스톤 로컬 좌표) */
function rod(a: THREE.Vector3, b: THREE.Vector3, r: number): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a)
  const len = Math.max(0.05, dir.length())
  const g = new THREE.CylinderGeometry(r, r, len, 10, 1, false)
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize()))
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
  return g
}

export interface TrellisInfo {
  stoneCount: number
  pitchMm: number
  bars: number
  posts: number
  rowArcMm: number
}

/**
 * 트렐리스 — 스톤을 한 줄로 세우고, 이웃한 스톤 사이를 X자로 교차하는 지지대가 감싸 잡습니다.
 *  · 지지대는 한쪽 스톤의 아래 거들에서 이웃 스톤의 위 거들로 비스듬히 올라가 두 줄이 교차합니다(격자 창).
 *  · 양 끝 스톤은 밴드에서 올라온 포스트(프롱) 두 쌍이 잡습니다.
 */
function buildTrellis(
  params: StoneParams,
  s: SurfaceInfo,
  lift: number,
): { gems: MeshPart[]; metals: MeshPart[]; info: TrellisInfo; warnings: string[] } {
  const warnings: string[] = []
  const size = params.sizeMm
  const aspect = stoneShape(params.shape).aspect
  const requested = Math.round(params.count)
  const n = clamp(requested, 3, 9)
  if (requested < 3) warnings.push('트렐리스는 3석 구조입니다 — 스톤 개수를 3개로 맞췄습니다.')
  const gap = clamp(size * 0.2, 0.3, 0.8)
  const pitch = size * aspect + gap
  const crownH = size * (stoneShape(params.shape).cut === 'step' ? 0.17 : 0.155)
  const Rb = s.outerRadiusMm
  const radius = Rb + lift
  const yBand = -lift
  const zOff = size * 0.4
  const postR = clamp(size * 0.075, 0.12, 0.3)

  const gemGeo = buildGemGeometry(params.shape, size)
  const gems: MeshPart[] = []
  const xs: number[] = []
  for (let k = 0; k < n; k++) xs.push((k - (n - 1) / 2) * pitch)
  for (const x of xs) gems.push({ geometry: gemGeo, matrix: ringMatrix(0, radius, x, 0, 0) })

  const parts: THREE.BufferGeometry[] = []
  // 양 끝 스톤 바깥면 포스트 — 거들 모서리를 물도록 안쪽으로 살짝 기웁니다.
  for (const dir of [-1, 1]) {
    const xb = dir * (xs[n - 1] + (size * aspect) / 2 + postR * 1.1)
    const xt = dir * (xs[n - 1] + (size * aspect) / 2 * 0.94)
    for (const sz of [-1, 1]) {
      const a = localToRing(xb, yBand - 0.12, sz * zOff * 0.95, radius)
      const b = localToRing(xt, crownH * 0.44, sz * zOff * 0.86, radius)
      parts.push(rod(a, b, postR))
      const ball = new THREE.SphereGeometry(postR * 1.15, 10, 8)
      ball.translate(b.x, b.y, b.z)
      parts.push(ball)
    }
  }
  // 이웃 스톤 사이 X자 지지대
  const yLow = -crownH * 0.55
  const yHigh = crownH * 0.46
  let bars = 0
  for (let k = 0; k < n - 1; k++) {
    const xa = xs[k] + ((size * aspect) / 2) * 0.18
    const xb = xs[k + 1] - ((size * aspect) / 2) * 0.18
    const A = (y: number, z: number) => localToRing(xa, y, z, radius)
    const B = (y: number, z: number) => localToRing(xb, y, z, radius)
    parts.push(rod(A(yLow, -zOff), B(yHigh, zOff), postR * 0.82))
    parts.push(rod(A(yLow, zOff), B(yHigh, -zOff), postR * 0.82))
    parts.push(rod(A(yHigh, -zOff), B(yLow, zOff), postR * 0.82))
    parts.push(rod(A(yHigh, zOff), B(yLow, -zOff), postR * 0.82))
    bars += 4
  }
  const merged = mergeGeometries(parts, false)
  for (const g of parts) g.dispose()
  const metals: MeshPart[] = merged ? [{ geometry: merged, matrix: new THREE.Matrix4() }] : []
  // 스톤마다 얕은 받침 — X 지지대와 함께 스톤을 바닥에서 받칩니다.
  const seatGeo = buildSeat(stoneOutlineMm(params.shape, size), size, -crownH * 0.16, undefined, 0.16)
  for (const x of xs) metals.push({ geometry: seatGeo, matrix: ringMatrix(0, radius, x, 0, 0) })

  const rowArc = pitch * (n - 1) + size * aspect
  if (rowArc > Math.PI * Rb * 0.95) {
    warnings.push(`트렐리스: 스톤 ${n}개 줄이 밴드 둘레를 넘습니다 — 개수를 줄이거나 스톤을 작게 해 주세요.`)
  }
  return {
    gems,
    metals,
    warnings,
    info: { stoneCount: n, pitchMm: pitch, bars, posts: 4, rowArcMm: rowArc },
  }
}

/** 브리지 액센트용 작은 베젤 컵 — 메레 스톤을 밴드 위에 앉히는 얇은 금속 테 */
export function accentCup(sizeMm: number): THREE.BufferGeometry {
  const d = sizeMm
  const outline = stoneOutlineMm('round', d)
  const wall = clamp(d * 0.16, 0.1, 0.24)
  const cut: StoneCut = 'brilliant'
  const crownOff = (y: number): number => (crownFactor(cut, y, d) - 1) * (d / 2)
  return buildRibbon([
    { pts: offsetOutline(outline, -0.015), y: -d * 0.6 },
    { pts: offsetOutline(outline, wall * 0.55), y: -d * 0.6 },
    { pts: offsetOutline(outline, wall), y: -d * 0.06 },
    { pts: offsetOutline(outline, crownOff(d * 0.03) + wall * 0.55), y: d * 0.03 },
    { pts: offsetOutline(outline, crownOff(d * 0.012) - 0.01), y: d * 0.012 },
  ])
}

/**
 * 베젤 — 스톤 윤곽을 그대로 따라가는 **테이퍼 콜렛 + 말린 테두리(rolled rim)**.
 *
 *  · 밑동은 밴드로 넓게 이어지고, 중간은 거들까지 오므라들며,
 *  · 윗면은 거들 가장자리를 살짝 넘어 안으로 말려 들어가 스톤을 물고 있습니다(실물 베젤).
 *  · 벽 두께는 0.26~0.5mm 범위(실무 비례)이며 페어·마퀴즈 팁에서도 마이터 보정으로 일정합니다.
 */
function buildBezelParts(params: StoneParams, outline: Outline, bandY?: (z: number) => number, minY = -Infinity): Placed[] {
  const size = params.sizeMm
  const wall = clamp(size * 0.062, 0.26, 0.5)
  const yBottom = -size * 0.27
  const inner = offsetOutline(outline, -0.02)
  const cut = stoneShape(params.shape).cut
  /** 높이 y 에서 크라운 표면이 거들 윤곽선에서 안쪽으로 물러난 거리(mm) */
  const crownOff = (y: number): number => (crownFactor(cut, y, size) - 1) * (size / 2)
  // 밑동 고리는 밴드 단면을 따라 점마다 높이를 잡습니다(밴드에 빈틈없이 안착).
  const baseY = (pts: Vec2[]): number[] =>
    pts.map(([, z]) => (bandY ? Math.min(yBottom, bandY(z) - 0.08) : yBottom))
  const ringB1 = offsetOutline(outline, wall * 0.5)
  const ringB2 = offsetOutline(outline, wall * 0.86)
  // 단면이 도는 순서: 안쪽 밑동 → 바깥 밑동 → 배 → 거들 → 말린 테두리 → 크라운을 무는 끝 → 안쪽
  const rings: Ring[] = [
    { pts: inner, y: baseY(inner).map((v) => Math.max(minY, v)) },
    { pts: ringB1, y: baseY(ringB1).map((v) => Math.max(minY, v)) },
    { pts: ringB2, y: ringB2.map(([, z]) => Math.max(minY, bandY ? Math.min(-size * 0.16, bandY(z) + size * 0.02) : -size * 0.16)) },
    { pts: offsetOutline(outline, wall * 0.98), y: -size * 0.01 },
    { pts: offsetOutline(outline, crownOff(size * 0.02) + wall * 0.62), y: size * 0.02 },
    { pts: offsetOutline(outline, crownOff(size * 0.05) + wall * 0.08), y: size * 0.05 },
    { pts: offsetOutline(outline, crownOff(size * 0.015) - 0.012), y: size * 0.015 },
  ]
  return [
    { geometry: buildRibbon(rings), x: 0, y: 0, z: 0 },
    { geometry: buildSeat(outline, size, -size * 0.03, offsetOutline(outline, wall * 0.9), 0.22, minY), x: 0, y: 0, z: 0 },
  ]
}

/**
 * 하프 베젤 — 폭 방향(±z) 두 쪽만 곡선 벽으로 감싸고 앞뒤(접선 방향)는 열어 둡니다.
 * 벽은 밴드 곡면까지 내려가 안착하고, 스톤 아래에는 얇은 받침(시트)을 둡니다.
 */
function buildHalfBezelParts(params: StoneParams, outline: Outline, bandY?: (z: number) => number, minY = -Infinity): Placed[] {
  const size = params.sizeMm
  const wall = clamp(size * 0.062, 0.26, 0.5)
  const yb = (z: number): number => Math.max(minY, bandY ? Math.min(-size * 0.2, bandY(z) - 0.1) : -size * 0.2)
  const parts: Placed[] = [
    { geometry: buildArcWall(outline, size, wall, 0.09, 0.41, yb), x: 0, y: 0, z: 0 },
    { geometry: buildArcWall(outline, size, wall, 0.59, 0.91, yb), x: 0, y: 0, z: 0 },
    { geometry: buildSeat(outline, size, -size * 0.04, offsetOutline(outline, wall * 0.9), 0.2, minY), x: 0, y: 0, z: 0 },
  ]
  return parts
}

/* ── 배치 ──────────────────────────────────────────────────── */

/** 로컬 (x,y,z) → 반지 좌표. 접선 오프셋 x 는 각도 차이로 환산합니다. */
export function ringMatrix(
  theta: number,
  radius: number,
  x: number,
  y: number,
  z: number,
  rot?: THREE.Matrix4,
): THREE.Matrix4 {
  const ang = theta + x / Math.max(1, radius)
  const u = new THREE.Vector3(Math.sin(ang), Math.cos(ang), 0) // 방사방향
  const w = new THREE.Vector3(Math.cos(ang), -Math.sin(ang), 0) // 접선방향
  const zAxis = new THREE.Vector3().crossVectors(w, u)
  const m = new THREE.Matrix4().makeBasis(w, u, zAxis)
  if (rot) m.multiply(rot)
  const pos = u.multiplyScalar(radius + y).add(new THREE.Vector3(0, 0, z))
  m.setPosition(pos)
  return m
}

/** (z, y) 단면을 x 축으로 밀어 만든 각기둥 — 채널 레일처럼 길게 뻗은 금속부 */
function extrudeZ(profile: Vec2[], x0: number, x1: number): THREE.BufferGeometry {
  const n = profile.length
  const positions: number[] = []
  const indices: number[] = []
  for (let s = 0; s < 2; s++) {
    const x = s === 0 ? x0 : x1
    for (const p of profile) positions.push(x, p[1], p[0])
  }
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n
    indices.push(i, i2, n + i, i2, n + i2, n + i)
  }
  // 양 끝 캡 — 단면 도심에서 부채꼴로 닫습니다(수밀).
  const cz = profile.reduce((s, p) => s + p[0], 0) / n
  const cy = profile.reduce((s, p) => s + p[1], 0) / n
  for (const side of [0, 1]) {
    const x = side === 0 ? x0 : x1
    const ci = positions.length / 3
    positions.push(x, cy, cz)
    const base = side * n
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n
      if (side === 0) indices.push(ci, base + i2, base + i)
      else indices.push(ci, base + i, base + i2)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setIndex(indices)
  outward(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/**
 * 둘레를 따라 놓인 원형 돌기(레일) — 파베 테두리처럼 밴드 표면을 따라 길게 돌출된 금속.
 * surfaceR(a) 는 축방향 위치 a 에서 밴드 바깥면의 반지름(mm)입니다.
 */
function buildArcRidge(
  surfaceR: (a: number) => number,
  z: number,
  theta0: number,
  theta1: number,
  radius: number,
  steps: number,
  segs = 8,
): THREE.BufferGeometry {
  const positions: number[] = []
  const indices: number[] = []
  const cols = steps + 1
  for (let i = 0; i < cols; i++) {
    const theta = theta0 + ((theta1 - theta0) * i) / steps
    const sin = Math.sin(theta)
    const cos = Math.cos(theta)
    for (let k = 0; k < segs; k++) {
      const ang = (k / segs) * Math.PI * 2
      const r = surfaceR(z) - radius * 0.42 + radius * Math.cos(ang)
      const a = z + radius * Math.sin(ang)
      positions.push(r * sin, r * cos, a)
    }
  }
  for (let i = 0; i < steps; i++) {
    for (let k = 0; k < segs; k++) {
      const k2 = (k + 1) % segs
      const a = i * segs + k
      const b = i * segs + k2
      const c = (i + 1) * segs + k2
      const d = (i + 1) * segs + k
      indices.push(a, b, d, b, c, d)
    }
  }
  // 양 끝 캡
  for (const i of [0, steps]) {
    const theta = theta0 + ((theta1 - theta0) * i) / steps
    const ci = positions.length / 3
    const r = surfaceR(z) - radius * 0.42
    positions.push(r * Math.sin(theta), r * Math.cos(theta), z)
    const base = i * segs
    for (let k = 0; k < segs; k++) {
      const k2 = (k + 1) % segs
      if (i === 0) indices.push(ci, base + k2, base + k)
      else indices.push(ci, base + k, base + k2)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setIndex(indices)
  outward(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/** 밴드 표면 정보 — 파베·공유 프롱처럼 밴드 위에 직접 얹는 세팅이 씁니다. */
export interface SurfaceInfo {
  /** 밴드 최대 바깥 반지름(mm) */
  outerRadiusMm: number
  /** 축방향 위치 a(mm)에서의 바깥면 반지름(mm) — 없으면 최대 반지름으로 봅니다 */
  outerRadiusAt?: (a: number) => number
  widthMm: number
  thicknessMm: number
}

/** 부품 하나가 스톤 로컬 +x(접선) 방향으로 차지하는 최대 반경(mm) */
function partExtentX(p: Placed): number {
  const geo = p.geometry
  geo.computeBoundingBox()
  const bb = geo.boundingBox
  if (!bb) return Math.abs(p.x)
  const v = new THREE.Vector3()
  let m = 0
  for (const x of [bb.min.x, bb.max.x]) {
    for (const y of [bb.min.y, bb.max.y]) {
      for (const z of [bb.min.z, bb.max.z]) {
        v.set(x, y, z)
        if (p.rot) v.applyMatrix4(p.rot)
        m = Math.max(m, Math.abs(v.x + p.x))
      }
    }
  }
  return m
}

export interface BrightCutInfo extends FlushInfo {
  /** 네 모서리 비드 프롱 수 */
  beads: number
}

export interface SettingInfo {
  channel?: ChannelInfo
  halo?: HaloInfo
  prongs?: ProngInfo
  flush?: FlushInfo
  brightCut?: BrightCutInfo
  pave?: PaveInfo
  sharedProng?: SharedProngInfo
  trellis?: TrellisInfo
}

/** 플러쉬 세팅 — 테이블이 밴드 표면보다 살짝 위로 나오는 정도(mm) */
export const FLUSH_TABLE_PROUD_MM = 0.05

export interface FlushInfo {
  /** 테이블이 밴드 바깥면보다 위로 나온 높이(mm) */
  tableProudMm: number
  /** 거들이 얹히는 받침 높이(밴드 표면 아래 mm) */
  seatDepthMm: number
  /** 파빌리온 보어 바닥까지 깊이(밴드 표면 아래 mm) */
  boreDepthMm: number
  /** 자리 가장자리에서 표면까지 되메우는 폭(mm) */
  rimWidthMm: number
  /** 스톤 전체 깊이가 밴드 두께 안에 들어가는지 */
  fitsBand: boolean
  /** 스톤 폭이 밴드 폭 안에 들어가는지 */
  fitsWidth: boolean
  /** 이 밴드 두께에서 플러쉬가 가능한 최대 스톤 지름(mm) */
  maxStoneMm: number
}

/**
 * 브릴리언트·스텝·캐보션 컷에서 반지름 비율(거들 = 1)이 frac 이 되는 크라운 높이(mm).
 * crownFactor 의 역함수 — 플러쉬 세팅의 베어링 콘(카운터싱크)을 깔 때 씁니다.
 */
export function crownHeightAtFactor(cut: StoneCut, frac: number, sizeMm: number): number {
  const f = clamp(frac, 0.02, 1)
  if (cut === 'step') return Math.min(1, (1 - f) / 0.24) * sizeMm * 0.17
  if (cut === 'cabochon') return Math.sqrt(Math.max(0, 1 - f * f)) * sizeMm * 0.42
  const h = sizeMm * 0.155
  const star = h * 0.52
  if (f >= 0.79) return Math.min(1, (1 - f) / 0.21) * star
  if (f <= 0.56) return h
  return star + ((0.79 - f) / 0.23) * (h - star)
}

export function buildStones(
  params: StoneParams,
  ring: {
    outerRadiusMm: number
    profileRadial?: number
    widthMm?: number
    thicknessMm?: number
    /** 축방향 위치 a(mm)에서의 밴드 바깥면 반지름 — 파베·난집이 밴드 곡면을 따라가려면 필요합니다 */
    outerRadiusAt?: (axialMm: number) => number
    /** 축방향 위치 a(mm)에서의 밴드 바깥면 높이(스톤 로컬 y) — 주면 가장 정확합니다 */
    bandSurfaceY?: (axialMm: number) => number
  },
): StoneLayout {
  const warnings: string[] = []
  const Rb = ring.outerRadiusMm
  const spec = stoneShape(params.shape)
  const count = Math.max(0, Math.min(9, Math.round(params.count)))
  const aspect = spec.aspect

  if (count === 0) {
    return {
      gems: [],
      metals: [],
      warnings,
      stoneFootprintMm: params.sizeMm * aspect,
      stepDeg: 0,
      info: {},
      pockets: [],
    }
  }

  // 예전 저장값(prong4·prong6)은 바스켓 + 프롱 개수로 옮겨 그립니다(불러오기 호환).
  const legacy = params.setting === 'prong4' ? 4 : params.setting === 'prong6' ? 6 : 0
  const sp: StoneParams = legacy
    ? { ...params, setting: 'basket', prongCount: asProngCount(legacy) }
    : params
  const setting = sp.setting
  const d = sp.sizeMm
  const outline = stoneOutlineMm(sp.shape, d)
  const gemGeo = buildGemGeometry(sp.shape, d)
  const ext = outlineExtents(outline)

  // 스톤 파빌리온(아랫면)이 밴드 안쪽(손가락 면)을 뚫지 않도록 필요한 만큼 띄웁니다.
  const pavH = d * (spec.cut === 'step' ? 0.43 : spec.cut === 'cabochon' ? 0.12 : 0.435)
  const radial = ring.profileRadial ?? 1.8
  const isBandSeated = setting === 'flush' || setting === 'brightCut'
  const crownH = crownHeight(spec.cut, d)
  /** 테이블이 밴드 표면보다 나온 정도(mm) — 플러쉬는 살짝 위, 브라이트 컷은 살짝 아래 */
  const tableProud = setting === 'brightCut' ? -0.04 : FLUSH_TABLE_PROUD_MM
  /** 플러쉬·브라이트 컷 — 거들면이 밴드 표면 아래로 들어가는 깊이 */
  const seatSurfaceY = crownH - tableProud
  const halfWidth = Math.max(1.2, (ring.widthMm ?? 4) / 2)
  const thickness = ring.thicknessMm ?? 1.8
  const innerRadius = Math.max(0.5, Rb - radial)
  // 페그 헤드는 스톤을 높이 띄우고, 브리지 액센트는 아래에 포인트 스톤 자리를 만듭니다.
  const extraLift = setting === 'pegHead' ? d * 0.16 : setting === 'bridgeAccent' ? d * 0.06 : 0
  const prongHead = usesProngs(setting)
  let lift = isBandSeated
    ? -seatSurfaceY
    : Math.max(0.08, d * 0.06, pavH - radial + 0.12, prongHead ? d * 0.4 : 0) + extraLift
  if (isBandSeated) {
    // 밴드가 얇아 파빌리온이 손가락 구멍까지 내려가면 스톤을 조금 띄워 뚫지 않게 합니다.
    const needLift = pavH + innerRadius + 0.12 - Rb
    if (needLift > lift + 1e-6) {
      warnings.push(
        `${setting === 'brightCut' ? '브라이트 컷' : '플러쉬'}: ${d.toFixed(1)}mm 스톤의 파빌리온이 밴드 두께 ${thickness.toFixed(1)}mm 를 넘어 스톤을 ${(needLift - lift).toFixed(2)}mm 높였습니다 — 밴드를 두껍게 하거나 스톤을 작게 해 주세요.`,
      )
      lift = needLift
    }
  }
  /** 어떤 금속 부품도 이 높이 아래로 내려가면 손가락 구멍(내경)을 뚫습니다. */
  const minMetalY = innerRadius + 0.12 - Rb - lift
  /** 자리를 파는 깊이 — 거들이 밴드 표면 아래로 들어간 깊이(스톤을 띄웠으면 얕아짐) */
  const seatDepth = Math.max(0.06, -lift)
  /** 밴드 바깥면 높이(스톤 로컬 y) — 축방향 z 별로 반지 단면을 따라갑니다. */
  const bandY = (z: number): number => {
    if (ring.bandSurfaceY) return ring.bandSurfaceY(z) - lift
    if (ring.outerRadiusAt) return ring.outerRadiusAt(z) - Rb - lift
    const k = Math.min(1, Math.abs(z) / halfWidth)
    return -lift - thickness * 0.6 * (1 - Math.sqrt(Math.max(0, 1 - k * k)))
  }

  // 굵은 프롱은 스톤을 덮어 버립니다 — 실무 비례로 줄였다고 알려 줍니다.
  if (usesProngs(setting) && sp.prongMm > d * 0.35) {
    warnings.push(
      `프롱 지름 ${sp.prongMm.toFixed(2)}mm 가 스톤 ${d.toFixed(1)}mm 에 비해 굵어 실무 비례(${(d * 0.34).toFixed(2)}mm)로 맞춰 그렸습니다.`,
    )
  }

  // 세팅 하나를 먼저 만들고, 실제로 차지하는 접선 반폭을 재서 스톤 사이 간격을 정합니다.
  let settingGems: Placed[] = []
  let settingMetals: Placed[] = []
  const info: SettingInfo = {}

  const axLimit = Math.max(0.5, halfWidth - 0.15)

  // ── 밴드에 직접 얹는 세팅(파베·공유 프롱·트렐리스)은 각도 배치 루프를 거치지 않습니다 ──
  if (setting === 'pave' || setting === 'sharedProng' || setting === 'trellis') {
    const surface: SurfaceInfo = {
      outerRadiusMm: Rb,
      outerRadiusAt: ring.outerRadiusAt,
      widthMm: ring.widthMm ?? 4,
      thicknessMm: ring.thicknessMm ?? 1.8,
    }
    if (setting === 'pave') {
      const p = buildPave(sp, surface)
      warnings.push(...p.warnings)
      return {
        gems: p.gems,
        metals: p.metals,
        warnings,
        stoneFootprintMm: p.info.meleeMm * p.info.rows,
        stepDeg: 0,
        info: { pave: p.info },
        pockets: p.pockets,
      }
    }
    if (setting === 'sharedProng') {
      const q = buildSharedProng(sp, surface, lift)
      warnings.push(...q.warnings)
      return {
        gems: q.gems,
        metals: q.metals,
        warnings,
        stoneFootprintMm: q.info.pitchMm * (q.info.stoneCount - 1) + d,
        stepDeg: 0,
        info: { sharedProng: q.info },
        pockets: [],
      }
    }
    const t = buildTrellis(sp, surface, lift)
    warnings.push(...t.warnings)
    return {
      gems: t.gems,
      metals: t.metals,
      warnings,
      stoneFootprintMm: t.info.pitchMm * (t.info.stoneCount - 1) + d,
      stepDeg: 0,
      info: { trellis: t.info },
      pockets: [],
    }
  }

  // ── 플러쉬·브라이트 컷 — 밴드에 자리(pocket)를 파고 스톤을 앉힙니다 ──
  const flushRim = clamp(d * 0.22, 0.45, 0.9)
  const flushSeat = seatDepth + 0.1
  const flushBore = clamp(seatDepth + pavH * 0.95, flushSeat, Math.max(flushSeat, thickness - 0.22))
  const flushRadiusAt = (phi: number): number => {
    // 스톤 거들보다 살짝 안쪽(−0.03mm)까지 자리를 내어 금속이 거들 모서리를 덮게 합니다.
    return outlineRadiusAt(outline, phi) - 0.03
  }
  const flushDepthAt = (frac: number): number => {
    const f = clamp(frac, 0, 1)
    const tOut = clamp(((1 - f) * d) / Math.max(0.15, flushRim), 0, 1)
    const outer = flushSeat * tOut * tOut * (3 - 2 * tOut)
    const tBore = clamp((1 - f) / 0.5, 0, 1)
    const b = flushBore * tBore * tBore * (3 - 2 * tBore)
    return Math.max(outer, b)
  }

  // 브라이트 컷 — 넓은 모따기(브라이트 컷) 홈 + 네 모서리 비드 프롱
  const bcRimW = clamp(d * 0.34, 0.55, 1.3)
  const bcSeat = seatDepth
  const bcBore = clamp(seatDepth + pavH * 0.92, bcSeat, Math.max(bcSeat, thickness - 0.22))
  const bcFs = (d / 2) / (d / 2 + bcRimW)
  const bcRadiusAt = (phi: number): number => {
    // 살짝 각진 테두리(초타원) — 사각 홈에 가까운 브라이트 컷 느낌
    const c = Math.abs(Math.cos(phi))
    const s = Math.abs(Math.sin(phi))
    const k4 = 1 / Math.pow(Math.pow(c, 4) + Math.pow(s, 4), 0.25)
    return (outlineRadiusAt(outline, phi) + bcRimW) * (0.94 + 0.06 * k4)
  }
  const bcDepthAt = (frac: number): number => {
    const f = clamp(frac, 0, 1)
    if (f >= bcFs) {
      const u = clamp((1 - f) / Math.max(1e-3, 1 - bcFs), 0, 1)
      return bcSeat * u * u * (3 - 2 * u)
    }
    const u = 1 - clamp(f / bcFs, 0, 1)
    return bcSeat + (bcBore - bcSeat) * u * u * (3 - 2 * u)
  }

  const seatRadiusAt = setting === 'brightCut' ? bcRadiusAt : flushRadiusAt
  const seatDepthAt = setting === 'brightCut' ? bcDepthAt : flushDepthAt
  const seatWall = setting === 'brightCut' ? bcRimW : flushRim

  switch (setting) {
    case 'flush':
    case 'brightCut': {
      const maxStoneMm = Math.max(1.5, (thickness - 0.2) / 0.614)
      const fitsBand = seatDepth + pavH + 0.05 <= thickness - 0.05
      const fitsWidth = d + (isBandSeated ? seatWall : 0) * 0.6 <= halfWidth * 2 - 0.5
      info.flush = {
        tableProudMm: tableProud,
        seatDepthMm: seatDepth,
        boreDepthMm: setting === 'brightCut' ? bcBore : flushBore,
        rimWidthMm: seatWall,
        fitsBand,
        fitsWidth,
        maxStoneMm,
      }
      if (!fitsBand) {
        warnings.push(
          `플러쉬: ${d.toFixed(1)}mm 스톤의 파빌리온이 밴드 두께 ${thickness.toFixed(1)}mm 를 넘습니다 — 스톤 지름을 ${maxStoneMm.toFixed(1)}mm 이하로 줄이거나 밴드 두께를 키워 주세요.`,
        )
      }
      if (!fitsWidth) {
        warnings.push(`플러쉬: 스톤 폭 ${d.toFixed(1)}mm 가 밴드 폭 ${(halfWidth * 2).toFixed(1)}mm 에 비해 넓어 자리가 밴드 가장자리를 넘습니다.`)
      }
      if (setting === 'brightCut') {
        // 네 모서리 비드 프롱 — 모따기 홈 안 모서리에 앉아 스톤 거들을 물습니다.
        const beadR = clamp(d * 0.095, 0.08, 0.2)
        const beadDist = (d / 2) * 1.12
        const beadGeo = new THREE.SphereGeometry(beadR, 10, 8)
        let beads = 0
        for (const deg of [45, 135, 225, 315]) {
          const phi = (deg * Math.PI) / 180
          settingMetals.push({
            geometry: beadGeo,
            x: beadDist * Math.cos(phi),
            y: -bcSeat * 0.45,
            z: beadDist * Math.sin(phi),
          })
          beads++
        }
        info.brightCut = { ...info.flush, beads }
      }
      break
    }
    case 'bezel':
      settingMetals = buildBezelParts(sp, outline, bandY, minMetalY)
      break
    case 'halfBezel':
      settingMetals = buildHalfBezelParts(sp, outline, bandY, minMetalY)
      break
    case 'halo': {
      const h = buildHalo(sp, outline)
      settingGems = h.gems
      settingMetals = h.metals
      info.halo = h.info
      break
    }
    case 'channel':
    case 'barChannel': {
      const c = buildChannel(sp, lift, setting === 'barChannel')
      settingGems = c.gems
      settingMetals = [
        ...c.metals,
        {
          // 센터 스톤 받침 — 파빌리온을 따라 오므라드는 작은 콜렛
          geometry: buildSeat(outline, d, -d * 0.17, scaleOutline(outline, 0.56), 0.3, minMetalY),
          x: 0,
          y: 0,
          z: 0,
        },
      ]
      info.channel = c.info
      break
    }
    default: {
      // ── 프롱 패밀리(바스켓·페그 헤드·데코레이티브·V 프롱·일루전·브리지 액센트) ──
      // 바스켓 윗면(플레이트) — 스톤 윤곽을 프롱 지름만큼 넓혀 따라가, 발이 그 위에 서고
      // 페어·마퀴즈 팁에서는 플레이트도 함께 뾰족해집니다(V 프롱의 바깥면과 같은 선).
      const yPlate = -d * 0.055
      const p = buildProngParts(sp, outline, {
        multi: count > 1,
        yBase: yPlate - d * 0.1,
        cut: spec.cut,
        yPlate,
        vStyle: setting === 'vProng' || setting === 'pegHead',
      })
      settingMetals = [...p.parts]
      // 콜렛 — 바스켓·페그·데코·트렐리스가 아닌 프롱 헤드의 공통 몸체(밴드 곡면에 안착)
      settingMetals.push({
        geometry: buildCollet(outline, d, yPlate, {
          footY: setting === 'pegHead' ? -d * 0.34 : undefined,
          lobes: setting === 'decorative' ? 6 : 0,
        }),
        x: 0,
        y: 0,
        z: 0,
      })
      if (setting !== 'pegHead') {
        // 갤러리 다리 — 콜렛 허리에서 밴드 곡면까지 내려가 난집을 반지에 붙입니다.
        settingMetals.push({
          geometry: buildGalleryLegs(outline, d, yPlate, {
            bandY,
            halfWidthMm: halfWidth,
            multi: count > 1,
          }),
          x: 0,
          y: 0,
          z: 0,
        })
      }
      if (setting === 'pegHead') {
        // 중앙 페그 기둥 — 콜렛 밑에서 밴드 속까지 내려가 헤드를 떠받칩니다.
        const pegR = d * 0.1
        const y0 = Math.min(bandY(0) - 0.1, -d * 0.36)
        const y1 = -d * 0.3
        const prof: THREE.Vector2[] = [
          new THREE.Vector2(0, y0),
          new THREE.Vector2(pegR, y0),
          new THREE.Vector2(pegR * 0.92, y1),
          new THREE.Vector2(0, y1),
        ]
        settingMetals.push({ geometry: new THREE.LatheGeometry(prof, 12), x: 0, y: 0, z: 0 })
      }
      if (setting === 'illusion') {
        settingMetals.push({ geometry: buildIllusionPlate(outline, d), x: 0, y: 0, z: 0 })
      }
      if (setting === 'bridgeAccent') {
        // 브리지 액센트 — 콜렛 밑동 양옆 숄더에 작은 포인트 스톤(작은 베젤 컵)
        const accD = clamp(d * 0.2, 0.8, 1.4)
        const accX = ext.hx + accD * 0.95
        const accY = bandY(0) + accD * 0.2
        const accGem = buildGemGeometry('round', accD)
        const accCup = accentCup(accD)
        for (const side of [-1, 1]) {
          settingGems.push({ geometry: accGem, x: side * accX, y: accY, z: 0 })
          settingMetals.push({ geometry: accCup, x: side * accX, y: accY, z: 0 })
        }
      }
      info.prongs = p.info
      break
    }
  }

  const halfExtent = Math.max(
    d * aspect * 0.5 + (isBandSeated ? seatWall * 0.6 : 0),
    0,
    ...settingGems.map(partExtentX),
    ...settingMetals.map(partExtentX),
  )
  // 이웃 스톤(과 그 세팅)이 접선 방향으로 최소 0.35mm 떨어지도록 각도 간격을 잡습니다.
  const needed = Math.max(2 * halfExtent + 0.3, d * aspect + 0.35)
  let stepRad = needed / Rb
  const maxArc = Math.PI * 0.82
  if ((count - 1) * stepRad > maxArc) {
    stepRad = maxArc / Math.max(1, count - 1)
    warnings.push(
      `스톤 ${count}개가 밴드 상단에 다 들어가지 않습니다. 간격을 자동으로 좁혔습니다 — 개수를 줄이거나 스톤을 작게 해 주세요.`,
    )
  }
  const total = (count - 1) * stepRad
  const offset = (sp.rotationDeg * Math.PI) / 180

  const gems: MeshPart[] = []
  const metals: MeshPart[] = []
  const pockets: BandPocket[] = []
  const thetas: number[] = []

  /** 로컬 (x,y,z) → 반지 좌표. 접선 오프셋 x 는 각도 차이로 환산합니다. */
  const place = (theta: number, radius: number, x: number, y: number, z: number, rot?: THREE.Matrix4): THREE.Matrix4 =>
    ringMatrix(theta, radius, x, y, z, rot)

  for (let k = 0; k < count; k++) {
    const theta = -total / 2 + k * stepRad + offset
    const radius = Rb + lift
    thetas.push(theta)
    gems.push({ geometry: gemGeo, matrix: place(theta, radius, 0, 0, 0) })
    for (const g of settingGems) gems.push({ geometry: g.geometry, matrix: place(theta, radius, g.x, g.y, g.z, g.rot) })
    for (const m of settingMetals) metals.push({ geometry: m.geometry, matrix: place(theta, radius, m.x, m.y, m.z, m.rot) })
  }

  if (isBandSeated) {
    for (const theta of thetas) {
      pockets.push({
        theta,
        z: 0,
        radiusAt: seatRadiusAt,
        depthAt: seatDepthAt,
        wallMm: seatWall,
        axialLimit: axLimit,
      })
    }
  }

  return {
    gems,
    metals,
    warnings,
    stoneFootprintMm: 2 * halfExtent,
    stepDeg: (stepRad * 180) / Math.PI,
    info,
    pockets,
  }
}

/** 보석 1개의 근사 캐럿 — 윤곽 면적비를 그대로 반영한 다이아몬드 경험식
 *  round: ct ≈ 0.0037 × d³ (6.5mm ≈ 1ct), d = 폭(mm)
 */
export function estimateCarat(sizeMm: number, shape: StoneShape): number {
  const d = Math.max(0.5, sizeMm)
  const k = outlineArea(stoneOutline(shape)) / Math.PI
  return 0.0037 * d * d * d * k
}
