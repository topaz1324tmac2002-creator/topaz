/**
 * 코어 검증 스크립트 — 브라우저 없이 기하·중량·수밀성·STL을 실제 값으로 확인합니다.
 *
 * 실행: npm run verify
 * (three.js 지오메트리 연산만 사용하므로 Node에서 그대로 돌아갑니다.)
 */
import * as THREE from 'three'
import { buildProfile, buildRing, outsideRadiusAt } from '../src/core/ring'
import { buildStones, buildGemGeometry, buildMeleeGeometry, estimateCarat } from '../src/core/stones'
import { surfaceRadius, ENGRAVE_STANDOFF_MM } from '../src/core/engraving'
import { stoneOutlineMm, outlineAtAngle, outlinePerimeter, sampleOutline } from '../src/core/shapes'
import { analyzeGeometry, measure, weightGrams } from '../src/core/measure'
import { buildBinarySTL, countTriangles, stlFileName } from '../src/core/stl'
import { GEMS, GEM_ORDER, METALS, PRONG_COUNTS, SETTINGS, STONE_SHAPES, SURFACE_TEXTURES, innerCircumference, innerDiameterToUs, ksToInnerDiameter, surfaceTexture } from '../src/core/catalog'
import { buildSurfaceMaps, clearSurfaceCache, sampleNormal, textureRepeat } from '../src/core/surface'
import { DEFAULT_DESIGN, type BandParams, type Design, type InsideProfile, type OutsideProfile, type SettingType, type StoneShape, type SurfaceTextureId } from '../src/core/types'

let failed = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const near = (a: number, b: number, rel: number): boolean => Math.abs(a - b) <= Math.abs(b) * rel

const band = (patch: Partial<BandParams> = {}): BandParams => ({ ...DEFAULT_DESIGN.band, ...patch })

console.log('\n── 호수 환산 (PRD 부록 A) ──')
const d1 = ksToInnerDiameter(1)
const d12 = ksToInnerDiameter(12)
const d30 = ksToInnerDiameter(30)
check('KS 1호 = 내경 13.00mm', near(d1, 13, 1e-9), d1.toFixed(3))
check('KS 12호 = 내경 16.667mm', near(d12, 16.667, 1e-4), d12.toFixed(3))
check('KS 30호 = 내경 22.667mm', near(d30, 22.667, 1e-4), d30.toFixed(3))
check('KS 12호 → US 약 6.2호', near(innerDiameterToUs(d12), 6.2, 0.02), innerDiameterToUs(d12).toFixed(2))
check('KS 12호 안둘레 52.4mm', near(innerCircumference(d12), 52.36, 0.01), innerCircumference(d12).toFixed(2))

console.log('\n── 바깥면 단면 4종 × 안쪽면 4종 (KS12 · 폭4.0 · 두께1.8) ──')
const outsides: OutsideProfile[] = ['flat', 'halfRound', 'knifeEdge', 'halfRoundEdge']
const insides: InsideProfile[] = ['lightComfort', 'comfort', 'heavyComfort', 'scooped']
const areaByOutside = new Map<OutsideProfile, number>()
for (const outside of outsides) {
  for (const inside of insides) {
    const b = band({ outside, inside })
    const p = buildProfile(b)
    const ring = buildRing(b)
    const stats = analyzeGeometry(ring.geometry)
    check(
      `${outside}/${inside}: 수밀(열린 엣지 0)`,
      stats.openEdges === 0 && stats.nonManifoldEdges === 0,
      `열린 엣지 ${stats.openEdges}, 비다양체 ${stats.nonManifoldEdges}, 삼각형 ${stats.triangles}`,
    )
    check(`${outside}/${inside}: 최대 반경이 단면 두께 범위 안`, ring.profileMaxRadial <= b.thicknessMm + 1e-6, `${ring.profileMaxRadial.toFixed(3)}mm ≤ ${b.thicknessMm.toFixed(3)}mm`)
    check(`${outside}/${inside}: 단면적 > 0`, p.area > 1, `${p.area.toFixed(2)}mm²`)
    // 호수(내경)는 단면과 무관하게 정확해야 합니다 — 안쪽 최소 반경 = 내경 반경
    const pos = ring.geometry.getAttribute('position') as THREE.BufferAttribute
    let minR = Infinity
    for (let i = 0; i < pos.count; i++) minR = Math.min(minR, Math.hypot(pos.getX(i), pos.getY(i)))
    check(`${outside}/${inside}: 내경(호수) 유지`, minR - ring.innerRadiusMm < 0.06 && minR >= ring.innerRadiusMm - 1e-4, `최소 반경 ${minR.toFixed(4)}mm (내경 ${ring.innerRadiusMm.toFixed(4)}mm)`)
    void analyzeGeometry
    if (inside === 'comfort') areaByOutside.set(outside, p.area)
  }
}
check(
  '바깥면 4종의 단면적이 서로 구분된다',
  new Set([...areaByOutside.values()].map((v) => v.toFixed(2))).size >= 3,
  [...areaByOutside.entries()].map(([k, v]) => `${k} ${v.toFixed(2)}mm²`).join(' · '),
)
{
  // 위그림 검사 — 안쪽면 모서리 라운드와 스쿱 파임이 실제로 다르게 나타나는지
  const light = buildProfile(band({ outside: 'halfRound', inside: 'lightComfort' }))
  const heavy = buildProfile(band({ outside: 'halfRound', inside: 'heavyComfort' }))
  const scoop = buildProfile(band({ outside: 'halfRound', inside: 'scooped' }))
  check('컴포트 핏이 강할수록 안쪽 모서리가 더 깎인다', heavy.area < light.area, `${light.area.toFixed(2)} → ${heavy.area.toFixed(2)}mm²`)
  const maxInner = (p: { points: [number, number][] }): number => Math.max(...p.points.filter((q) => Math.abs(q[1]) < 1e-6).map((q) => q[0]))
  check('스쿱: 안쪽면이 오목하게 파인다(가운데가 안쪽으로)', maxInner(scoop) > 0.2, `가운데 파임 ${maxInner(scoop).toFixed(2)}mm`)
  check('스쿱 밴드도 수밀', analyzeGeometry(buildRing(band({ inside: 'scooped' })).geometry).watertight)
}

console.log('\n── 트위스트(나선 리브) 밴드 ──')
{
  const b = band({ outside: 'halfRound', twist: true })
  const ring = buildRing(b)
  const geo = ring.geometry
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  let minR = Infinity
  let maxR = 0
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i))
    minR = Math.min(minR, r)
    maxR = Math.max(maxR, r)
  }
  check('트위스트: 안쪽 원통면 유지(내경 동일)', near(minR, ring.innerRadiusMm, 1e-6), `최소 반경 ${minR.toFixed(4)}mm / 내경 반경 ${ring.innerRadiusMm.toFixed(4)}mm`)
  check(
    '트위스트: 리브가 바깥으로만 솟는다',
    maxR <= ring.innerRadiusMm + ring.profileMaxRadial + 1e-3,
    `최대 ${maxR.toFixed(3)}mm ≤ ${(ring.innerRadiusMm + ring.profileMaxRadial).toFixed(3)}mm`,
  )
  const stats = analyzeGeometry(geo)
  check('트위스트: 수밀(주물 가능)', stats.watertight, `열린 엣지 ${stats.openEdges}`)
  // 리브가 실제로 반경을 흔드는지(평평한 회전체가 아닌지)
  let varSum = 0
  let n = 0
  const seg = ring.segments
  for (let j = 0; j < pos.count; j += 1) {
    const idx = j
    // 같은 축방향·프로파일 위치에서 이웃 각도끼리 반경 차이를 봅니다.
    if (idx % seg === 0 && idx + seg < pos.count) {
      const r1 = Math.hypot(pos.getX(idx), pos.getY(idx))
      const r2 = Math.hypot(pos.getX(idx + seg), pos.getY(idx + seg))
      varSum += Math.abs(r1 - r2)
      n++
    }
  }
  check('트위스트: 각도에 따라 반경이 변한다', n > 0 && varSum / Math.max(1, n) > 0.01, `평균 인접 편차 ${(varSum / Math.max(1, n)).toFixed(4)}mm`)
}

console.log('\n── 파푸스 정리와 대조 (평면 밴드 체적) ──')
{
  const b = band({ outside: 'flat', inside: 'lightComfort' })
  const p = buildProfile(b)
  const ring = buildRing(b)
  const stats = analyzeGeometry(ring.geometry)
  // 체적 = 2π × 단면 도심 반경 × 단면적 (도심 반경 ≈ 내경/2 + 두께/2)
  const rc = ksToInnerDiameter(b.sizeKR) / 2 + b.thicknessMm / 2
  const analytic = 2 * Math.PI * rc * p.area
  check('체적이 파푸스 정리와 1% 이내 일치', near(stats.volumeMm3, analytic, 0.01), `메쉬 ${stats.volumeMm3.toFixed(1)}mm³ vs 이론 ${analytic.toFixed(1)}mm³`)
}

console.log('\n── 컴포트 핏 ──')
{
  const off = buildProfile(band({ inside: 'lightComfort' }))
  const strong = buildProfile(band({ inside: 'heavyComfort' }))
  check('컴포트 핏이 단면적을 줄인다(내경 유지)', strong.area < off.area && strong.area > off.area * 0.8, `${off.area.toFixed(2)} → ${strong.area.toFixed(2)}mm²`)
  const ringOff = buildRing(band({ inside: 'lightComfort' }))
  const ringStrong = buildRing(band({ inside: 'heavyComfort' }))
  check('컴포트 핏에서도 내경 동일', Math.abs(ringOff.innerDiameterMm - ringStrong.innerDiameterMm) < 1e-9)
  check('컴포트 핏 메쉬도 수밀', analyzeGeometry(ringStrong.geometry).watertight)
}

