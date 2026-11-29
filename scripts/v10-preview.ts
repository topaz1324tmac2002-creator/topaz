/**
 * v10 검증용 렌더 — 노멀·러프니스 맵까지 반영하는 CPU 소프트웨어 래스터라이저.
 *
 * 실행: npm run preview:v10 -- <출력폴더>
 *   · 파베(테두리 레일·공유 비드) / 프롱 헤드(갤러리·캐서드럴) / 채널·바채널·베젤
 *   · 밴드 질감 9종(해머드·다이아몬드 컷 등) / 단면(스쿱·나이프 에지)
 * GPU 없이도 브라우저 뷰어와 같은 절차적 텍스처 결과를 눈으로 확인합니다.
 */
import * as THREE from 'three'
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { buildProfile, buildRing, outsideRadiusAt } from '../src/core/ring'
import { buildStones, type MeshPart } from '../src/core/stones'
import { GEMS, METALS, surfaceTexture } from '../src/core/catalog'
import { buildSurfaceMaps, textureRepeat, sampleNormal, sampleRoughness, type SurfaceMaps } from '../src/core/surface'
import type { Design, StoneParams, SurfaceTextureId } from '../src/core/types'
import { DEFAULT_DESIGN } from '../src/core/types'

/* ── PNG ─────────────────────────────────────────────── */
const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
const crc32 = (buf: Buffer): number => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function writePng(path: string, w: number, h: number, rgb: Uint8Array): void {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0
    Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1)
  }
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw, { level: 6 })),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  )
}

/* ── 수집 ─────────────────────────────────────────────── */
interface Tri {
  v: THREE.Vector3[]
  n: THREE.Vector3
  uv: [number, number][] | null
  color: THREE.Color
  metal: boolean
  /** 밴드 바깥면(질감이 얹히는 면)인지 — 안쪽·옆면은 매끈한 광택으로 그립니다 */
  textured: boolean
}

function collect(parts: MeshPart[], color: THREE.Color, metal: boolean, out: Tri[]): void {
  for (const part of parts) {
    const geo = part.geometry
    const pos = geo.getAttribute('position') as THREE.BufferAttribute
    const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute | undefined
    const idx = geo.getIndex()
    const groups = geo.groups && geo.groups.length ? geo.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }]
    const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    for (const grp of groups) {
      const textured = (grp.materialIndex ?? 0) === 0
      for (let t = grp.start; t < grp.start + grp.count; t += 3) {
        const uv: [number, number][] = []
        for (let k = 0; k < 3; k++) {
          const i = idx ? idx.getX(t + k) : t + k
          v[k].set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(part.matrix)
          if (uvAttr) uv.push([uvAttr.getX(i), uvAttr.getY(i)])
        }
        const n = new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0])).normalize()
        out.push({
          v: [v[0].clone(), v[1].clone(), v[2].clone()],
          n,
          uv: uv.length === 3 ? uv : null,
          color,
          metal,
          textured,
        })
      }
    }
  }
}

/* ── 렌더 ─────────────────────────────────────────────── */
const W = 1000
const H = 820

interface View {
  eye: THREE.Vector3
  target: THREE.Vector3
  fov: number
}

