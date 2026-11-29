/**
 * 파라메트릭 반지 생성기 — 단면 프로파일 → 회전체(revolve) 메쉬.
 *
 * 좌표계
 *  - 반지 고리는 XY 평면에 놓이고, 손가락(반지 축)은 Z축입니다.
 *  - 각도 θ = 0 은 +Y(12시 방향). x = r·sinθ, y = r·cosθ, z = 축방향.
 *  - 단면 프로파일은 [반경방향 오프셋, 축방향 오프셋] 2D 점 목록입니다.
 *
 * 메쉬는 정점을 이어붙인(welded) 인덱스 지오메트리라서 모든 엣지가 정확히 두 면과 만납니다.
 * → STL 내보내기·수밀(watertight) 검사·체적 계산이 실제 값으로 동작합니다.
 */
import * as THREE from 'three'
import type { BandParams, InsideProfile, OutsideProfile } from './types'
import { INSIDE_ROUND, ksToInnerDiameter } from './catalog'

export type Vec2 = [number, number]

const EPS = 1e-6

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]]
const mul = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k]
const len = (a: Vec2): number => Math.hypot(a[0], a[1])
const norm = (a: Vec2): Vec2 => {
  const l = len(a)
  return l < EPS ? [0, 0] : [a[0] / l, a[1] / l]
}

/** 2D 폴리곤 모서리를 2차 베지어로 깎아 라운딩합니다. radii[i] 는 i번 정점의 필렛 반경. */
function roundPolygon(points: Vec2[], radii: number[], steps = 4): Vec2[] {
  const n = points.length
  const out: Vec2[] = []
  for (let i = 0; i < n; i++) {
    const p = points[i]
    const r = radii[i] ?? 0
    if (r < 0.004) {
      out.push(p)
      continue
    }
    const prev = points[(i - 1 + n) % n]
    const next = points[(i + 1) % n]
    const v1 = sub(prev, p)
    const v2 = sub(next, p)
    const l1 = len(v1)
    const l2 = len(v2)
    if (l1 < EPS || l2 < EPS) {
      out.push(p)
      continue
    }
    const d = Math.min(r, l1 * 0.45, l2 * 0.45)
    const a = add(p, mul(norm(v1), d))
    const b = add(p, mul(norm(v2), d))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const w0 = (1 - t) * (1 - t)
      const w1 = 2 * (1 - t) * t
      const w2 = t * t
      out.push([w0 * a[0] + w1 * p[0] + w2 * b[0], w0 * a[1] + w1 * p[1] + w2 * b[1]])
    }
  }
  return dedupeLoop(out)
}

function dedupeLoop(points: Vec2[]): Vec2[] {
  const out: Vec2[] = []
  for (const p of points) {
    const q = out[out.length - 1]
    if (q && Math.abs(q[0] - p[0]) < 1e-4 && Math.abs(q[1] - p[1]) < 1e-4) continue
    out.push(p)
  }
  const first = out[0]
  const last = out[out.length - 1]
  if (out.length > 2 && Math.abs(first[0] - last[0]) < 1e-4 && Math.abs(first[1] - last[1]) < 1e-4) {
    out.pop()
  }
  return out
}

export function comfortRadius(inside: InsideProfile, widthMm: number, thicknessMm: number): number {
  const k = INSIDE_ROUND[inside] ?? 0
  if (k === 0) return 0
  return k * Math.min(0.45, thicknessMm * 0.35, (widthMm / 2) * 0.3)
}

export interface ProfileResult {
  /** 닫힌 루프(중복점 없음) [반경방향, 축방향] mm */
  points: Vec2[]
  /** 바깥면 최대 반경 오프셋 mm (트위스트 리브 높이 포함) */
  maxRadial: number
  /** 단면적 mm² */
  area: number
  /** 바깥면(질감이 얹히는 면)에 속하는 정점 수 — points 의 앞쪽부터 이어집니다 */
  outerCount: number
  /** 트위스트(나선 리브) 변조 정보 — 없으면 일반 단면 */
  twist?: TwistSpec
}

export interface TwistSpec {
  /** 원주 방향 리브 수 (정수 — 이음매가 이어지도록) */
  ribs: number
  /** 리브 높이 mm */
  amp: number
  /** 폭 방향 기울기 (라디안/mm) */
  tilt: number
  /** 변조 기준 최대 반경 오프셋 */
  baseRadial: number
}