console.log('\n── 스톤 모양 6종 (브릴리언트 · 스텝 · 캐보션) ──')
{
  const shapes: StoneShape[] = ['round', 'oval', 'pear', 'marquise', 'emerald', 'cabochon']
  for (const shape of shapes) {
    const spec = STONE_SHAPES.find((s) => s.id === shape)!
    const geo = buildGemGeometry(shape, 5)
    const stats = analyzeGeometry(geo)
    const outline = stoneOutlineMm(shape, 5)
    const longAxis = Math.max(...outline.map((p) => Math.abs(p[0]))) * 2
    check(
      `${spec.label}: 보석 메쉬 수밀 · 체적 > 0`,
      stats.watertight && stats.volumeMm3 > 1,
      `${stats.volumeMm3.toFixed(1)}mm³ · 삼각형 ${stats.triangles} · 열린 엣지 ${stats.openEdges}`,
    )
    check(
      `${spec.label}: 긴 축 = ${(5 * spec.aspect).toFixed(1)}mm`,
      near(longAxis, 5 * spec.aspect, 0.02),
      `실제 ${longAxis.toFixed(2)}mm · 외곽 길이 ${outlinePerimeter(outline).toFixed(2)}mm`,
    )
    const carat = estimateCarat(5, shape)
    check(`${spec.label}: 캐럿 추정 > 0`, carat > 0.1, `${carat.toFixed(2)}ct`)
  }
  // 브릴리언트/스텝은 각 면이 납작하게 보이도록 비색인(flat) 지오메트리,
  // 캐보션은 매끈한 곡면이 되도록 색인(smooth) 지오메트리를 유지합니다.
  const faceted = ['round', 'oval', 'pear', 'marquise', 'emerald'] as StoneShape[]
  const flatOk = faceted.every((sh) => buildGemGeometry(sh, 5).getIndex() === null)
  check('브릴리언트·스텝 컷: 납작한 패싯(비색인 + 면 법선)', flatOk)
  check('캐보션: 매끈한 곡면(색인 + 정점 법선)', buildGemGeometry('cabochon', 5).getIndex() !== null)
  const emeraldOutline = stoneOutlineMm('emerald', 5)
  const corners = emeraldOutline.filter((p, i) => {
    const a = emeraldOutline[(i - 1 + emeraldOutline.length) % emeraldOutline.length]
    const b = emeraldOutline[(i + 1) % emeraldOutline.length]
    const v1 = [p[0] - a[0], p[1] - a[1]]
    const v2 = [b[0] - p[0], b[1] - p[1]]
    const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1)
    return cos < Math.cos((20 * Math.PI) / 180)
  })
  check('에메랄드컷: 깎은 모서리 8개(직사각형 스텝 컷)', corners.length === 8, `모서리 ${corners.length}개`)

  // 스톤마다 밴드 안쪽을 뚫지 않는지(모양 × 세팅)
  const ringForStone = buildRing(band())
  for (const shape of shapes) {
    const laid = buildStones(
      { ...DEFAULT_DESIGN.stone, shape, setting: 'halo', count: 1, sizeMm: 6 },
      { outerRadiusMm: ringForStone.outerRadiusMm, profileRadial: ringForStone.profileMaxRadial },
    )
    let minR = Infinity
    for (const g of laid.gems) {
      const p = g.geometry.getAttribute('position') as THREE.BufferAttribute
      for (let i = 0; i < p.count; i++) {
        const v = new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(g.matrix)
        minR = Math.min(minR, Math.hypot(v.x, v.y))
      }
    }
    check(`${shape}: 보석이 손가락 면을 뚫지 않는다`, minR > ringForStone.innerRadiusMm - 0.01, `최소 반경 ${minR.toFixed(2)}mm ≥ ${ringForStone.innerRadiusMm.toFixed(2)}mm`)
  }
  const melee = analyzeGeometry(buildMeleeGeometry(1.2))
  check('메레 스톤(라운드 브릴리언트) 수밀', melee.watertight, `삼각형 ${melee.triangles}`)
}

console.log('\n── 보석 색 6종 ──')
{
  check('보석 프리셋 6종', GEM_ORDER.length === 6, GEM_ORDER.map((id) => GEMS[id].name).join(' · '))
  const iors = GEM_ORDER.map((id) => GEMS[id].ior)
  check('굴절률이 서로 구분된다', new Set(iors.map((v) => v.toFixed(2))).size >= 4, iors.join(' / '))
  check('루비는 붉은 계열', (GEMS.ruby.color >> 16) > 0x80 && (GEMS.ruby.color & 0xff) < 0x60, `#${GEMS.ruby.color.toString(16)}`)
  check('사파이어는 푸른 계열', (GEMS.sapphire.color & 0xff) > 0x80, `#${GEMS.sapphire.color.toString(16)}`)
  check('시트린은 황금색 계열', (GEMS.citrine.color >> 16) > 0xc0 && (GEMS.citrine.color & 0xff) < 0x60, `#${GEMS.citrine.color.toString(16)}`)
  check('토파즈는 하늘색 계열', (GEMS.topaz.color & 0xff) > 0xb0, `#${GEMS.topaz.color.toString(16)}`)

  const blk = GEMS.blackDiamond
  check('블랙 다이아몬드 몸체가 깊은 검정', (blk.color >> 16) <= 0x18 && (blk.color & 0xff) <= 0x18, `#${blk.color.toString(16)}`)
  check('블랙 다이아몬드는 투과하지 않는다', blk.opaque === true && blk.transmission === 0, `opaque ${blk.opaque}, transmission ${blk.transmission}`)
  check(
    '블랙 다이아몬드 표면 반사가 살아 있다',
    blk.roughness <= 0.03 && (blk.clearcoat ?? 0) >= 0.8 && (blk.clearcoatRoughness ?? 1) <= 0.01 && (blk.specularIntensity ?? 1) > 0,
    `거칠기 ${blk.roughness}, 코트 ${blk.clearcoat}/${blk.clearcoatRoughness}, 하이라이트 ${blk.specularIntensity}`,
  )
  check(
    '블랙 다이아몬드는 환경 반사를 낮춘다',
    blk.envIntensity <= GEMS.diamond.envIntensity * 0.2,
    `환경 반사 ${blk.envIntensity} (다이아몬드 ${GEMS.diamond.envIntensity} 대비 ${Math.round((blk.envIntensity / GEMS.diamond.envIntensity) * 100)}%)`,
  )
  check('블랙 다이아몬드 굴절률은 다이아몬드와 같다', Math.abs(blk.ior - GEMS.diamond.ior) < 1e-6, `IOR ${blk.ior}`)
}

console.log('\n── 스톤 & 세팅 (모양 × 세팅 조합) ──')
{
  const ring = buildRing(band())
  const one = buildStones({ ...DEFAULT_DESIGN.stone, count: 1, sizeMm: 4 }, { outerRadiusMm: ring.outerRadiusMm })
  check('스톤 1개: 보석 1 + 세팅 부품', one.gems.length === 1 && one.metals.length > 0, `보석 ${one.gems.length}, 금속부 ${one.metals.length}`)
  check('프롱 금속부 수밀', one.metals.every((m) => analyzeGeometry(m.geometry).watertight))

  const five = buildStones({ ...DEFAULT_DESIGN.stone, count: 5, sizeMm: 3 }, { outerRadiusMm: ring.outerRadiusMm })
  check('스톤 5개 배치', five.gems.length === 5, `간격 ${five.stepDeg.toFixed(1)}°`)
  check('스톤 5개 간섭 경고 없음', five.warnings.length === 0)

  const many = buildStones({ ...DEFAULT_DESIGN.stone, count: 9, sizeMm: 7 }, { outerRadiusMm: ring.outerRadiusMm })
  check('과밀 배치 시 경고 발생', many.warnings.length > 0, many.warnings[0]?.slice(0, 40))

  const settings: SettingType[] = [
    'basket', 'pegHead', 'decorative', 'vProng', 'bezel', 'halfBezel', 'channel', 'barChannel',
    'brightCut', 'bridgeAccent', 'illusion', 'trellis', 'halo', 'pave', 'flush', 'sharedProng',
  ]
  const shapes: StoneShape[] = ['round', 'oval', 'pear', 'marquise', 'emerald', 'cabochon']
  for (const setting of settings) {
    const label = SETTINGS.find((s) => s.id === setting)!.label
    let allOk = true
    let gemTotal = 0
    let metalTotal = 0
    const bad: string[] = []
    for (const shape of shapes) {
      const layout = buildStones({ ...DEFAULT_DESIGN.stone, shape, setting, count: 1, sizeMm: 5 }, { outerRadiusMm: ring.outerRadiusMm })
      gemTotal += layout.gems.length
      metalTotal += layout.metals.length
      // 플러쉬는 금속 부품 대신 밴드에 자리(pocket)를 팝니다 — 금속부 검사에서 제외합니다.
      const metalOk =
        setting === 'flush'
          ? layout.metals.length === 0 && layout.pockets.length > 0
          : layout.metals.length > 0 && layout.metals.every((m) => analyzeGeometry(m.geometry).watertight)
      // 보석 검증은 "퇴화하지 않았는가"(수밀 + 0보다 확실히 큰 체적).
      // 헤일로 팁처럼 곡률이 큰 자리의 메레는 실제로도 작으므로 0.2mm³ 같은 크기 하한은 두지 않습니다.
      const gemOk = layout.gems.every((g) => {
        const st = analyzeGeometry(g.geometry)
        return st.watertight && st.volumeMm3 > 0.02
      })
      if (!metalOk || !gemOk) {
        allOk = false
        bad.push(shape)
      }
    }
    check(`${label}: 6가지 모양 모두 금속부 수밀`, allOk, `${metalTotal}개 금속부 · 보석 ${gemTotal}개${bad.length ? ` · 실패 ${bad.join(',')}` : ''}`)
  }

  const halo = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'halo', count: 1, sizeMm: 5, shape: 'oval' }, { outerRadiusMm: ring.outerRadiusMm })
  check('헤일로: 센터 + 메레 링(8개 이상)', halo.gems.length >= 9, `보석 ${halo.gems.length}개`)
  const haloPear = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'halo', count: 1, sizeMm: 5, shape: 'pear' }, { outerRadiusMm: ring.outerRadiusMm })
  check('헤일로: 페어 윤곽을 따라 배치', haloPear.gems.length >= 9, `보석 ${haloPear.gems.length}개`)

  const channel = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'channel', count: 1, sizeMm: 5 }, { outerRadiusMm: ring.outerRadiusMm })
  check('채널: 센터 + 양쪽 메레 줄(6개)', channel.gems.length === 7, `보석 ${channel.gems.length}개`)
  check('채널: 두 개의 금속 벽 + 바닥(수밀)', channel.metals.length >= 2 && channel.metals.every((m) => analyzeGeometry(m.geometry).watertight), `${channel.metals.length}개 금속부`)

  const none = buildStones({ ...DEFAULT_DESIGN.stone, count: 0 }, { outerRadiusMm: ring.outerRadiusMm })
  check('스톤 0개 → 부품 없음', none.gems.length === 0 && none.metals.length === 0)

}

