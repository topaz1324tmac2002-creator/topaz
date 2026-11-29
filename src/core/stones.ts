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
import type { StoneCut, StoneParams, StoneShape } from './types'
import { stoneShape } from './catalog'
import {
  offsetOutline,
  outlineArea,
  outlineAtAngle,
  outlineNormals,
  outlinePerimeter,
  outlineRadiusAt,
  sampleOutline,
  sampleTs,
  scaleOutline,
  stoneOutline,
  stoneOutlineMm,
  type Outline,
} from './shapes'
import { signedVolume, type BandPocket, type Vec2 } from './ring'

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

type Ring = { pts: Vec2[]; y: number }
type Tri = [number, number, number]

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
    const { pts, y } = rings[r]
    for (let i = 0; i < n; i++) {
      positions.push(pts[i][0], y, pts[i][1])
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
    positions.push(center[0], top.y, center[1])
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
    positions.push(center[0], opts.culetY, center[1])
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
    for (let i = 0; i < n; i++) positions.push(rings[r].pts[i][0], rings[r].y, rings[r].pts[i][1])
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
function tubeAlong(stations: { x: number; y: number; r: number }[], segs: number, flatten = 1): THREE.BufferGeometry {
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
  const domeSteps = [0.5, 0.84, 0.975]
  const domeRad = [0.866, 0.54, 0.22]
  let prev = last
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
): THREE.BufferGeometry {
  const pw = prongMm
  const d = sizeMm
  const cH = crownHeight(cut, d)
  /** 높이 y 에서 크라운 표면이 거들 윤곽선에서 안쪽으로 물러난 거리(mm) */
  const retreat = (y: number): number => (1 - crownFactor(cut, y, d)) * Math.max(0.2, proj)
  // 발톱 꼭대기(볼 끝)가 테이블 높이를 넘지 않도록 — 굵은 프롱은 그만큼 짧게 섭니다.
  const yTip = Math.max(cH * 0.4, Math.min(cH * 0.74, cH - pw * 0.34))
  // 프롱 중심선 — 크라운 표면에서 "ride" 만큼 바깥을 지나며 경사를 그대로 따라갑니다.
  // 끝으로 갈수록 살짝 안쪽으로 기울어(ride 감소) 발톱이 거들 모서리를 물어잡습니다.
  const rideAt = (y: number): number => pw * (0.18 - 0.42 * clamp(y / Math.max(0.2, yTip), 0, 1))
  const cx = (y: number): number => -retreat(y) + rideAt(y)
  const stations = [
    // 밑동은 바스켓 벽 속으로 매끈하게 기울어 들어갑니다(밖으로 삐져나오지 않음).
    { x: -d * 0.12, y: yBase, r: pw * 0.5 },
    { x: -d * 0.06, y: yBase + d * 0.06, r: pw * 0.5 },
    { x: -d * 0.015, y: -d * 0.035, r: pw * 0.47 },
    { x: cx(0), y: 0, r: pw * 0.44 },
    { x: cx(cH * 0.3), y: cH * 0.3, r: pw * 0.38 },
    { x: cx(cH * 0.52), y: cH * 0.52, r: pw * 0.31 },
    { x: cx(yTip), y: yTip, r: pw * 0.25 },
  ]
  return tubeAlong(stations, 20, 0.78)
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
}

/** 프롱 배치 — 뾰족한 모양은 팁에 V 프롱, 나머지는 각도(극좌표)로 배치 */
function buildProngParts(
  params: StoneParams,
  outline: Outline,
  opts: { multi: boolean; yBase: number; cut: StoneCut; yPlate: number },
): { parts: Placed[]; info: ProngInfo } {
  const shape = params.shape
  const n = params.setting === 'prong6' ? 6 : 4
  const size = params.sizeMm
  // 프롱 굵기는 스톤 크기에 비례해야 합니다 — 2mm 짜리 스톤에 0.9mm 프롱을 세우면
  // 프롱이 스톤을 덮어 구슬처럼 보입니다(실무는 지름의 0.3~0.35배).
  const pw = Math.min(params.prongMm, size * 0.34)
  const parts: Placed[] = []

  // 팁 V 프롱 — 페어 1개, 마퀴즈 2개
  const tips = tipSitesFor(shape, outline)
  for (const tip of tips) {
    parts.push({ geometry: buildVProng(outline, tip, size, pw, opts.cut, opts.yPlate), x: 0, y: 0, z: 0 })
  }

  const anglesDeg: number[] = []
  const shoulderT: number[] = []
  if (opts.multi) {
    // 다석 — 이웃 스톤과 마주보는 접선 축(0°/180°)을 비우고 폭 방향에 발을 세웁니다.
    // (양옆 스톤의 발과 부딪히지 않도록 60°~120° 구간에만 배치)
    anglesDeg.push(...(n === 6 ? [60, 90, 120, 240, 270, 300] : [60, 120, 240, 300]))
  } else if (tips.length > 0) {
    // 페어·마퀴즈 단석 — 팁은 V 프롱이 잡고, 나머지는 숄더에 같은 간격으로.
    // 페어의 가장 넓은 곳은 긴 축에서 28% 지점, 마퀴즈는 25% 지점입니다(호 길이 기준).
    if (shape === 'pear') shoulderT.push(...(n === 6 ? [0.2, 0.8, 0.35, 0.65, 0.5] : [0.28, 0.72, 0.5]))
    else shoulderT.push(...(n === 6 ? [0.16, 0.34, 0.66, 0.84] : [0.25, 0.75]))
  } else {
    // 단석 — 고른 부채꼴 배치 (4발 45°, 6발 30° 위상)
    for (let k = 0; k < n; k++) anglesDeg.push((360 / n) * k + 360 / (2 * n))
  }

  const targets: { x: number; z: number; nx: number; nz: number }[] = []
  for (const a of anglesDeg) targets.push(outlineAtAngle(outline, (a * Math.PI) / 180))
  for (const t of shoulderT) targets.push(sampleOutline(outline, t))

  // 발마다 그 자리의 윤곽 반지름(proj)이 달라 크라운 경사도 다릅니다 — 발별로 만듭니다.
  let extent = 0
  for (const s of targets) {
    const proj = Math.max(0.05, s.x * s.nx + s.z * s.nz)
    const geo = prongGeometry(size, pw, opts.cut, proj, opts.yBase)
    const rot = new THREE.Matrix4().makeRotationY(Math.atan2(-s.nz, s.nx))
    const part: Placed = { geometry: geo, x: s.x, y: 0, z: s.z, rot }
    parts.push(part)
    // 실측 발끝 범위(회전 반영) — 이웃 스톤의 발과 부딪히지 않는지 검사에 씁니다.
    extent = Math.max(extent, partExtentX(part))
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
): THREE.BufferGeometry {
  const top = topOutline ?? scaleOutline(outline, 0.86)
  const rings: Ring[] = [
    { pts: scaleOutline(top, 0.5), y: yTop - sizeMm * depth },
    { pts: scaleOutline(top, 0.86), y: yTop - sizeMm * 0.12 },
    { pts: top, y: yTop },
  ]
  return buildShell(rings, { capTop: true, culetY: yTop - sizeMm * depth * 1.15 })
}

/**
 * 프롱 바스켓 — 테이퍼 콜렛 + 갤러리 레일.
 *  · 윗면(베어링 립)은 거들 아래 0.03d 에서 거들 가장자리(0.985)를 받치고,
 *  · 아래로는 파빌리온 원뿔(깊이 0.435d)을 따라 오므라드는 V 바스켓,
 *  · 중간 높이에 얇은 갤러리 레일을 한 바퀴 돌려 빛이 통하는 창을 만듭니다(실물 프롱 헤드).
 */
function buildBasket(outline: Outline, sizeMm: number, yPlate: number): THREE.BufferGeometry {
  const d = sizeMm
  const rings: Ring[] = [
    { pts: scaleOutline(outline, 0.26), y: yPlate - d * 0.28 },
    { pts: scaleOutline(outline, 0.46), y: yPlate - d * 0.235 },
    { pts: scaleOutline(outline, 0.66), y: yPlate - d * 0.18 },
    { pts: scaleOutline(outline, 0.82), y: yPlate - d * 0.125 },
    { pts: scaleOutline(outline, 0.93), y: yPlate - d * 0.07 },
    // 베어링 립 — 거들 바로 아래에서 살짝만 넓어져 스톤을 받칩니다(거들 밖으로 나오지 않음).
    { pts: scaleOutline(outline, 0.96), y: yPlate - d * 0.026 },
    { pts: scaleOutline(outline, 0.995), y: yPlate },
  ]
  return buildShell(rings, { capTop: true, culetY: yPlate - d * 0.3 })
}

/** 갤러리 레일 — 바스켓 중간을 한 바퀴 도는 얇은 금속 띠(프롱 아래 창을 나누는 선) */
function buildGalleryRail(outline: Outline, sizeMm: number, yPlate: number, lift: number): THREE.BufferGeometry {
  const d = sizeMm
  const y1 = yPlate - d * 0.05
  const y0 = Math.max(y1 - d * 0.075, -lift + 0.12)
  return buildRibbon([
    { pts: scaleOutline(outline, 0.84), y: y0 },
    { pts: scaleOutline(outline, 0.97), y: y0 + d * 0.01 },
    { pts: scaleOutline(outline, 0.97), y: y1 - d * 0.01 },
    { pts: scaleOutline(outline, 0.84), y: y1 },
  ])
}

/**
 * 캐서드럴 브리지 — 밴드 표면에서 바스켓 밑동으로 이어지는 오르내림(어깨).
 * 프롱 헤드가 밴드 위에 뜨지 않고 금속이 끊김 없이 이어지게 합니다(도감 IMG_2457).
 */
function buildCathedral(
  outline: Outline,
  sizeMm: number,
  yPlate: number,
  lift: number,
  bandWidthMm: number,
): THREE.BufferGeometry {
  const d = sizeMm
  const yBand = -lift - 0.05
  const yTop = Math.max(yBand + 0.18, yPlate - d * 0.02)
  const h = yTop - yBand
  const zHalf = Math.max(0.35, bandWidthMm / 2 - 0.1)
  const zK = Math.min(1, zHalf / Math.max(0.5, d / 2))
  return buildShell(
    [
      { pts: scaleOutline(outline, 1.04, zK * 1.0), y: yBand },
      { pts: scaleOutline(outline, 0.94, zK * 0.78), y: yBand + h * 0.36 },
      { pts: scaleOutline(outline, 0.7, zK * 0.55), y: yBand + h * 0.72 },
      { pts: scaleOutline(outline, 0.44, zK * 0.38), y: yTop },
    ],
    { capTop: true, culetY: yBand },
  )
}

/** 헤일로 메레 지름 (mm) — 센터 스톤 폭의 20% 안팎, 일반적인 헤일로 메레 비례 */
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
    geo.translate(x, 0, z)
    return geo
  }
  const bar = (x: number, y: number, len: number): THREE.BufferGeometry => {
    const g = new THREE.CylinderGeometry(postR * 0.62, postR * 0.62, len, 10)
    g.rotateX(Math.PI / 2)
    g.translate(x, y, 0)
    return g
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
  if (merged) metals.push({ geometry: merged, matrix: ringMatrix(0, radius, 0, 0, 0) })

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

/**
 * 베젤 — 스톤 윤곽을 그대로 따라가는 **테이퍼 콜렛 + 말린 테두리(rolled rim)**.
 *
 *  · 밑동은 밴드로 넓게 이어지고, 중간은 거들까지 오므라들며,
 *  · 윗면은 거들 가장자리를 살짝 넘어 안으로 말려 들어가 스톤을 물고 있습니다(실물 베젤).
 *  · 벽 두께는 0.26~0.5mm 범위(실무 비례)이며 페어·마퀴즈 팁에서도 마이터 보정으로 일정합니다.
 */
function buildBezelParts(params: StoneParams, outline: Outline): Placed[] {
  const size = params.sizeMm
  const wall = clamp(size * 0.062, 0.26, 0.5)
  const yBottom = -size * 0.27
  const inner = offsetOutline(outline, -0.02)
  const cut = stoneShape(params.shape).cut
  /** 높이 y 에서 크라운 표면이 거들 윤곽선에서 안쪽으로 물러난 거리(mm) */
  const crownOff = (y: number): number => (crownFactor(cut, y, size) - 1) * (size / 2)
  // 단면이 도는 순서: 안쪽 밑동 → 바깥 밑동 → 배 → 거들 → 말린 테두리 → 크라운을 무는 끝 → 안쪽
  const rings: Ring[] = [
    { pts: inner, y: yBottom },
    { pts: offsetOutline(outline, wall * 0.5), y: yBottom },
    { pts: offsetOutline(outline, wall * 0.86), y: -size * 0.16 },
    { pts: offsetOutline(outline, wall * 0.98), y: -size * 0.01 },
    { pts: offsetOutline(outline, crownOff(size * 0.02) + wall * 0.62), y: size * 0.02 },
    { pts: offsetOutline(outline, crownOff(size * 0.05) + wall * 0.08), y: size * 0.05 },
    { pts: offsetOutline(outline, crownOff(size * 0.015) - 0.012), y: size * 0.015 },
  ]
  return [
    { geometry: buildRibbon(rings), x: 0, y: 0, z: 0 },
    { geometry: buildSeat(outline, size, -size * 0.03, offsetOutline(outline, wall * 0.9), 0.22), x: 0, y: 0, z: 0 },
  ]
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

export interface SettingInfo {
  channel?: ChannelInfo
  halo?: HaloInfo
  prongs?: ProngInfo
  flush?: FlushInfo
  pave?: PaveInfo
  sharedProng?: SharedProngInfo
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
    /** 축방향 위치 a(mm)에서의 밴드 바깥면 반지름 — 파베가 밴드 곡면을 따라가려면 필요합니다 */
    outerRadiusAt?: (axialMm: number) => number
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

  const outline = stoneOutlineMm(params.shape, params.sizeMm)
  const gemGeo = buildGemGeometry(params.shape, params.sizeMm)

  // 스톤 파빌리온(아랫면)이 밴드 안쪽(손가락 면)을 뚫지 않도록 필요한 만큼 띄웁니다.
  const pavH =
    params.sizeMm * (spec.cut === 'step' ? 0.43 : spec.cut === 'cabochon' ? 0.12 : 0.435)
  const radial = ring.profileRadial ?? 1.8
  const isFlush = params.setting === 'flush'
  const crownH = crownHeight(spec.cut, params.sizeMm)
  /** 플러쉬 — 거들면이 밴드 표면 아래로 들어가는 깊이(= 테이블을 표면 바로 위에 앉힘) */
  const flushSurfaceY = crownH - FLUSH_TABLE_PROUD_MM
  const lift = isFlush
    ? -flushSurfaceY
    : Math.max(0.08, params.sizeMm * 0.06, pavH - radial + 0.12)

  // 굵은 프롱은 스톤을 덮어 버립니다 — 실무 비례로 줄였다고 알려 줍니다.
  if ((params.setting === 'prong4' || params.setting === 'prong6') && params.prongMm > params.sizeMm * 0.35) {
    warnings.push(
      `프롱 지름 ${params.prongMm.toFixed(2)}mm 가 스톤 ${params.sizeMm.toFixed(1)}mm 에 비해 굵어 실무 비례(${(params.sizeMm * 0.34).toFixed(2)}mm)로 맞춰 그렸습니다.`,
    )
  }

  // 세팅 하나를 먼저 만들고, 실제로 차지하는 접선 반폭을 재서 스톤 사이 간격을 정합니다.
  let settingGems: Placed[] = []
  let settingMetals: Placed[] = []
  const info: SettingInfo = {}

  // 플러쉬 세팅 — 금속 부품이 없고, 밴드 바깥면에 자리(카운터싱크)를 직접 팝니다.
  //   · 거들면은 밴드 표면 아래 crownH - 0.05 에 앉고, 테이블이 표면보다 0.05mm 위로 나옵니다.
  //   · 받침(거들 자리) 아래로 파빌리온 보어를 더 파서 스톤이 두께 속에 들어갑니다.
  //   · 크라운 높이만큼은 크라운 경사를 따라 금속을 깎아(베어링 콘) 금속이 스톤을 물고 있게 합니다.
  const thickness = ring.thicknessMm ?? 1.8
  const halfW = Math.max(1.2, (ring.widthMm ?? 4) / 2)
  const flushRim = clamp(params.sizeMm * 0.22, 0.45, 0.9)
  const flushSeat = flushSurfaceY + 0.1
  const flushBore = clamp(
    flushSurfaceY + pavH * 0.95,
    flushSeat,
    Math.max(flushSeat, thickness - 0.22),
  )
  const axLimit = Math.max(0.5, halfW - 0.15)
  const flushRadiusAt = (phi: number): number => {
    // 스톤 거들보다 살짝 안쪽(−0.03mm)까지 자리를 내어 금속이 거들 모서리를 덮게 합니다
    // (실무의 burnish — 금속이 스톤을 물고 있어야 틈이 생기지 않습니다).
    return outlineRadiusAt(outline, phi) - 0.03
  }
  const flushDepthAt = (frac: number): number => {
    const f = clamp(frac, 0, 1)
    // 1) 바깥 깔때기 — 거들 가장자리(0)에서 안쪽으로 부드럽게 깊어지며 금속이 스톤을 물고 올라옵니다.
    const tOut = clamp(((1 - f) * params.sizeMm) / Math.max(0.15, flushRim), 0, 1)
    const outer = flushSeat * tOut * tOut * (3 - 2 * tOut)
    // 2) 가운데 보어 — 파빌리온이 들어가도록 더 깊게(역시 부드럽게).
    const tBore = clamp((1 - f) / 0.45, 0, 1)
    const bore = flushBore * tBore * tBore * (3 - 2 * tBore)
    return Math.max(outer, bore)
  }

  // 파베 · 공유 프롱 — 스톤을 한 줄/여러 줄로 직접 배치하는 세팅이라
  // 각도 배치 루프를 거치지 않고 여기서 바로 완성합니다.
  if (params.setting === 'pave' || params.setting === 'sharedProng') {
    const surface: SurfaceInfo = {
      outerRadiusMm: Rb,
      outerRadiusAt: ring.outerRadiusAt,
      widthMm: ring.widthMm ?? 4,
      thicknessMm: ring.thicknessMm ?? 1.8,
    }
    if (params.setting === 'pave') {
      const p = buildPave(params, surface)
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
    const sp = buildSharedProng(params, surface, lift)
    warnings.push(...sp.warnings)
    return {
      gems: sp.gems,
      metals: sp.metals,
      warnings,
      stoneFootprintMm: sp.info.pitchMm * (sp.info.stoneCount - 1) + params.sizeMm,
      stepDeg: 0,
      info: { sharedProng: sp.info },
      pockets: [],
    }
  }

  switch (params.setting) {
    case 'flush': {
      const maxStoneMm = Math.max(1.5, (thickness - 0.2) / 0.614)
      const fitsBand = flushSurfaceY + pavH + 0.1 <= thickness - 0.15
      const fitsWidth = params.sizeMm + flushRim * 0.6 <= halfW * 2 - 0.5
      info.flush = {
        tableProudMm: FLUSH_TABLE_PROUD_MM,
        seatDepthMm: flushSeat,
        boreDepthMm: flushBore,
        rimWidthMm: flushRim,
        fitsBand,
        fitsWidth,
        maxStoneMm,
      }
      if (!fitsBand) {
        warnings.push(
          `플러쉬: ${params.sizeMm.toFixed(1)}mm 스톤의 파빌리온이 밴드 두께 ${thickness.toFixed(1)}mm 를 넘습니다 — 스톤 지름을 ${maxStoneMm.toFixed(1)}mm 이하로 줄이거나 밴드 두께를 키워 주세요.`,
        )
      }
      if (!fitsWidth) {
        warnings.push(`플러쉬: 스톤 폭 ${params.sizeMm.toFixed(1)}mm 가 밴드 폭 ${(halfW * 2).toFixed(1)}mm 에 비해 넓어 자리가 밴드 가장자리를 넘습니다.`)
      }
      break
    }
    case 'bezel':
      settingMetals = buildBezelParts(params, outline)
      break
    case 'halo': {
      const h = buildHalo(params, outline)
      settingGems = h.gems
      settingMetals = h.metals
      info.halo = h.info
      break
    }
    case 'channel':
    case 'barChannel': {
      const c = buildChannel(params, lift, params.setting === 'barChannel')
      settingGems = c.gems
      settingMetals = [
        ...c.metals,
        {
          // 센터 스톤 받침 — 파빌리온을 따라 오므라드는 작은 콜렛(넓적한 접시가 되지 않게)
          geometry: buildSeat(outline, params.sizeMm, -params.sizeMm * 0.17, scaleOutline(outline, 0.56), 0.3),
          x: 0,
          y: 0,
          z: 0,
        },
      ]
      info.channel = c.info
      break
    }
    default: {
      // 바스켓 윗면(플레이트) — 스톤 윤곽을 프롱 지름만큼 넓혀 따라가, 발이 그 위에 서고
      // 페어·마퀴즈 팁에서는 플레이트도 함께 뾰족해집니다(V 프롱의 바깥면과 같은 선).
      const yPlate = -params.sizeMm * 0.055
      const p = buildProngParts(params, outline, {
        multi: count > 1,
        yBase: -params.sizeMm * 0.055 - params.sizeMm * 0.1,
        cut: spec.cut,
        yPlate,
      })
      settingMetals = [
        ...p.parts,
        { geometry: buildBasket(outline, params.sizeMm, yPlate), x: 0, y: 0, z: 0 },
        { geometry: buildGalleryRail(outline, params.sizeMm, yPlate, lift), x: 0, y: 0, z: 0 },
      ]
      // 단석은 밴드에서 바스켓으로 올라가는 캐서드럴 브리지를 함께 만들어
      // 헤드가 밴드 위에 뜨지 않고 금속이 이어집니다(다석 밴드는 실루엣을 살려 생략).
      if (count === 1) {
        settingMetals.push({
          geometry: buildCathedral(outline, params.sizeMm, yPlate, lift, ring.widthMm ?? 4),
          x: 0,
          y: 0,
          z: 0,
        })
      }
      info.prongs = p.info
      break
    }
  }

  const halfExtent = Math.max(
    params.sizeMm * aspect * 0.5 + (isFlush ? flushRim * 0.6 : 0),
    0,
    ...settingGems.map(partExtentX),
    ...settingMetals.map(partExtentX),
  )
  // 이웃 스톤(과 그 세팅)이 접선 방향으로 최소 0.35mm 떨어지도록 각도 간격을 잡습니다.
  const needed = Math.max(2 * halfExtent + 0.3, params.sizeMm * aspect + 0.35)
  let stepRad = needed / Rb
  const maxArc = Math.PI * 0.82
  if ((count - 1) * stepRad > maxArc) {
    stepRad = maxArc / Math.max(1, count - 1)
    warnings.push(
      `스톤 ${count}개가 밴드 상단에 다 들어가지 않습니다. 간격을 자동으로 좁혔습니다 — 개수를 줄이거나 스톤을 작게 해 주세요.`,
    )
  }
  const total = (count - 1) * stepRad
  const offset = (params.rotationDeg * Math.PI) / 180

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

  if (isFlush) {
    for (const theta of thetas) {
      pockets.push({
        theta,
        z: 0,
        radiusAt: flushRadiusAt,
        depthAt: flushDepthAt,
        wallMm: flushRim,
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