/** 트위스트 단면 파라미터 — 시각·용량 계산이 같은 값을 쓰도록 한 곳에 둡니다. */
export function twistSpec(band: BandParams, baseRadial: number): TwistSpec {
  const amp = Math.min(0.45, Math.max(0.18, band.thicknessMm * 0.24))
  return { ribs: 7, amp, tilt: Math.PI / Math.max(0.5, band.widthMm / 2), baseRadial }
}

/** 트위스트 리브 높이 변조 — 반경방향 오프셋 rOff, 축방향 a, 각도 theta */
export function twistOffset(twist: TwistSpec, theta: number, rOff: number, axial: number): { dr: number; da: number } {
  // 안쪽 12% 는 손대지 않아 내경(호수)이 정확히 유지됩니다.
  const r0 = Math.max(0.001, twist.baseRadial)
  const inner = r0 * 0.12
  const w = Math.pow(Math.max(0, Math.min(1, (rOff - inner) / (r0 - inner))), 0.8)
  const phase = twist.ribs * theta + twist.tilt * axial
  return { dr: twist.amp * w * Math.cos(phase), da: twist.amp * 0.3 * w * Math.sin(phase) }
}

/** 바깥면 반경 오프셋 — 축방향 위치 a(−hw~+hw)에서의 바깥면 높이(mm) */
export function outsideRadiusAt(outside: OutsideProfile, a: number, hw: number, t: number): number {
  const k = Math.min(1, Math.abs(a) / Math.max(1e-6, hw))
  switch (outside) {
    case 'flat':
      return t
    case 'halfRound': {
      // 반원 — 가장자리에서 살짝 얇고 가운데가 가장 두꺼운 타원호
      const edge = Math.max(0.28, t * 0.4)
      return edge + (t - edge) * Math.sqrt(Math.max(0, 1 - k * k))
    }
    case 'knifeEdge': {
      // 나이프 에지 — 가장자리에서 중앙 능선까지 곧게 올라가는 두 경사면
      const edge = Math.max(0.22, t * 0.28)
      return edge + (t - edge) * (1 - k)
    }
    case 'halfRoundEdge': {
      // 반원 모서리 — 넓은 평평한 바깥면 + 작은 1/4 원으로 둥글린 모서리
      const rc = Math.min(t * 0.32, hw * 0.28)
      const d = Math.abs(a) - (hw - rc)
      if (d <= 0) return t
      const s = Math.min(1, d / rc)
      return t - rc + Math.sqrt(Math.max(0, rc * rc - (rc * s) * (rc * s)))
    }
    default:
      return t
  }
}

/** 안쪽면 반경 오프셋 — 스쿱이면 가운데가 오목하게 파입니다(mm) */
export function insideRadiusAt(inside: InsideProfile, a: number, hw: number, t: number): number {
  if (inside !== 'scooped') return 0
  const scoop = Math.max(0.12, Math.min(t * 0.3, 0.62, t - 0.9))
  const k = Math.min(1, Math.abs(a) / Math.max(1e-6, hw))
  return scoop * Math.pow(Math.max(0, 1 - k * k), 0.75)
}