console.log('\n── 각인 위치 계산 (확대·축소 가시성의 근본 원인) ──')
{
  const b = band()
  const ring = buildRing(b)
  const prof = buildProfile(b).points
  const innerR = ring.innerRadiusMm
  const outerAtCenter = surfaceRadius(prof, 0, 'outer')
  const innerAtCenter = surfaceRadius(prof, 0, 'inner')
  check('바깥면 표면 반경(중앙) = 단면 두께', near(outerAtCenter, b.thicknessMm, 0.02), `${outerAtCenter.toFixed(3)}mm`)
  check('안쪽면 표면 반경(중앙) = 0 (원통면)', Math.abs(innerAtCenter) < 1e-6, `${innerAtCenter.toFixed(4)}mm`)
  const innerPatch = innerR + innerAtCenter - ENGRAVE_STANDOFF_MM
  check(
    '안쪽 각인 패치가 손가락 구멍 쪽에 놓인다(금속 속이 아님)',
    innerPatch < innerR && innerPatch > innerR - 0.5,
    `패치 반경 ${innerPatch.toFixed(3)}mm < 내경 ${innerR.toFixed(3)}mm`,
  )
  const outerPatch = innerR + outerAtCenter + ENGRAVE_STANDOFF_MM
  check('바깥 각인 패치가 금속 바깥에 놓인다', outerPatch > innerR + outerAtCenter, `${outerPatch.toFixed(3)}mm`)

  // 폭 전체에 걸쳐 안쪽/바깥쪽 표면 반경이 단면을 벗어나지 않는지
  let ok = true
  const width = b.widthMm
  for (let k = 0; k <= 32; k++) {
    const a = -width / 2 + (width * k) / 32
    const rIn = surfaceRadius(prof, a, 'inner')
    const rOut = surfaceRadius(prof, a, 'outer')
    // 컴포트 핏 필렛 때문에 안쪽 반경은 0~0.3mm 사이에서 변합니다(그게 정상).
    if (rIn < -0.001 || rIn > 0.4 || rOut < rIn - 0.001 || rOut > b.thicknessMm + 0.001) ok = false
  }
  check('폭 전 구간에서 0 ≤ 안쪽 ≤ 바깥 ≤ 두께', ok)

  // 평면/베벨/트위스트 단면도 같은 규칙
  for (const profile of ['flat', 'bevel', 'twist'] as ProfileId[]) {
    const p2 = buildProfile(band({ profile })).points
    const rIn = surfaceRadius(p2, 0, 'inner')
    check(`${profile}: 안쪽 표면 반경(중앙) ≈ 0`, Math.abs(rIn) < 0.02, `${rIn.toFixed(4)}mm`)
  }
}

console.log('\n── 종합 계측 + STL ──')
{
  const b = band()
  const ring = buildRing(b)
  const stones = buildStones(DEFAULT_DESIGN.stone, { outerRadiusMm: ring.outerRadiusMm })
  const m = measure({ bandGeometry: ring.geometry, metalParts: stones.metals, gemCount: stones.gems.length })
  check('종합 검증 수밀', m.allWatertight, `체적 ${m.metalVolumeCm3.toFixed(3)}cm³`)
  check('삼각형 수 > 5000', m.totalTriangles > 5000, `${m.totalTriangles}`)

  const parts = [{ geometry: ring.geometry, matrix: new THREE.Matrix4() }, ...stones.metals]
  const tris = countTriangles(parts)
  const blob = buildBinarySTL(parts, { header: 'verify' })
  check('STL 크기 = 84 + 50×삼각형', blob.size === 84 + tris * 50, `${blob.size} bytes / ${tris} triangles`)
  check('STL 파일명 규칙', stlFileName({ sizeKR: 12, profile: 'halfRound', widthMm: 4, thicknessMm: 1.8 }) === 'ring_KS12_halfRound_w4.0_t1.8_v1.stl', stlFileName({ sizeKR: 12, profile: 'halfRound', widthMm: 4, thicknessMm: 1.8 }))
}

console.log('\n── 새 옵션 STL (트위스트 · 새 모양 · 헤일로 · 채널) ──')
{
  const cases: { label: string; design: Design }[] = [
    { label: '트위스트 단면', design: { ...DEFAULT_DESIGN, band: { ...DEFAULT_DESIGN.band, twist: true } } },
    { label: '페어 + 헤일로', design: { ...DEFAULT_DESIGN, stone: { ...DEFAULT_DESIGN.stone, shape: 'pear', setting: 'halo' } } },
    { label: '마퀴즈 + 베젤', design: { ...DEFAULT_DESIGN, stone: { ...DEFAULT_DESIGN.stone, shape: 'marquise', setting: 'bezel' } } },
    { label: '에메랄드 + 채널', design: { ...DEFAULT_DESIGN, stone: { ...DEFAULT_DESIGN.stone, shape: 'emerald', setting: 'channel' } } },
    { label: '캐보션 + 프롱6', design: { ...DEFAULT_DESIGN, stone: { ...DEFAULT_DESIGN.stone, shape: 'cabochon', setting: 'basket', prongCount: 6 } } },
    { label: '루비 오벌', design: { ...DEFAULT_DESIGN, stone: { ...DEFAULT_DESIGN.stone, shape: 'oval', gem: 'ruby', setting: 'halo' } } },
  ]
  for (const c of cases) {
    const ring = buildRing(c.design.band)
    const stones = buildStones(c.design.stone, { outerRadiusMm: ring.outerRadiusMm })
    const m = measure({ bandGeometry: ring.geometry, metalParts: stones.metals, gemCount: stones.gems.length })
    const parts = [{ geometry: ring.geometry, matrix: new THREE.Matrix4() }, ...stones.metals]
    const blob = buildBinarySTL(parts, { header: c.label })
    const tris = countTriangles(parts)
    check(
      `${c.label}: STL 수밀 · 정상 크기`,
      m.allWatertight && blob.size === 84 + tris * 50,
      `삼각형 ${tris} · 금속 ${m.metalVolumeCm3.toFixed(3)}cm³ · 보석 ${stones.gems.length}개`,
    )
  }
}