function render(
  tris: Tri[],
  view: View,
  path: string,
  maps: SurfaceMaps | null,
  repeat: { x: number; y: number },
  bg = 0x0d1015,
): void {
  const w = W
  const h = H
  const rgb = new Uint8Array(w * h * 3)
  const zbuf = new Float32Array(w * h).fill(Infinity)
  for (let y = 0; y < h; y++) {
    const t = y / h
    const c = new THREE.Color().setHex(bg).lerp(new THREE.Color().setHex(0x04060a), t * t)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3
      rgb[i] = Math.min(255, Math.round(c.r * 255))
      rgb[i + 1] = Math.min(255, Math.round(c.g * 255))
      rgb[i + 2] = Math.min(255, Math.round(c.b * 255))
    }
  }
  const cam = new THREE.PerspectiveCamera(view.fov, w / h, 0.1, 5000)
  cam.position.copy(view.eye)
  cam.lookAt(view.target)
  cam.updateMatrixWorld()
  cam.updateProjectionMatrix()
  const viewMat = new THREE.Matrix4().copy(cam.matrixWorldInverse)
  const projMat = new THREE.Matrix4().copy(cam.projectionMatrix)
  const lights = [
    { dir: new THREE.Vector3(0.45, 0.75, 0.5).normalize(), color: new THREE.Color(1, 0.98, 0.94), power: 1.15 },
    { dir: new THREE.Vector3(-0.6, 0.25, -0.5).normalize(), color: new THREE.Color(0.72, 0.84, 1), power: 0.5 },
    { dir: new THREE.Vector3(0.1, -0.4, 0.8).normalize(), color: new THREE.Color(1, 0.95, 0.9), power: 0.3 },
  ]

  for (const tri of tris) {
    const p = tri.v.map((v) => ({ e: v.clone().applyMatrix4(viewMat), s: new THREE.Vector3() }))
    if (p.some((q) => q.e.z > -0.05)) continue
    for (const q of p) {
      q.s.copy(q.e).applyMatrix4(projMat)
      q.s.x = (q.s.x * 0.5 + 0.5) * w
      q.s.y = (1 - (q.s.y * 0.5 + 0.5)) * h
    }
    const area = (p[1].s.x - p[0].s.x) * (p[2].s.y - p[0].s.y) - (p[2].s.x - p[0].s.x) * (p[1].s.y - p[0].s.y)
    if (Math.abs(area) < 1e-9) continue

    // 접선 프레임 — uv 가 있으면 uv 미분으로 탄젠트를 풉니다.
    let T: THREE.Vector3 | null = null
    let B: THREE.Vector3 | null = null
    if (tri.uv) {
      const [uv0, uv1, uv2] = tri.uv
      const e1 = new THREE.Vector3().subVectors(tri.v[1], tri.v[0])
      const e2 = new THREE.Vector3().subVectors(tri.v[2], tri.v[0])
      const du1 = uv1[0] - uv0[0]
      const dv1 = uv1[1] - uv0[1]
      const du2 = uv2[0] - uv0[0]
      const dv2 = uv2[1] - uv0[1]
      const det = du1 * dv2 - du2 * dv1
      if (Math.abs(det) > 1e-9) {
        const t = e1.clone().multiplyScalar(dv2).addScaledVector(e2, -dv1).multiplyScalar(1 / det).normalize()
        T = t
        B = new THREE.Vector3().crossVectors(tri.n, t).normalize()
      }
    }

    const minX = Math.max(0, Math.floor(Math.min(p[0].s.x, p[1].s.x, p[2].s.x)))
    const maxX = Math.min(w - 1, Math.ceil(Math.max(p[0].s.x, p[1].s.x, p[2].s.x)))
    const minY = Math.max(0, Math.floor(Math.min(p[0].s.y, p[1].s.y, p[2].s.y)))
    const maxY = Math.min(h - 1, Math.ceil(Math.max(p[0].s.y, p[1].s.y, p[2].s.y)))
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5
        const py = y + 0.5
        const w0 = ((p[1].s.x - px) * (p[2].s.y - py) - (p[2].s.x - px) * (p[1].s.y - py)) / area
        const w1 = ((p[2].s.x - px) * (p[0].s.y - py) - (p[0].s.x - px) * (p[2].s.y - py)) / area
        const w2 = 1 - w0 - w1
        if (w0 < 0 || w1 < 0 || w2 < 0) continue
        const inv = [1 / Math.max(1e-6, -p[0].e.z), 1 / Math.max(1e-6, -p[1].e.z), 1 / Math.max(1e-6, -p[2].e.z)]
        const denom = w0 * inv[0] + w1 * inv[1] + w2 * inv[2]
        const depth = 1 / denom
        const idx = y * w + x
        if (depth >= zbuf[idx]) continue
        zbuf[idx] = depth

        let N = tri.n.clone()
        const pos0 = tri.v[0]
        const V = new THREE.Vector3().subVectors(view.eye, pos0).normalize()
        if (N.dot(V) < 0) N.negate()
        let rough = 0.14
        if (maps && tri.metal && tri.textured && tri.uv && T && B) {
          const [u0, v0] = tri.uv[0]
          const [u1, v1] = tri.uv[1]
          const [u2, v2] = tri.uv[2]
          const uu = (u0 * w0 + u1 * w1 + u2 * w2) * repeat.x
          const vv = (v0 * w0 + v1 * w1 + v2 * w2) * repeat.y
          const [nx, ny, nz] = sampleNormal(maps, uu, vv)
          N = T.clone().multiplyScalar(nx).addScaledVector(B, ny).addScaledVector(N, nz).normalize()
          rough = Math.max(0.03, Math.min(1, sampleRoughness(maps, uu, vv)))
        }
        const shade = tri.metal ? shadeMetal(N, V, tri.color, rough, lights) : shadeGem(N, V, tri.color, lights)
        const k = idx * 3
        const map = (cc: number): number => Math.min(255, Math.round(Math.pow(1 - Math.exp(-cc), 1 / 2.2) * 255))
        rgb[k] = map(shade.r)
        rgb[k + 1] = map(shade.g)
        rgb[k + 2] = map(shade.b)
      }
    }
  }
  writePng(path, w, h, rgb)
}