/** 밴드 파라미터 → 단면 프로파일 2D 루프 */
export function buildProfile(band: BandParams): ProfileResult {
  const hw = band.widthMm / 2
  const t = band.thicknessMm
  const outside = band.outside ?? 'halfRound'
  const inside = band.inside ?? 'comfort'
  const cf = comfortRadius(inside, band.widthMm, band.thicknessMm)

  // 바깥면 샘플 — 곡선인 단면만 촘촘히, 곧은 단면은 꼭짓점만 둡니다(필렛 살리기).
  const outerA: number[] = []
  const NO = outside === 'halfRound' ? 24 : outside === 'halfRoundEdge' ? 10 : outside === 'knifeEdge' ? 4 : 2
  for (let k = 0; k <= NO; k++) outerA.push(-hw + (2 * hw * k) / NO)

  const points: Vec2[] = []
  const radii: number[] = []
  outerA.forEach((a, k) => {
    points.push([outsideRadiusAt(outside, a, hw, t), a])
    radii.push(k === 0 || k === NO ? outerCornerRadius(outside, hw, t) : 0)
  })
  // 나이프 에지의 중앙 능선 — 완전한 칼날(무한히 뾰족함)은 주물이 안 되므로 작은 필렛
  if (outside === 'knifeEdge') {
    const mid = points.findIndex((p) => Math.abs(p[1]) < 1e-9)
    if (mid > 0) radii[mid] = Math.min(0.12, t * 0.08, hw * 0.12)
  }

  // 안쪽면 — 스쿱만 곡선, 나머지는 곧은 면
  const NI = inside === 'scooped' ? 24 : 2
  const innerA: number[] = []
  for (let k = 1; k < NI; k++) innerA.push(hw - (2 * hw * k) / NI)
  points.push([insideRadiusAt(inside, hw, hw, t), hw])
  radii.push(cf)
  for (const a of innerA) {
    points.push([insideRadiusAt(inside, a, hw, t), a])
    radii.push(0)
  }
  points.push([insideRadiusAt(inside, -hw, hw, t), -hw])
  radii.push(cf)

  let rounded = roundPolygon(points, radii, 5)
  // 수밀 유지: 필렛이 겹쳐 루프가 뒤집히면(면적이 0) 필렛 없이 다시 만듭니다.
  if (polygonArea(rounded) < 1e-3) rounded = removeDuplicates(points)

  // 바깥면에 속하는 정점 수 — 필렛으로 점이 늘어난 만큼 비율로 추정합니다.
  const outerCount = Math.max(2, Math.min(rounded.length - 2, Math.round((outerA.length / points.length) * rounded.length)))

  const baseRadial = rounded.reduce((m, p) => Math.max(m, p[0]), 0)
  const twist = band.twist ? twistSpec(band, baseRadial) : undefined
  const maxRadial = twist ? baseRadial + twist.amp : baseRadial
  return { points: rounded, maxRadial, area: polygonArea(rounded), outerCount, twist }
}

/** 바깥 모서리 필렛 — 단면 형상마다 다른 모서리 대우 */
function outerCornerRadius(outside: OutsideProfile, hw: number, t: number): number {
  switch (outside) {
    case 'flat':
      return Math.min(0.2, t * 0.18, hw * 0.3)
    case 'knifeEdge':
      return Math.min(0.16, t * 0.14, hw * 0.25)
    case 'halfRoundEdge':
      return 0.02 // 1/4 원호가 이미 모서리를 만들었습니다
    default:
      return 0.05
  }
}

function removeDuplicates(points: Vec2[]): Vec2[] {
  const out: Vec2[] = []
  for (const p of points) {
    const q = out[out.length - 1]
    if (q && Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-5) continue
    out.push(p)
  }
  return out
}

export function polygonArea(points: Vec2[]): number {
  let s = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    s += a[0] * b[1] - b[0] * a[1]
  }
  return Math.abs(s) / 2
}

/**
 * 밴드에 파는 자리(pocket) — 플러쉬 세팅처럼 스톤을 밴드 두께 속에 앉힐 때 씁니다.
 *  · theta : 반지 각도(rad). 0 = +Y(12시) — 스톤이 놓이는 방향
 *  · z     : 축방향 중심(mm, 0 = 밴드 폭 중앙)
 *  · radiusAt(phi) : 그 방향의 구멍 반경(mm). phi 는 밴드 표면 위 극각(0 = 접선 +방향)
 *  · depthAt(frac) : 정규화 반경(0=중심, 1=구멍 가장자리)에서 표면 아래로 파는 깊이(mm)
 *  · wallMm : 구멍 가장자리에서 표면까지 되메우는(burnish) 폭(mm)
 */
export interface BandPocket {
  theta: number
  z: number
  radiusAt: (phi: number) => number
  depthAt: (frac: number) => number
  wallMm: number
  /** 축방향 한계(mm, 밴드 폭 중심 기준) — 이 값을 넘으면 자리가 부드럽게 얕아집니다 */
  axialLimit?: number
}

/** 표면 위 한 점이 자리(pocket)에 대해 파여야 하는 깊이(mm) */
function pocketDepthAt(pocket: BandPocket, u: number, v: number): number {
  const dist = Math.hypot(u, v)
  const fade = pocket.axialLimit
    ? (() => {
        // 밴드 가장자리로 갈수록 깊이를 부드럽게 줄입니다(단차가 생겨 접히지 않도록).
        const t = (pocket.axialLimit as number) - Math.abs(v)
        const k = Math.max(0, Math.min(1, t / 0.5))
        return k * k * (3 - 2 * k)
      })()
    : 1
  if (fade <= 0) return 0
  if (dist < 1e-6) return pocket.depthAt(0) * fade
  const phi = Math.atan2(v, u)
  const rim = pocket.radiusAt(phi)
  if (rim <= 1e-6) return 0
  if (dist <= rim) return pocket.depthAt(Math.min(1, dist / rim)) * fade
  const over = (dist - rim) / Math.max(1e-3, pocket.wallMm)
  if (over >= 1) return 0
  const s = 1 - over
  return pocket.depthAt(1) * s * s * (3 - 2 * s) * fade
}