console.log('\n── 세팅 지오메트리 정합성 (v7: 채널·헤일로·프롱) ──')
{
  const ring = buildRing(band())
  const geoRing = { outerRadiusMm: ring.outerRadiusMm, profileRadial: ring.profileMaxRadial }
  const shapeOf = (id: StoneShape) => STONE_SHAPES.find((s) => s.id === id)!

  // 채널 — 메레가 레일 홈 "안쪽"에 앉고, 거들 가장자리가 레일 립에 물려야 합니다.
  for (const sizeMm of [3, 5, 7]) {
    const ch = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'channel', count: 1, sizeMm }, geoRing)
    const c = ch.info.channel!
    check(
      `채널 ${sizeMm}mm: 레일이 메레 거들 가장자리를 문다`,
      c.railInnerZ < c.meleeMm * 0.5,
      `레일 안쪽 면 z ${c.railInnerZ.toFixed(3)}mm < 거들 반경 ${(c.meleeMm * 0.5).toFixed(3)}mm`,
    )
    check(
      `채널 ${sizeMm}mm: 메레 거들이 레일 윗면 아래(홈 안쪽)에 있다`,
      c.railTopY >= 0 && c.railTopY <= c.meleeMm * 0.1,
      `레일 윗면 y ${c.railTopY.toFixed(3)}mm (거들면 0 기준)`,
    )
    check(
      `채널 ${sizeMm}mm: 메레를 촘촘한 채널 피치로 물린다`,
      c.pitchMm <= c.meleeMm * 1.15,
      `피치 ${c.pitchMm.toFixed(3)}mm / 메레 1개 ${c.meleeMm.toFixed(2)}mm (${(c.pitchMm / c.meleeMm).toFixed(2)}d)`,
    )
    check(
      `채널 ${sizeMm}mm: 첫 메레가 센터 스톤 거들과 겹치지 않는다`,
      c.firstGapMm >= sizeMm * shapeOf('round').aspect * 0.5 + c.meleeMm * 0.5,
      `첫 메레 중심 ${c.firstGapMm.toFixed(2)}mm ≥ 센터 반지름+메레 반지름 ${(sizeMm * 0.5 + c.meleeMm * 0.5).toFixed(2)}mm`,
    )
    // 실제 메쉬: 레일 윗면(최대 반경)이 메레 거들면보다 바깥에 있어야 스톤이 홈 안쪽에 들어간 것입니다.
    const unitGeo = ch.metals[0].geometry
    unitGeo.computeBoundingBox()
    const railTopWorld = Math.max(
      ...ch.metals
        .filter((m) => m.geometry === unitGeo)
        .map((m) => new THREE.Vector3(0, unitGeo.boundingBox!.max.y, 0).applyMatrix4(m.matrix).length()),
    )
    const girdleRadius = new THREE.Vector3().setFromMatrixPosition(ch.gems[1].matrix).length()
    check(
      `채널 ${sizeMm}mm: 메레 거들이 레일 안쪽으로 들어갔다(월드 좌표)`,
      railTopWorld > girdleRadius,
      `레일 윗면 반경 ${railTopWorld.toFixed(3)}mm > 메레 거들 반경 ${girdleRadius.toFixed(3)}mm`,
    )
  }

  // 헤일로 — 공유 비드가 메레 중심보다 바깥(외곽)에 있어야 합니다.
  for (const shape of ['round', 'oval', 'pear'] as StoneShape[]) {
    const hl = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'halo', count: 1, shape, sizeMm: 6 }, geoRing)
    const h = hl.info.halo!
    check(
      `헤일로(${shape}): 비드가 메레 중심보다 바깥 테두리에 있다`,
      h.beadOffsetMm > 0,
      `바깥 오프셋 +${h.beadOffsetMm.toFixed(3)}mm (메레 중심 고리 기준, 메레 ${h.meleeMm.toFixed(2)}mm)`,
    )
    check(
      `헤일로(${shape}): 비드가 아래 레일에 닿아 금속이 이어진다`,
      h.beadOffsetMm > 0 && Math.abs(-0.18 * h.meleeMm - h.beadRadiusMm - h.railTopY) <= h.meleeMm * 0.06,
      `비드 바닥 ${(-0.18 * h.meleeMm - h.beadRadiusMm).toFixed(3)}mm ≈ 레일 윗면 ${h.railTopY.toFixed(3)}mm`,
    )
    check(
      `헤일로(${shape}): 메레 거들이 레일 윗면 위로 떠 보인다`,
      -h.railTopY >= h.meleeMm * 0.3,
      `거들 0 대비 레일 윗면 ${h.railTopY.toFixed(3)}mm`,
    )
  }

  // 프롱 — 발톱이 크라운 안쪽으로 들어가고, 다석에서는 이웃을 향해 발을 세우지 않습니다.
  for (const pc of [4, 6] as const) {
    const setting: SettingType = 'basket'
    const one = buildStones({ ...DEFAULT_DESIGN.stone, setting, prongCount: pc, count: 1, sizeMm: 6 }, geoRing)
    const p1 = one.info.prongs!
    check(`프롱(${pc}발) 단석: 발톱이 크라운 표면 안쪽을 문다`, p1.tipInsetMm > 0, `${p1.tipInsetMm.toFixed(3)}mm 들어감 · 각도 ${p1.anglesDeg.join('/')}°`)
    check(`프롱(${pc}발) 단석: 발 개수 = ${pc}`, p1.anglesDeg.length + p1.vProngs === pc)

    const five = buildStones({ ...DEFAULT_DESIGN.stone, setting, prongCount: pc, count: 5, sizeMm: 3 }, geoRing)
    const p5 = five.info.prongs!
    const worstCos = Math.max(...p5.anglesDeg.map((a) => Math.abs(Math.cos((a * Math.PI) / 180))))
    check(
      `프롱(${pc}발) 다석: 이웃 스톤 쪽(접선 축)에 발을 세우지 않는다`,
      worstCos <= 0.52,
      `각도 ${p5.anglesDeg.join('/')}° · 접선 성분 최대 ${worstCos.toFixed(2)}`,
    )
    const arcMm = (five.stepDeg * Math.PI) / 180 * ring.outerRadiusMm
    check(
      `프롱(${pc}발) 다석: 이웃 발과 접선 방향으로 떨어져 있다`,
      arcMm >= 2 * p5.extentMm + 0.2,
      `스톤 중심 간 ${arcMm.toFixed(2)}mm ≥ 발 반경 합 ${(2 * p5.extentMm).toFixed(2)}mm + 0.2mm`,
    )
  }

  // v8 — 모든 발이 스톤 중심을 향하는지(회전 적용), 볼 끝이 거들 밖에서 물고 있는지,
  // 페어·마퀴즈 팁 V 프롱이 팁을 덮는지, 바스켓이 프롱보다 안쪽인지.
  for (const pc of [4, 6] as const) {
    const setting: SettingType = 'basket'
    const nProngTotal = pc
    let worstDot = 1
    let worstShape = ''
    let ballOk = true
    let rimOk = true
    for (const shape of ['round', 'oval', 'pear', 'marquise', 'emerald', 'cabochon'] as StoneShape[]) {
      const lay = buildStones({ ...DEFAULT_DESIGN.stone, shape, setting, prongCount: pc, count: 1, sizeMm: 6 }, geoRing)
      const info = lay.info.prongs!
      const nShoulder = nProngTotal - info.vProngs
      // V 프롱 다음에 오는 숄더 프롱들 — 스톤 로컬에서 +x 가 스톤 중심 반대(바깥)를 향해야 합니다.
      const gemInv = new THREE.Matrix4().copy(lay.gems[0].matrix).invert()
      const rot3 = new THREE.Matrix3().setFromMatrix4(gemInv)
      const ol = stoneOutlineMm(shape, 6)
      for (let i = info.vProngs; i < info.vProngs + nShoulder; i++) {
        const m = lay.metals[i].matrix
        const axis = new THREE.Vector3().setFromMatrixColumn(m, 0).applyMatrix3(rot3).normalize()
        const pos = new THREE.Vector3().setFromMatrixPosition(m).applyMatrix4(gemInv)
        // 발이 놓인 윤곽점의 법선과 회전축이 일치해야 합니다(모든 발이 스톤 중심 반대를 향함).
        const hit = outlineAtAngle(ol, Math.atan2(pos.z, pos.x))
        const dot = axis.x * hit.nx + axis.z * hit.nz
        if (dot < worstDot) {
          worstDot = dot
          worstShape = `${shape}/${pc}발`
        }
      }
      // 볼 발톱의 바깥 끝이 거들 윤곽보다 나가 있어야 스톤을 물고 있습니다.
      const girdleX = Math.max(...stoneOutlineMm(shape, 6).map((p) => Math.abs(p[0])))
      for (let i = info.vProngs; i < info.vProngs + nShoulder; i++) {
        const m = lay.metals[i].matrix
        const g = lay.metals[i].geometry
        g.computeBoundingBox()
        const bb = g.boundingBox!
        // 로컬 x 최대(가장 바깥) 정점의 반지름
        const v = new THREE.Vector3(bb.max.x, 0, 0).applyMatrix4(m)
        const r = Math.hypot(v.x, v.y)
        const stoneR = new THREE.Vector3().setFromMatrixPosition(lay.gems[0].matrix).length()
        if (r < stoneR - 0.02) ballOk = false
      }
      // V 프롱이 있으면 팁 꼭짓점을 덮어야 합니다.
      if (info.vProngs > 0) {
        const g = lay.metals[0].geometry
        g.computeBoundingBox()
        const bb = g.boundingBox!
        const need = girdleX - 0.15
        const covered = (bb.max.x >= need || bb.min.x <= -need) && bb.max.y > 0.1
        if (!covered) ballOk = false
      }
      // 바스켓 테두리가 프롱 바깥면보다 안쪽이어야 프롱이 실루엣의 가장 바깥입니다.
      const prongCount = info.vProngs + info.anglesDeg.length + info.shoulderProngs
      const basket = lay.metals[prongCount].geometry
      basket.computeBoundingBox()
      const bb = basket.boundingBox!
      if (bb.max.y > 0.02) rimOk = false
    }
    check(
      `프롱(${pc}발): 모든 발이 스톤 중심을 향한다(회전 적용)`,
      worstDot > 0.9,
      `가장 나쁜 정렬 cos ${worstDot.toFixed(2)} (${worstShape})`,
    )
    check(`프롱(${pc}발): 볼 발톱이 거들 밖에서 스톤을 문다`, ballOk)
    check(`프롱(${pc}발): 바스켓이 프롱보다 안쪽·아래에 있다`, rimOk)
  }

  // 페어·마퀴즈 — V 프롱 수와 팁 방향
  {
    const pear = buildStones({ ...DEFAULT_DESIGN.stone, shape: 'pear', setting: 'basket', count: 1, sizeMm: 6 }, geoRing)
    check('페어: 뾰족한 팁에 V 프롱 1개', pear.info.prongs!.vProngs === 1)
    const mq = buildStones({ ...DEFAULT_DESIGN.stone, shape: 'marquise', setting: 'basket', prongCount: 6, count: 1, sizeMm: 6 }, geoRing)
    check(
      '마퀴즈: 양쪽 팁에 V 프롱 2개 + 숄더 4발',
      mq.info.prongs!.vProngs === 2 && mq.info.prongs!.shoulderProngs === 4,
      `V ${mq.info.prongs!.vProngs}개 · 숄더 ${mq.info.prongs!.shoulderProngs}발 · 금속부 ${mq.metals.length}개(바스켓 포함)`,
    )
    check('V 프롱 금속부 수밀', mq.metals.slice(0, 2).every((m) => analyzeGeometry(m.geometry).watertight))
  }
}