function shadeMetal(
  N: THREE.Vector3,
  V: THREE.Vector3,
  base: THREE.Color,
  rough: number,
  lights: { dir: THREE.Vector3; color: THREE.Color; power: number }[],
): THREE.Color {
  let r = 0
  let g = 0
  let b = 0
  // 거칠기에 따른 하이라이트 퍼짐 — 매끈하면 좁고 세게, 거칠면 넓고 약하게.
  const sharp = Math.max(8, 2 / Math.pow(Math.max(0.02, rough), 2) - 2)
  const specGain = rough < 0.2 ? 2.6 : rough < 0.35 ? 1.1 : 0.35
  for (const L of lights) {
    const ndl = Math.max(0, N.dot(L.dir))
    r += base.r * ndl * L.power * 0.72
    g += base.g * ndl * L.power * 0.72
    b += base.b * ndl * L.power * 0.72
    const Hh = new THREE.Vector3().addVectors(L.dir, V).normalize()
    const s = Math.pow(Math.max(0, N.dot(Hh)), Math.min(sharp, 4000)) * L.power * specGain
    r += s * L.color.r
    g += s * L.color.g
    b += s * L.color.b
  }
  // 환경 반사 — 위쪽은 밝은 스튜디오, 아래는 어두운 바닥. 거칠면 퍼집니다.
  const refl = V.clone().negate().reflect(N).lerp(N, Math.min(0.85, rough * 1.6))
  const up = THREE.MathUtils.clamp(refl.y * 0.5 + 0.5, 0, 1)
  const band = Math.exp(-Math.pow((refl.y - 0.55) * 3.2, 2))
  const env = 0.1 + up * 0.5 + band * 0.45 * (1 - rough)
  const amb = 0.05
  return new THREE.Color(
    r + base.r * (env + amb),
    g + base.g * (env + amb),
    b + base.b * (env + amb),
  )
}

function shadeGem(
  N: THREE.Vector3,
  V: THREE.Vector3,
  base: THREE.Color,
  lights: { dir: THREE.Vector3; color: THREE.Color; power: number }[],
): THREE.Color {
  const dark = base.r + base.g + base.b < 0.25 ? 0.06 : 1
  const fres = Math.pow(1 - Math.max(0, N.dot(V)), 2.2) * dark
  let spec = 0
  for (const L of lights) {
    const Hh = new THREE.Vector3().addVectors(L.dir, V).normalize()
    spec += Math.pow(Math.max(0, N.dot(Hh)), 420) * L.power * 9 * dark
    spec += Math.pow(Math.max(0, N.dot(Hh)), 40) * L.power * 0.5 * dark
  }
  const upward = N.y
  const sky = THREE.MathUtils.clamp((upward + 0.25) / 1.25, 0, 1)
  const band = Math.exp(-Math.pow((upward - 0.28) * 4.2, 2))
  const env = 0.1 + sky * 0.75 + band * 0.35
  return new THREE.Color(
    base.r * (0.1 + env * 0.9 * dark) + fres * 0.45 + spec,
    base.g * (0.1 + env * 0.9 * dark) + fres * 0.47 + spec,
    base.b * (0.1 + env * 0.92 * dark) + fres * 0.55 + spec,
  )
}