/**
 * 단면 프로파일을 Z축(반지 축) 둘레로 회전시켜 닫힌 튜브 메쉬를 만듭니다.
 * 정점 수 = segments × profile.length, 인덱스는 시임(seam)까지 공유합니다.
 * pockets 를 주면 바깥면을 국소적으로 반경 방향으로 파냅니다(플러쉬 세팅 자리).
 */
export function buildTubeGeometry(
  profile: Vec2[],
  innerRadius: number,
  segments: number,
  twist?: TwistSpec,
  pockets: BandPocket[] = [],
  /** uv 를 mm 단위로 만들 때 곱하는 값 (1/밴드폭) — 질감 맵이 밴드 위에서 늘어나지 않게 합니다 */
  uvScale = 1,
  /** 바깥면 정점 수 — 주지 않으면 질감 그룹을 나누지 않습니다 */
  outerCount = 0,
): THREE.BufferGeometry {
  const P = profile.length
  const S = Math.max(8, Math.round(segments))
  // 이음매(θ=0)에서 uv 가 0 으로 되돌아가며 텍스처가 뭉개지지 않도록
  // 마지막 열(i=S)을 한 번 더 두고 u 를 끝까지 이어 줍니다(위치는 i=0 과 같음).
  const count = (S + 1) * P
  const positions = new Float32Array(count * 3)
  const uvs = new Float32Array(count * 2)

  // 프로파일 누적 길이 → v 좌표
  const cum: number[] = [0]
  for (let j = 1; j < P; j++) {
    cum.push(cum[j - 1] + len(sub(profile[j], profile[j - 1])))
  }
  const maxRadial = profile.reduce((m, p) => Math.max(m, p[0]), 0)
  for (let i = 0; i <= S; i++) {
    const theta = (i / S) * Math.PI * 2
    const sin = Math.sin(theta)
    const cos = Math.cos(theta)
    for (let j = 0; j < P; j++) {
      const rOff = profile[j][0]
      let a = profile[j][1]
      let r = innerRadius + rOff
      if (twist) {
        // 바깥면으로 갈수록 강해지는 나선 리브 — 안쪽(손가락 면)은 그대로 원통입니다.
        const mod = twistOffset(twist, theta, rOff, profile[j][1])
        r += mod.dr
        a += mod.da
      }
      if (pockets.length && rOff > maxRadial * 0.45) {
        // 바깥면만 파냅니다 — 안쪽(손가락) 면과 측면 단차는 그대로 둡니다.
        let depth = 0
        for (const pk of pockets) {
          let dth = theta - pk.theta
          dth = Math.atan2(Math.sin(dth), Math.cos(dth))
          const u = r * Math.sin(dth)
          const v = a - pk.z
          const d = pocketDepthAt(pk, u, v)
          if (d > depth) depth = d
        }
        r = Math.max(innerRadius + rOff * 0.12, r - depth)
      }
      const k = (i * P + j) * 3
      positions[k] = r * sin
      positions[k + 1] = r * cos
      positions[k + 2] = a
      // uv 는 밴드 표면 위 실제 거리(mm) 기준 — 둘레 방향 u, 폭 방향 v.
      uvs[(i * P + j) * 2] = theta * innerRadius * uvScale
      uvs[(i * P + j) * 2 + 1] = cum[j] * uvScale
    }
  }

  // 삼각형을 "바깥면"과 "나머지(안쪽·옆면)" 두 그룹으로 나눠 내보냅니다.
  // 뷰어는 바깥면에만 질감 재질을 입히고 안쪽은 매끈한 광택(유광)으로 남길 수 있습니다.
  const outerJ = outerCount > 1 && outerCount < P ? outerCount - 1 : P
  const tris: number[] = []
  const pushQuad = (i: number, j: number): void => {
    const i2 = i + 1
    const j2 = (j + 1) % P
    const a = i * P + j
    const b = i * P + j2
    const c = i2 * P + j2
    const d = i2 * P + j
    tris.push(a, b, d, b, c, d)
  }
  for (let i = 0; i < S; i++) for (let j = 0; j < outerJ; j++) pushQuad(i, j)
  const outerTris = tris.length
  for (let i = 0; i < S; i++) for (let j = outerJ; j < P; j++) pushQuad(i, j)
  const indices = new Uint32Array(tris)

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex(new THREE.BufferAttribute(indices, 1))
  if (outerTris > 0 && outerTris < indices.length) {
    geo.addGroup(0, outerTris, 0)
    geo.addGroup(outerTris, indices.length - outerTris, 1)
  } else {
    geo.addGroup(0, indices.length, 0)
  }
  ensureOutwardWinding(geo)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/** 감긴 방향이 뒤집혀 있으면(체적이 음수) 삼각형 순서를 뒤집어 노멀이 바깥을 향하게 합니다. */
function ensureOutwardWinding(geo: THREE.BufferGeometry): void {
  if (signedVolume(geo) >= 0) return
  const idx = geo.getIndex()
  if (!idx) return
  const arr = idx.array as Uint32Array | Uint16Array
  for (let i = 0; i < arr.length; i += 3) {
    const tmp = arr[i + 1]
    arr[i + 1] = arr[i + 2]
    arr[i + 2] = tmp
  }
  idx.needsUpdate = true
}

/** 닫힌 메쉬의 부호 있는 체적(mm³). 법선이 바깥을 향하면 양수. */
export function signedVolume(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos) return 0
  const idx = geo.getIndex()
  const p = pos.array as Float32Array
  let vol = 0
  const ax = [0, 0, 0]
  const bx = [0, 0, 0]
  const cx = [0, 0, 0]
  const triCount = idx ? idx.count / 3 : pos.count / 3
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2
    ax[0] = p[i0 * 3]; ax[1] = p[i0 * 3 + 1]; ax[2] = p[i0 * 3 + 2]
    bx[0] = p[i1 * 3]; bx[1] = p[i1 * 3 + 1]; bx[2] = p[i1 * 3 + 2]
    cx[0] = p[i2 * 3]; cx[1] = p[i2 * 3 + 1]; cx[2] = p[i2 * 3 + 2]
    vol +=
      ax[0] * (bx[1] * cx[2] - bx[2] * cx[1]) -
      ax[1] * (bx[0] * cx[2] - bx[2] * cx[0]) +
      ax[2] * (bx[0] * cx[1] - bx[1] * cx[0])
  }
  return vol / 6
}