console.log('\n── v9: 플러쉬 세팅 · 난발 높이 · V 프롱 모양 ──')
{
  const bandRing = buildRing(band())
  const geoRing = {
    outerRadiusMm: bandRing.outerRadiusMm,
    profileRadial: bandRing.profileMaxRadial,
    widthMm: band().widthMm,
    thicknessMm: band().thicknessMm,
  }
  const baseVol = analyzeGeometry(bandRing.geometry).volumeMm3

  // 플러쉬 — 프롱·바스켓 없이 밴드에 자리를 파고, 테이블이 표면 바로 위에 앉습니다.
  for (const sizeMm of [2, 2.4]) {
    const lay = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'flush', sizeMm, count: 1 }, geoRing)
    check(
      `플러쉬 ${sizeMm}mm: 프롱·바스켓 없이 밴드 자리(pocket) 1개`,
      lay.metals.length === 0 && lay.pockets.length === 1,
      `금속부 ${lay.metals.length}개 · 자리 ${lay.pockets.length}개`,
    )
    const gem = lay.gems[0]
    const gpos = gem.geometry.getAttribute('position') as THREE.BufferAttribute
    // 스톤 로컬 +y(=바깥) 방향 높이로 테이블 높이를 잽니다(반경이 아니라).
    const up = new THREE.Vector3().setFromMatrixColumn(gem.matrix, 1).normalize()
    let tableH = -Infinity
    for (let i = 0; i < gpos.count; i++) {
      const v = new THREE.Vector3(gpos.getX(i), gpos.getY(i), gpos.getZ(i)).applyMatrix4(gem.matrix)
      tableH = Math.max(tableH, v.dot(up) - bandRing.outerRadiusMm)
    }
    check(
      `플러쉬 ${sizeMm}mm: 테이블이 밴드 바깥면 +0.05mm`,
      Math.abs(tableH - 0.05) < 0.02,
      `테이블 높이 ${tableH.toFixed(3)}mm (밴드 표면 기준)`,
    )
    const cutRing = buildRing(band(), lay.pockets)
    const st = analyzeGeometry(cutRing.geometry)
    check(`플러쉬 ${sizeMm}mm: 자리를 판 밴드도 수밀(주물 가능)`, st.watertight, `열린 엣지 ${st.openEdges}`)
    check(
      `플러쉬 ${sizeMm}mm: 자리만큼 금속이 줄어든다`,
      st.volumeMm3 < baseVol - 0.4,
      `${baseVol.toFixed(1)} → ${st.volumeMm3.toFixed(1)}mm³`,
    )
    // 자리 바닥이 손가락 면(내경)을 뚫지 않습니다.
    const pos = cutRing.geometry.getAttribute('position') as THREE.BufferAttribute
    let minR = Infinity
    for (let i = 0; i < pos.count; i++) minR = Math.min(minR, Math.hypot(pos.getX(i), pos.getY(i)))
    check(
      `플러쉬 ${sizeMm}mm: 자리가 손가락 면을 뚫지 않는다`,
      minR >= cutRing.innerRadiusMm - 1e-6,
      `최소 반경 ${minR.toFixed(3)}mm ≥ 내경 ${cutRing.innerRadiusMm.toFixed(3)}mm`,
    )
    check(
      `플러쉬 ${sizeMm}mm: 두께 1.8mm 밴드에 들어간다`,
      lay.info.flush!.fitsBand === true,
      `자리 바닥 ${lay.info.flush!.boreDepthMm.toFixed(2)}mm · 권장 최대 ${lay.info.flush!.maxStoneMm.toFixed(1)}mm`,
    )
  }
  const tooBig = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'flush', sizeMm: 4, count: 1 }, geoRing)
  check(
    '플러쉬 4mm: 두께 1.8mm 밴드에는 안 들어간다고 경고',
    tooBig.info.flush!.fitsBand === false && tooBig.warnings.length > 0,
    tooBig.warnings[0]?.slice(0, 50),
  )
  const flush3 = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'flush', sizeMm: 2, count: 3 }, geoRing)
  check('플러쉬 3개: 자리 3개', flush3.pockets.length === 3, `${flush3.pockets.length}개`)

  // 난발(프롱) — 발톱이 거들 위로 올라와 크라운을 물되 테이블은 넘지 않습니다.
  for (const sizeMm of [4, 6]) {
    const crownH = sizeMm * 0.155
    const lay = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'basket', sizeMm, count: 1 }, geoRing)
    let topMin = Infinity
    let topMax = 0
    for (let i = 0; i < 4; i++) {
      const g = lay.metals[i].geometry
      g.computeBoundingBox()
      topMin = Math.min(topMin, g.boundingBox!.max.y)
      topMax = Math.max(topMax, g.boundingBox!.max.y)
    }
    check(
      `프롱 ${sizeMm}mm: 발톱이 거들 위로 올라와 크라운을 문다`,
      topMin > crownH * 0.5,
      `발톱 꼭대기 ${topMin.toFixed(3)}mm (크라운 ${crownH.toFixed(2)}mm)`,
    )
    check(
      `프롱 ${sizeMm}mm: 발톱이 테이블 높이를 넘지 않는다`,
      topMax <= crownH * 1.01,
      `최대 ${topMax.toFixed(3)}mm ≤ 테이블 ${crownH.toFixed(2)}mm`,
    )
    // 바스켓 윗면은 거들(0) 아래 — 스톤이 바스켓에 처박히지 않습니다.
    const prongCount = lay.info.prongs!.vProngs + lay.info.prongs!.anglesDeg.length + lay.info.prongs!.shoulderProngs
    const basket = lay.metals[prongCount].geometry
    basket.computeBoundingBox()
    const bb = basket.boundingBox!
    check(
      `프롱 ${sizeMm}mm: 바스켓 윗면이 거들 아래(스톤이 드러남)`,
      bb.max.y < -sizeMm * 0.02,
      `바스켓 윗면 ${bb.max.y.toFixed(3)}mm · 바스켓 높이 ${(bb.max.y - bb.min.y).toFixed(2)}mm`,
    )
  }

  // V 프롱 — 팁에서 가장 낮고(골) 양팔이 올라가는 V자.
  for (const shape of ['pear', 'marquise'] as StoneShape[]) {
    const lay = buildStones({ ...DEFAULT_DESIGN.stone, shape, setting: 'basket', sizeMm: 6, count: 1 }, geoRing)
    const crownH = 6 * 0.155
    for (let i = 0; i < lay.info.prongs!.vProngs; i++) {
      const g = lay.metals[i].geometry
      const pos = g.getAttribute('position') as THREE.BufferAttribute
      const hx = Math.max(...stoneOutlineMm(shape, 6).map((p) => Math.abs(p[0])))
      let valleyTop = 0
      let armTop = 0
      for (let k = 0; k < pos.count; k++) {
        const x = Math.abs(pos.getX(k))
        const y = pos.getY(k)
        if (x < hx * 0.25) valleyTop = Math.max(valleyTop, y)
        if (x > hx * 0.8) armTop = Math.max(armTop, y)
      }
      check(
        `${shape} V 프롱 ${i + 1}: 골이 낮고 양팔이 높은 V자`,
        valleyTop < armTop - crownH * 0.1 && valleyTop < crownH * 0.3,
        `골 ${valleyTop.toFixed(2)}mm < 팔 ${armTop.toFixed(2)}mm (크라운 ${crownH.toFixed(2)}mm)`,
      )
      check(
        `${shape} V 프롱 ${i + 1}: 팔이 거들 위로 올라와 크라운을 잡는다`,
        armTop > crownH * 0.22 && armTop < crownH * 0.75,
        `팔 꼭대기 ${armTop.toFixed(2)}mm`,
      )
      g.computeBoundingBox()
      check(
        `${shape} V 프롱 ${i + 1}: 팁 밖으로 크게 삐져나오지 않는다`,
        g.boundingBox!.max.x < hx + 0.35,
        `max x ${g.boundingBox!.max.x.toFixed(2)}mm ≤ 팁 ${hx.toFixed(2)}mm + 0.35mm`,
      )
    }
  }

  // 베이젤 — 벽 두께가 실무 범위(0.25~0.5mm), 윗면은 거들 바로 위(크라운은 드러남).
  for (const sizeMm of [4, 6]) {
    const lay = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'bezel', sizeMm, count: 1 }, geoRing)
    const wall = lay.metals[0].geometry
    wall.computeBoundingBox()
    const bb = wall.boundingBox!
    check(
      `베젤 ${sizeMm}mm: 벽 높이가 크라운의 일부만 덮는다`,
      bb.max.y > 0 && bb.max.y < sizeMm * 0.155 * 0.4,
      `벽 윗면 ${bb.max.y.toFixed(2)}mm (크라운 ${(sizeMm * 0.155).toFixed(2)}mm)`,
    )
  }
}