/** 단면을 x 축으로 길게 밀어 만든 '단면 견본' — 도감처럼 단면 모양을 그대로 보여 줍니다. */
function extrudeSection(points: [number, number][], x0: number, x1: number): THREE.BufferGeometry {
  const n = points.length
  const pos: number[] = []
  const idx: number[] = []
  for (const x of [x0, x1]) for (const [r, a] of points) pos.push(x, r, a)
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n
    idx.push(i, i2, n + i, i2, n + i2, n + i)
  }
  const cr = points.reduce((s2, p) => s2 + p[0], 0) / n
  const ca = points.reduce((s2, p) => s2 + p[1], 0) / n
  for (const side of [0, 1]) {
    const x = side === 0 ? x0 : x1
    const ci = pos.length / 3
    pos.push(x, cr, ca)
    const base = side * n
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n
      if (side === 0) idx.push(ci, base + i2, base + i)
      else idx.push(ci, base + i, base + i2)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/* ── 씬 ─────────────────────────────────────────────── */const outDir = process.argv[2] ?? '/workspace/tmp/v10'
mkdirSync(outDir, { recursive: true })

interface Case {
  name: string
  band?: Partial<Design['band']>
  stone?: Partial<StoneParams>
  views: View[]
  texture?: SurfaceTextureId
  /** 단면 견본 모드 — 반지 대신 단면을 길게 밀어 그립니다 */
  section?: boolean
}

const baseBand = DEFAULT_DESIGN.band

function scene(c: Case): { tris: Tri[]; maps: SurfaceMaps | null; repeat: { x: number; y: number } } {
  const bandParams = { ...baseBand, ...(c.band ?? {}) }
  if (c.section) {
    const prof = buildProfile(bandParams)
    const geo = extrudeSection(prof.points as [number, number][], -13, 13)
    const tris: Tri[] = []
    collect([{ geometry: geo, matrix: new THREE.Matrix4() }], new THREE.Color(METALS.gold18k.color), true, tris)
    return { tris, maps: null, repeat: { x: 1, y: 1 } }
  }
  const design: Design = { ...DEFAULT_DESIGN, band: bandParams, stone: { ...DEFAULT_DESIGN.stone, ...(c.stone ?? {}) } }
  let band = buildRing(bandParams)
  const stones = buildStones(design.stone, {
    outerRadiusMm: band.outerRadiusMm,
    profileRadial: band.profileMaxRadial,
    widthMm: bandParams.widthMm,
    thicknessMm: bandParams.thicknessMm,
    outerRadiusAt: (axial) => band.innerRadiusMm + outsideRadiusAt(bandParams.outside, axial, bandParams.widthMm / 2, bandParams.thicknessMm),
  })
  if (stones.pockets.length) {
    band.geometry.dispose()
    band = buildRing(bandParams, stones.pockets)
  }
  const tris: Tri[] = []
  collect([{ geometry: band.geometry, matrix: new THREE.Matrix4() }], new THREE.Color(METALS[design.metal].color), true, tris)
  collect(stones.gems, new THREE.Color(GEMS[design.stone.gem].color), false, tris)
  collect(stones.metals, new THREE.Color(METALS[design.metal].color), true, tris)
  const texId = c.texture ?? bandParams.texture
  const tex = surfaceTexture(texId)
  const maps = tex.smooth ? null : buildSurfaceMaps(texId, 512)
  const circumference = 2 * Math.PI * band.innerRadiusMm
  return { tris, maps, repeat: textureRepeat(tex.patternMm, circumference) }
}

const Rb = 8.333 + 1.8

/** 반지 정면(축 방향)에서 헤드를 보는 단면 뷰 — 프롱·캐서드럴 실루엣 확인 */
const frontView = (dist: number): View => ({
  eye: new THREE.Vector3(0, Rb + dist * 0.16, dist),
  target: new THREE.Vector3(0, Rb + 0.2, 0),
  fov: 22,
})

/** 밴드 윗면(12시) 근처를 비스듬히 내려다보는 확대 뷰 */
const topClose = (dist: number, tilt: number, side: number): View => ({
  eye: new THREE.Vector3(side * dist * 0.55, Rb + dist * tilt, dist * 0.95),
  target: new THREE.Vector3(0, Rb + 0.4, 0),
  fov: 24,
})
/** 밴드 면을 따라 옆에서 보는 뷰 (질감 확인) */
const alongView = (dist: number): View => ({
  eye: new THREE.Vector3(dist * 0.92, Rb + dist * 0.32, dist * 0.42),
  target: new THREE.Vector3(0, Rb, 0),
  fov: 22,
})

const cases: Case[] = [
  {
    name: '01-pave',
    band: { widthMm: 4.6, thicknessMm: 2.0 },
    stone: { setting: 'pave', sizeMm: 1.2, count: 4, gem: 'diamond' },
    views: [topClose(16, 0.5, 0.4), alongView(17)],
  },
  {
    name: '02-prong-head',
    band: { thicknessMm: 2.0 },
    stone: { setting: 'prong6', shape: 'round', sizeMm: 7, prongMm: 1.1, gem: 'diamond' },
    views: [topClose(20, 0.55, 0.55), alongView(20), frontView(26)],
  },
  {
    name: '03-channel',
    band: { widthMm: 4.4, thicknessMm: 2.0 },
    stone: { setting: 'channel', shape: 'round', sizeMm: 5, gem: 'diamond' },
    views: [topClose(15, 0.42, 0.35), alongView(15)],
  },
  {
    name: '04-bar-channel',
    band: { widthMm: 4.4, thicknessMm: 2.0 },
    stone: { setting: 'barChannel', shape: 'round', sizeMm: 5, gem: 'diamond' },
    views: [topClose(15, 0.42, 0.35), alongView(15)],
  },
  {
    name: '05-bezel',
    band: { widthMm: 4, thicknessMm: 2.0 },
    stone: { setting: 'bezel', shape: 'round', sizeMm: 7, gem: 'blackDiamond' },
    views: [topClose(18, 0.5, 0.45), alongView(18)],
  },
  {
    name: '06-shared-prong',
    band: { widthMm: 3.6, thicknessMm: 2.0 },
    stone: { setting: 'sharedProng', shape: 'round', sizeMm: 3.2, count: 5, gem: 'diamond' },
    views: [topClose(15, 0.45, 0.35), alongView(15)],
  },
  { name: '10-texture-hammered', texture: 'hammered', stone: { count: 0 }, views: [alongView(16), topClose(14, 0.35, 0.3)] },
  { name: '11-texture-diamondcut', texture: 'diamondCut', stone: { count: 0 }, views: [alongView(16), topClose(14, 0.35, 0.3)] },
  { name: '12-texture-ice', texture: 'ice', stone: { count: 0 }, views: [alongView(16), topClose(14, 0.35, 0.3)] },
  { name: '13-texture-satin', texture: 'satin', stone: { count: 0 }, views: [alongView(16)] },
  { name: '14-texture-florentine', texture: 'florentine', stone: { count: 0 }, views: [alongView(16)] },
  { name: '15-section-knife-edge', section: true, band: { outside: 'knifeEdge', widthMm: 5, thicknessMm: 2 }, texture: 'polish', stone: { count: 0 }, views: [{ eye: new THREE.Vector3(30, 7, 7), target: new THREE.Vector3(9, 1, 0), fov: 22 }] },
  { name: '16-section-scooped', section: true, band: { outside: 'halfRound', inside: 'scooped', widthMm: 5, thicknessMm: 2 }, texture: 'matte', stone: { count: 0 }, views: [{ eye: new THREE.Vector3(30, 9, 7), target: new THREE.Vector3(9, 1, 0), fov: 22 }] },
  { name: '17-section-halfround-edge', section: true, band: { outside: 'halfRoundEdge', widthMm: 5, thicknessMm: 2 }, texture: 'polish', stone: { count: 0 }, views: [{ eye: new THREE.Vector3(30, 7, 7), target: new THREE.Vector3(9, 1, 0), fov: 22 }] },
  { name: '18-section-flat-comfort', section: true, band: { outside: 'flat', inside: 'comfort', widthMm: 5, thicknessMm: 2 }, texture: 'polish', stone: { count: 0 }, views: [{ eye: new THREE.Vector3(30, 7, 7), target: new THREE.Vector3(9, 1, 0), fov: 22 }] },
]

const only = process.env.ONLY
for (const c of cases) {
  if (only && !c.name.includes(only)) continue
  const { tris, maps, repeat } = scene(c)
  c.views.forEach((v, i) => {
    const suffix = c.views.length > 1 ? `-${'abc'[i]}` : ''
    render(tris, v, `${outDir}/${c.name}${suffix}.png`, maps, repeat)
  })
  console.log('rendered', c.name, 'tris', tris.length, 'tex', maps?.id ?? 'smooth')
}