export function surfaceArea(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const idx = geo.getIndex()
  const p = pos.array as Float32Array
  const triCount = idx ? idx.count / 3 : pos.count / 3
  const get = (i: number): Vec2_3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]
  let area = 0
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2
    const a = get(i0)
    const b = get(i1)
    const c = get(i2)
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    area += Math.hypot(nx, ny, nz) / 2
  }
  return area
}

type Vec2_3 = [number, number, number];

export interface RingBuild {
  geometry: THREE.BufferGeometry
  /** 내경 mm */
  innerDiameterMm: number
  innerRadiusMm: number
  /** 바깥 최대 반경 mm */
  outerRadiusMm: number
  /** 단면 최대 두께(바깥 돌출 포함) mm */
  profileMaxRadial: number
  profileAreaMm2: number
  segments: number
  profilePoints: number
}

export function buildRing(band: BandParams, pockets: BandPocket[] = []): RingBuild {
  const innerDiameterMm = ksToInnerDiameter(band.sizeKR)
  const innerRadiusMm = innerDiameterMm / 2
  const profile = buildProfile(band)
  // 원주 방향 정밀도: 약 0.34mm 간격 (트위스트 리브가 부드럽게 표현될 밀도).
  // 플러쉬 자리를 파낼 때는 단차가 매끈하게 보이도록 두 배로 촘촘히 나눕니다.
  const circumference = 2 * Math.PI * innerRadiusMm
  const stepMm = pockets.length ? 0.075 : 0.34
  const segments = Math.min(1200, Math.max(96, Math.round(circumference / stepMm)))
  const geometry = buildTubeGeometry(profile.points, innerRadiusMm, segments, profile.twist, pockets, 1 / band.widthMm, profile.outerCount)
  return {
    geometry,
    innerDiameterMm,
    innerRadiusMm,
    outerRadiusMm: innerRadiusMm + profile.maxRadial,
    profileMaxRadial: profile.maxRadial,
    profileAreaMm2: profile.area,
    segments,
    profilePoints: profile.points.length,
  }
}