console.log('\n── v10: 밴드 질감 9종 (절차적 노멀·러프니스 맵) ──')
{
  const ids: SurfaceTextureId[] = ['polish', 'matte', 'hammered', 'satin', 'stone', 'diamondDust', 'diamondCut', 'florentine', 'ice']
  check('질감 9종 등록', SURFACE_TEXTURES.length === 9, SURFACE_TEXTURES.map((t) => `${t.label}(${t.en})`).join(' · '))
  check('질감 id 9종 일치', ids.every((id) => SURFACE_TEXTURES.some((t) => t.id === id)))
  const smooth = buildSurfaceMaps('polish', 128)
  check('유광: 평평한 노멀맵(요철 없음)', smooth.smooth && smooth.stats.normalVariance < 1e-9, `분산 ${smooth.stats.normalVariance.toExponential(1)}`)
  const stats: Record<string, { v: number; r: number; h: number }> = {}
  for (const id of ids) {
    const m = buildSurfaceMaps(id, 128)
    stats[id] = { v: m.stats.normalVariance, r: m.stats.roughnessMean, h: m.stats.heightRange }
    check(
      `${surfaceTexture(id).label}: 노멀·러프니스 맵 크기·범위 정상`,
      m.normal.length === 128 * 128 * 3 && m.roughness.length === 128 * 128 && m.stats.roughnessMean > 0.03 && m.stats.roughnessMean < 0.8,
      `분산 ${m.stats.normalVariance.toFixed(4)} · 거칠기 ${m.stats.roughnessMean.toFixed(2)} · 높이폭 ${m.stats.heightRange.toFixed(2)}`,
    )
  }
  check('유광 < 다이아몬드 더스팅 < 스톤 순으로 거칠다', stats.polish.r < stats.diamondDust.r && stats.diamondDust.r < stats.stone.r, `유광 ${stats.polish.r.toFixed(2)} < 더스팅 ${stats.diamondDust.r.toFixed(2)} < 스톤 ${stats.stone.r.toFixed(2)}`)
  check('해머드·스톤·아이스는 요철이 실재한다', stats.hammered.v > 0.01 && stats.stone.v > 0.01 && stats.ice.v > 0.01, `해머드 ${stats.hammered.v.toFixed(3)} · 스톤 ${stats.stone.v.toFixed(3)} · 아이스 ${stats.ice.v.toFixed(3)}`)
  // 이음매 — 텍스처가 u=0 과 u=1 에서 이어져야 반복이 티나지 않습니다.
  const seam = (id: SurfaceTextureId): boolean => {
    const m = buildSurfaceMaps(id, 64)
    let seamDiff = 0
    let innerDiff = 0
    for (let y = 0; y < 64; y++) {
      for (let c = 0; c < 3; c++) {
        seamDiff += Math.abs(m.normal[(y * 64 + 0) * 3 + c] - m.normal[(y * 64 + 63) * 3 + c])
        innerDiff += Math.abs(m.normal[(y * 64 + 1) * 3 + c] - m.normal[(y * 64 + 0) * 3 + c])
      }
    }
    // 이음매 차이가 이웃 텍셀 차이의 3배를 넘으면 단절로 봅니다.
    return seamDiff <= Math.max(6, innerDiff * 3)
  }
  check('노멀맵이 좌우로 이어져 반복된다(이음매 없음)', ids.every(seam))
  // 결정적 — 같은 입력이면 같은 배열
  const a1 = buildSurfaceMaps('diamondCut', 64)
  clearSurfaceCache()
  const a2 = buildSurfaceMaps('diamondCut', 64)
  check('같은 질감은 항상 같은 맵을 만든다(오프라인 재현성)', a1.normal.every((v, i) => v === a2.normal[i]))
  const n = sampleNormal(buildSurfaceMaps('hammered', 64), 0.3, 0.7)
  check('노멀맵 샘플이 단위 벡터', Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-6 && n[2] > 0.2, `${n.map((v) => v.toFixed(2)).join(', ')}`)
  const rep = textureRepeat(3.2, 52.4)
  check('질감 반복이 둘레에 정수 배로 맞는다', Math.abs(rep.x * 52.4 - Math.round(rep.x * 52.4)) < 1e-9, `둘레 방향 ${(rep.x * 52.4).toFixed(0)}회 · 폭 방향 ${(1 / rep.y).toFixed(1)}mm`)
}

console.log('\n── v10: 파베 · 공유 프롱 · 바 채널 · 베젤 · 프롱 헤드 ──')
{
  const bandParams = band({ widthMm: 4.6, thicknessMm: 2.0 })
  const ring = buildRing(bandParams)
  const surface = {
    outerRadiusMm: ring.outerRadiusMm,
    profileRadial: ring.profileMaxRadial,
    widthMm: bandParams.widthMm,
    thicknessMm: bandParams.thicknessMm,
    outerRadiusAt: (a: number) => ring.innerRadiusMm + outsideRadiusAt(bandParams.outside, a, bandParams.widthMm / 2, bandParams.thicknessMm),
  }
  // 파베 — 3줄 지그재그, 자리(pocket), 테두리 레일, 공유 비드
  const pave = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'pave', sizeMm: 1.2, count: 4 }, surface)
  const pi = pave.info.pave!
  check('파베: 2~3줄(폭 4.6mm → 3줄)', pi.rows === 3 && pi.perRow >= 6, `${pi.rows}줄 × ${pi.perRow}개 = ${pi.total}개`)
  check('파베: 스톤마다 밴드에 자리를 판다', pave.pockets.length === pave.gems.length && pave.metals.length >= 3, `자리 ${pave.pockets.length}개 · 금속부 ${pave.metals.length}개`)
  check('파베: 양옆 테두리 레일 2줄', pi.railCount === 2 && pi.railWidthMm > 0.15, `레일 두께 ${pi.railWidthMm.toFixed(2)}mm`)
  check('파베: 스톤 사이 공유 비드', pi.beads >= pi.total * 0.6, `비드 ${pi.beads}개 (스톤 ${pi.total}개)`)
  check('파베: 테이블이 밴드 표면 0.03mm 위', Math.abs(pi.tableProudMm - 0.03) < 1e-9)
  check('파베: 줄이 밴드 폭 안에 들어간다', Math.abs(pi.lastRowZ) + pi.meleeMm * 0.5 < bandParams.widthMm / 2 && Math.abs(pi.firstRowZ) + pi.meleeMm * 0.5 < bandParams.widthMm / 2, `줄 위치 ±${Math.abs(pi.lastRowZ).toFixed(2)}mm (밴드 반폭 ${(bandParams.widthMm / 2).toFixed(2)}mm)`)
  const carved = analyzeGeometry(buildRing(bandParams, pave.pockets).geometry)
  check('파베: 자리를 판 밴드도 수밀(주물 가능)', carved.watertight, `열린 엣지 ${carved.openEdges} · 삼각형 ${carved.triangles}`)
  check('파베: 금속부(레일·비드) 수밀', pave.metals.every((m) => analyzeGeometry(m.geometry).watertight))
  // 비드가 밴드 표면 위에 앉아 있는지(반경) — 비드는 하나로 합쳐져 있어 정점 평균 반경으로 봅니다.
  const beadGeoM = pave.metals[pave.metals.length - 1].geometry
  const beadPosAttr = beadGeoM.getAttribute('position') as THREE.BufferAttribute
  let beadRSum = 0
  for (let i = 0; i < beadPosAttr.count; i++) beadRSum += Math.hypot(beadPosAttr.getX(i), beadPosAttr.getY(i))
  const beadAvgR = beadRSum / Math.max(1, beadPosAttr.count)
  check('파베: 비드가 밴드 바깥면 위에 있다', beadAvgR >= ring.outerRadiusMm - 0.4, `비드 평균 반경 ${beadAvgR.toFixed(2)}mm (밴드 최대 ${ring.outerRadiusMm.toFixed(2)}mm)`)
  check('파베: 비드를 메쉬 하나로 합쳤다(드로우콜 절감)', pave.metals.length <= 4, `금속부 ${pave.metals.length}개 (레일 2 + 비드 1 + 여유)`);
  check('파베: 스톤이 손가락 면을 뚫지 않는다', (() => {
    const pos = buildRing(bandParams, pave.pockets).geometry.getAttribute('position') as THREE.BufferAttribute
    let minR = Infinity
    for (let i = 0; i < pos.count; i++) minR = Math.min(minR, Math.hypot(pos.getX(i), pos.getY(i)))
    return minR >= ring.innerRadiusMm - 1e-6
  })())

  // 공유 프롱 — 스톤 사이 한 쌍의 프롱 + 가로 막대
  const sp = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'sharedProng', sizeMm: 3.2, count: 5 }, surface)
  const si = sp.info.sharedProng!
  check('공유 프롱: 스톤 5개 한 줄', sp.gems.length === 5 && si.stoneCount === 5)
  check('공유 프롱: 이웃 사이 4쌍 + 끝 프롱', si.sharedPairs === 4 && si.endProngs === 4, `프롱 쌍 ${si.sharedPairs} · 끝 프롱 ${si.endProngs}개`)
  check('공유 프롱: 금속부 수밀(덤벨 모양)', sp.metals.length === 1 && analyzeGeometry(sp.metals[0].geometry).watertight)
  {
    const g = sp.metals[0].geometry
    g.computeBoundingBox()
    const bb = g.boundingBox!
    // 부품이 반지 좌표로 조립되므로 스톤 중심 반지름 기준으로 높이를 봅니다.
    const stoneR = new THREE.Vector3().setFromMatrixPosition(sp.gems[0].matrix).length()
    const crown = 3.2 * 0.155
    check('공유 프롱: 프롱이 거들 위로 올라와 스톤을 문다', bb.max.y - stoneR > 0.1 && bb.max.y - stoneR < crown, `꼭대기 +${(bb.max.y - stoneR).toFixed(2)}mm (크라운 ${crown.toFixed(2)}mm)`)
    check('공유 프롱: 가로 막대가 밴드 폭 안에 있다', bb.max.z - bb.min.z <= bandParams.widthMm, `막대 길이 ${(bb.max.z - bb.min.z).toFixed(2)}mm ≤ 폭 ${bandParams.widthMm.toFixed(1)}mm`)
  }

  // 바 채널 — 채널 레일 + 스톤 사이 가로 막대
  const ch = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'channel', sizeMm: 5 }, surface)
  const bc = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'barChannel', sizeMm: 5 }, surface)
  check('바 채널: 스톤 사이 가로 막대가 생긴다', bc.info.channel!.bars > 0 && ch.info.channel!.bars === 0, `바 ${bc.info.channel!.bars}개`)
  check('바 채널: 금속부 수밀', bc.metals.every((m) => analyzeGeometry(m.geometry).watertight), `금속부 ${bc.metals.length}개`)
  check('바 채널: 막대가 레일 윗면보다 높다', (() => {
    const c = bc.info.channel!
    const bar = bc.metals.find((m) => m.geometry.type === 'BoxGeometry')
    if (!bar) return false
    bar.geometry.computeBoundingBox()
    return bar.geometry.boundingBox!.max.y > c.railTopY + c.meleeMm * 0.1
  })(), `레일 윗면 ${bc.info.channel!.railTopY.toFixed(2)}mm`)
  check('바 채널: 레일이 스톤 거들을 문다', bc.info.channel!.railInnerZ < bc.info.channel!.meleeMm * 0.5)

  // 베젤 — 말린 테두리가 크라운을 물고, 벽은 밑동이 좁은 테이퍼
  for (const size of [4, 6]) {
    const bz = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'bezel', sizeMm: size }, surface)
    const wallGeo = bz.metals[0].geometry
    wallGeo.computeBoundingBox()
    const bb = wallGeo.boundingBox!
    const pos = wallGeo.getAttribute('position') as THREE.BufferAttribute
    let maxR = 0
    let baseMaxR = 0
    let rimMaxR = 0
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(pos.getX(i), pos.getZ(i))
      maxR = Math.max(maxR, r)
      if (pos.getY(i) < bb.min.y + 0.02) baseMaxR = Math.max(baseMaxR, r)
      if (pos.getY(i) > bb.max.y - 0.03) rimMaxR = Math.max(rimMaxR, r)
    }
    check(`베젤 ${size}mm: 테이퍼 콜렛(밑동이 좁다)`, baseMaxR < maxR - 0.05, `밑동 ${baseMaxR.toFixed(2)}mm < 거들부 최대 ${maxR.toFixed(2)}mm`)
    check(`베젤 ${size}mm: 말린 테두리가 크라운을 물고 들어간다`, rimMaxR < maxR - 0.05, `테두리 ${rimMaxR.toFixed(2)}mm < 거들부 ${maxR.toFixed(2)}mm`)
    check(`베젤 ${size}mm: 말린 테두리가 거들 위로 살짝만 올라온다`, bb.max.y > 0 && bb.max.y < size * 0.155 * 0.4, `테두리 ${bb.max.y.toFixed(2)}mm (크라운 ${(size * 0.155).toFixed(2)}mm)`)
    check(`베젤 ${size}mm: 금속부 수밀`, bz.metals.every((m) => analyzeGeometry(m.geometry).watertight))
  }

  // 프롱 헤드 — 갤러리 레일 · 캐서드럴 브리지 · 가느다란 발톱
  const head = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'basket', prongCount: 6, sizeMm: 7, prongMm: 1.1, count: 1 }, surface)
  const hp = head.info.prongs!
  const prongs = head.metals.slice(0, hp.vProngs + hp.anglesDeg.length + hp.shoulderProngs)
  const basket = head.metals[prongs.length].geometry
  const legs = head.metals[prongs.length + 1].geometry
  check('프롱 헤드: 콜렛 + 갤러리 다리 부품', !!basket && !!legs, `금속부 ${head.metals.length}개`)
  basket.computeBoundingBox()
  legs.computeBoundingBox()
  const lift = new THREE.Vector3().setFromMatrixPosition(head.gems[0].matrix).length() - ring.outerRadiusMm
  check('프롱 헤드: 콜렛 윗면이 거들 바로 아래에 있다', basket.boundingBox!.max.y < 0 && basket.boundingBox!.max.y > -0.6, `콜렛 윗면 y ${basket.boundingBox!.max.y.toFixed(2)}mm`)
  check('프롱 헤드: 갤러리 다리가 콜렛에서 밴드 속까지 이어진다', legs.boundingBox!.min.y < -lift && legs.boundingBox!.max.y > -lift + 0.4, `y ${legs.boundingBox!.min.y.toFixed(2)}~${legs.boundingBox!.max.y.toFixed(2)}mm (밴드 표면 ${(-lift).toFixed(2)}mm)`)
  check('프롱 헤드: 다리가 밴드 폭 안에 있다', legs.boundingBox!.max.z - legs.boundingBox!.min.z < bandParams.widthMm, `${(legs.boundingBox!.max.z - legs.boundingBox!.min.z).toFixed(2)}mm ≤ ${bandParams.widthMm.toFixed(1)}mm`)
  {
    // 발톱 테이퍼 — 끝으로 갈수록 가늘어야 합니다(원통이 아니라 클로).
    const g = prongs[0].geometry
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    g.computeBoundingBox()
    const top = g.boundingBox!.max.y
    let wTop = 0
    let wMid = 0
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i)
      if (y > top - 0.18) wTop = Math.max(wTop, Math.abs(pos.getZ(i)))
      if (y > 0.25 && y < 0.45) wMid = Math.max(wMid, Math.abs(pos.getZ(i)))
    }
    check('프롱 헤드: 발톱이 끝으로 가늘어진다(클로 모양)', wTop > 0 && wTop < wMid * 0.95, `끝 폭 ${(wTop * 2).toFixed(2)}mm < 중간 ${(wMid * 2).toFixed(2)}mm`)
  }
  check('프롱 헤드: 모든 금속부 수밀', head.metals.every((m) => analyzeGeometry(m.geometry).watertight))

  // 새 세팅의 STL 수밀성(보석 제외 금속만)
  for (const setting of ['pave', 'sharedProng', 'barChannel', 'bezel'] as SettingType[]) {
    const lay = buildStones({ ...DEFAULT_DESIGN.stone, setting, sizeMm: setting === 'pave' ? 1.2 : 5 }, surface)
    const bandGeo = lay.pockets.length ? buildRing(bandParams, lay.pockets).geometry : ring.geometry
    const m = measure({ bandGeometry: bandGeo, metalParts: lay.metals, gemCount: lay.gems.length })
    check(`${setting}: STL 메쉬 전체 수밀`, m.allWatertight, `삼각형 ${m.totalTriangles} · 금속 ${m.metalVolumeCm3.toFixed(3)}cm³`)
  }
}

console.log('\n── v13: 세팅 16종 · 프롱 타입/개수 · 난집-밴드 접합 ──')
{
  const bandParams = band({ widthMm: 4, thicknessMm: 1.8 })
  const ring = buildRing(bandParams)
  const hw = bandParams.widthMm / 2
  const surf = (z: number): number =>
    ring.innerRadiusMm + outsideRadiusAt(bandParams.outside, z, hw, bandParams.thicknessMm)
  const geoRing = {
    outerRadiusMm: ring.outerRadiusMm,
    profileRadial: ring.profileMaxRadial,
    widthMm: bandParams.widthMm,
    thicknessMm: bandParams.thicknessMm,
    outerRadiusAt: surf,
    bandSurfaceY: (z: number) => surf(z) - ring.outerRadiusMm,
  }
  const innerR = ring.innerRadiusMm

  // 1) 세팅 전부 × 모양 전부 — 수밀·내경 미돌파·밴드 접합
  const allSettings: SettingType[] = [
    'basket', 'pegHead', 'decorative', 'vProng', 'bezel', 'halfBezel', 'channel', 'barChannel',
    'brightCut', 'bridgeAccent', 'illusion', 'trellis', 'halo', 'pave', 'flush', 'sharedProng',
  ]
  const shapeList: StoneShape[] = ['round', 'oval', 'pear', 'marquise', 'emerald', 'cabochon']
  for (const setting of allSettings) {
    let watertight = true
    let aboveInner = true
    let touchesBand = true
    let worstGap = 0
    const bad: string[] = []
    for (const shape of shapeList) {
      const sizeMm = setting === 'flush' || setting === 'brightCut' ? 2.2 : 5
      const lay = buildStones({ ...DEFAULT_DESIGN.stone, shape, setting, sizeMm, count: setting === 'trellis' ? 3 : 1 }, geoRing)
      const metalOk = lay.metals.every((m) => analyzeGeometry(m.geometry).watertight)
      const gemOk = lay.gems.every((g) => analyzeGeometry(g.geometry).watertight)
      if (!metalOk || !gemOk) {
        watertight = false
        bad.push(shape)
      }
      // 어떤 금속·보석도 손가락 구멍(내경)을 뚫지 않는다
      const all = [...lay.metals, ...lay.gems]
      for (const part of all) {
        const pos = part.geometry.getAttribute('position') as THREE.BufferAttribute
        const v = new THREE.Vector3()
        for (let i = 0; i < pos.count; i++) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(part.matrix)
          if (Math.hypot(v.x, v.y) < innerR - 0.02) aboveInner = false
        }
      }
      // 난집·다리·보석이 밴드 바깥면에 실제로 닿는지(붕 뜨지 않는지)
      if (['basket', 'pegHead', 'decorative', 'vProng', 'bezel', 'halfBezel', 'bridgeAccent', 'illusion'].includes(setting)) {
        let deepest = 0
        for (const part of lay.metals) {
          const pos = part.geometry.getAttribute('position') as THREE.BufferAttribute
          const v = new THREE.Vector3()
          for (let i = 0; i < pos.count; i++) {
            v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(part.matrix)
            if (Math.abs(v.z) > hw) continue
            deepest = Math.max(deepest, surf(v.z) - Math.hypot(v.x, v.y))
          }
        }
        worstGap = Math.max(worstGap, deepest)
        if (deepest < 0.05) touchesBand = false
      }
    }
    check(`v13 ${SETTINGS.find((x) => x.id === setting)?.label}: 모양 6종 금속·보석 수밀`, watertight, bad.join(','))
    check(`v13 ${setting}: 손가락 구멍(내경)을 뚫지 않는다`, aboveInner)
    if (['basket', 'pegHead', 'decorative', 'vProng', 'bezel', 'halfBezel', 'bridgeAccent', 'illusion'].includes(setting)) {
      check(`v13 ${setting}: 난집이 밴드 바깥면에 안착한다(빈틈 없음)`, touchesBand, `밴드에 최대 ${worstGap.toFixed(2)}mm 파묻힘`)
    }
  }

  // 2) 프롱 타입 5종 × 개수·방향 6종 — 수밀 · 발 수 · 각도
  const typeExpect: Record<string, number> = { single: 1, double: 2, triple: 3, claw: 1, decorative: 2 }
  for (const type of ['single', 'double', 'triple', 'claw', 'decorative'] as const) {
    let ok = true
    const detail: string[] = []
    for (const pc of PRONG_COUNTS) {
      const lay = buildStones(
        { ...DEFAULT_DESIGN.stone, setting: 'basket', prongType: type, prongCount: pc.count, prongOrient: pc.orient, sizeMm: 6, count: 1 },
        geoRing,
      )
      const info = lay.info.prongs!
      const expect = pc.count * typeExpect[type]
      const watertight = lay.metals.every((m) => analyzeGeometry(m.geometry).watertight)
      if (!watertight || info.prongs !== expect) {
        ok = false
        detail.push(`${pc.label}:${info.prongs}발${watertight ? '' : '❌'}`)
      }
    }
    check(`v13 프롱 ${type}: 6가지 개수·방향 모두 수밀 · 발 수 정확`, ok, detail.join(' · ') || Object.keys(typeExpect).length > 0 ? '' : '')
  }

  // 3) 프롱 방향 — 2세로 / 2가로 / 4기본 / 4십자
  const anglesOf = (count: number, orient: 'vertical' | 'horizontal' | 'standard' | 'compass'): number[] => {
    const lay = buildStones(
      { ...DEFAULT_DESIGN.stone, setting: 'basket', prongCount: count as 2 | 4, prongOrient: orient, sizeMm: 6, count: 1 },
      geoRing,
    )
    return [...lay.info.prongs!.anglesDeg].sort((a, b) => a - b)
  }
  check('v13 2발 세로: 90°·270°', JSON.stringify(anglesOf(2, 'vertical')) === JSON.stringify([90, 270]), anglesOf(2, 'vertical').join('/'))
  check('v13 2발 가로: 0°·180°', JSON.stringify(anglesOf(2, 'horizontal')) === JSON.stringify([0, 180]), anglesOf(2, 'horizontal').join('/'))
  check('v13 4발 기본: 45° 대각', JSON.stringify(anglesOf(4, 'standard')) === JSON.stringify([45, 135, 225, 315]), anglesOf(4, 'standard').join('/'))
  check('v13 4발 십자: 0/90/180/270', JSON.stringify(anglesOf(4, 'compass')) === JSON.stringify([0, 90, 180, 270]), anglesOf(4, 'compass').join('/'))

  // 4) 프롱-스톤 밀착 — 발톱이 크라운을 살짝 물고, 뜨지 않는다
  {
    let worstFar = 0
    let worstDeep = 0
    let ok = true
    for (const shape of ['round', 'oval', 'emerald'] as StoneShape[]) {
      for (const size of [4, 6, 8]) {
        const lay = buildStones({ ...DEFAULT_DESIGN.stone, shape, setting: 'basket', sizeMm: size, count: 1 }, geoRing)
        const info = lay.info.prongs!
        const outline = stoneOutlineMm(shape, size)
        const cut = STONE_SHAPES.find((x) => x.id === shape)!.cut
        const crownH = size * (cut === 'step' ? 0.17 : cut === 'cabochon' ? 0.42 : 0.155)
        const prongParts = lay.metals.slice(0, info.prongs)
        for (let i = 0; i < prongParts.length; i++) {
          const ang = (i >= info.vProngs ? info.anglesDeg[i - info.vProngs] : 0) * Math.PI / 180
          if (i < info.vProngs) continue
          const s = outlineAtAngle(outline, ang)
          const proj = Math.max(0.05, s.x * s.nx + s.z * s.nz)
          const geo = prongParts[i].geometry
          const pos = geo.getAttribute('position') as THREE.BufferAttribute
          let best = Infinity
          for (let k = 0; k < pos.count; k++) {
            const y = pos.getY(k)
            if (y < crownH * 0.45) continue
            // 그 높이의 크라운 표면은 거들 윤곽에서 (1−f)·proj 만큼 안쪽입니다.
            const retreatFrac = shape === 'emerald' ? 1 - 0.24 * Math.min(1, y / crownH) : y >= crownH ? 0.56 : y <= crownH * 0.52 ? 1 - 0.21 * (y / (crownH * 0.52)) : 0.79 - 0.23 * ((y - crownH * 0.52) / (crownH * 0.48))
            const surface = proj * retreatFrac
            const radial = proj + pos.getX(k)
            best = Math.min(best, radial - surface)
          }
          if (!Number.isFinite(best)) continue
          worstFar = Math.max(worstFar, best)
          worstDeep = Math.min(worstDeep, best)
          if (best > 0.06 || best < -0.6) ok = false
        }
      }
    }
    check(
      'v13 프롱: 발톱이 크라운에 닿는다(뜨지도, 깊이 박히지도 않음)',
      ok,
      `가장 뜬 끝 +${worstFar.toFixed(3)}mm · 가장 깊이 문 끝 ${worstDeep.toFixed(3)}mm`,
    )
  }

  // 5) 콜렛(난집) 윗면이 거들 바로 아래 — 스톤이 난집에 처박히거나 뜨지 않는다
  for (const size of [4, 5, 6]) {
    const lay = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'basket', sizeMm: size, count: 1 }, geoRing)
    const collet = lay.metals[lay.info.prongs!.prongs].geometry
    collet.computeBoundingBox()
    const top = collet.boundingBox!.max.y
    check(
      `v13 콜렛 ${size}mm: 윗면이 거들 아래 0.02~0.12d`,
      top < -size * 0.02 && top > -size * 0.12,
      `콜렛 윗면 ${top.toFixed(2)}mm (d=${size})`,
    )
  }

  // 6) 페그 헤드는 바스켓보다 높이 뜬다
  {
    const b = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'basket', sizeMm: 5, count: 1 }, geoRing)
    const p = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'pegHead', sizeMm: 5, count: 1 }, geoRing)
    const hB = new THREE.Vector3().setFromMatrixPosition(b.gems[0].matrix).length() - ring.outerRadiusMm
    const hP = new THREE.Vector3().setFromMatrixPosition(p.gems[0].matrix).length() - ring.outerRadiusMm
    check('v13 페그 헤드: 바스켓보다 스톤을 높이 띄운다', hP > hB + 0.4, `바스켓 ${hB.toFixed(2)}mm → 페그 ${hP.toFixed(2)}mm`)
  }

  // 7) 브라이트 컷 — 모따기 홈 + 네 모서리 비드
  {
    const bc = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'brightCut', sizeMm: 2.2, count: 1 }, geoRing)
    check('v13 브라이트 컷: 네 모서리 비드 프롱', bc.metals.length === 4 && bc.info.brightCut!.beads === 4, `금속부 ${bc.metals.length}개`)
    check('v13 브라이트 컷: 밴드에 자리를 판다', bc.pockets.length === 1 && bc.metals.every((m) => analyzeGeometry(m.geometry).watertight))
    const carved = analyzeGeometry(buildRing(bandParams, bc.pockets).geometry)
    check('v13 브라이트 컷: 자리를 판 밴드도 수밀', carved.watertight, `열린 엣지 ${carved.openEdges}`)
  }

  // 8) 트렐리스 — 3석 X 지지대
  {
    const tr = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'trellis', sizeMm: 4, count: 3 }, geoRing)
    const ti = tr.info.trellis!
    check('v13 트렐리스: 3석 + X 지지대', tr.gems.length === 3 && ti.stoneCount === 3 && ti.bars === 8, `${ti.stoneCount}석 · 바 ${ti.bars}개`)
    check('v13 트렐리스: 금속부 수밀', tr.metals.every((m) => analyzeGeometry(m.geometry).watertight), `금속부 ${tr.metals.length}개`)
  }

  // 9) 레거시 저장값(prong4·prong6) 호환
  {
    const l4 = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'prong4' as SettingType, sizeMm: 5, count: 1 }, geoRing)
    const l6 = buildStones({ ...DEFAULT_DESIGN.stone, setting: 'prong6' as SettingType, sizeMm: 5, count: 1 }, geoRing)
    check('v13 예전 저장값 prong4/prong6 이 바스켓 4·6발로 그려진다', l4.info.prongs!.prongs === 4 && l6.info.prongs!.prongs === 6, `${l4.info.prongs!.prongs}발 / ${l6.info.prongs!.prongs}발`)
  }
}

console.log('\n── 금속 6종 중량 (KS12 · 폭4.0 · 두께1.8 돔) ──')
{
  const design: Design = DEFAULT_DESIGN
  const ring = buildRing(design.band)
  const v = analyzeGeometry(ring.geometry).volumeMm3 / 1000
  for (const metal of Object.values(METALS)) {
    console.log(`   · ${metal.name.padEnd(14)} ${weightGrams(v, metal).toFixed(2)}g`)
  }
}

console.log(failed === 0 ? '\n모든 검증 통과 ✅' : `\n검증 실패 ${failed}건 ❌`)
process.exit(failed === 0 ? 0 : 1)
