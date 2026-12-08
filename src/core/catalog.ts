/**
 * 카탈로그 — 금속·보석·프로파일·스톤 모양·세팅·호수 환산.
 * 실제 현장 값(비중·수축률·프롱 두께)을 코드 수정 없이 바꿀 수 있도록 데이터로 분리했습니다.
 */
import type {
  ComfortFit,
  EnvironmentId,
  Gem,
  GemId,
  InsideProfile,
  Metal,
  MetalId,
  OutsideProfile,
  ProngCount,
  ProngOrient,
  ProngType,
  ProfileId,
  SettingType,
  StoneCut,
  StoneShape,
  SurfaceTextureId,
} from './types'

export const METALS: Record<MetalId, Metal> = {
  gold18k: { id: 'gold18k', name: '18K 옐로우 골드', short: '18K', color: 0xe8c56b, roughness: 0.09, density: 15.5, shrink: 0.015 },
  gold14k: { id: 'gold14k', name: '14K 옐로우 골드', short: '14K', color: 0xdfc07a, roughness: 0.11, density: 13.4, shrink: 0.013 },
  rose18k: { id: 'rose18k', name: '18K 로즈 골드', short: '18K R', color: 0xe0a98c, roughness: 0.1, density: 15.2, shrink: 0.015 },
  white18k: { id: 'white18k', name: '18K 화이트 골드', short: '18K W', color: 0xe6e8ea, roughness: 0.06, density: 15.3, shrink: 0.015 },
  silver925: { id: 'silver925', name: '925 실버', short: '925', color: 0xdde0e2, roughness: 0.13, density: 10.36, shrink: 0.02 },
  pt950: { id: 'pt950', name: '플래티넘 950', short: 'Pt950', color: 0xd9dcdf, roughness: 0.08, density: 20.1, shrink: 0.016 },
}

export const METAL_ORDER: MetalId[] = ['gold18k', 'gold14k', 'rose18k', 'white18k', 'silver925', 'pt950']

/** 보석 재질 — 색·굴절률·투과 세기를 실제 보석 값에 맞춰 둡니다. */
export const GEMS: Record<GemId, Gem> = {
  diamond: { id: 'diamond', name: '다이아몬드', short: 'DIA', color: 0xf4f9ff, ior: 2.417, roughness: 0.03, envIntensity: 2.6, transmission: 0.9 },
  ruby: { id: 'ruby', name: '루비', short: 'RUBY', color: 0xb00d24, ior: 1.77, roughness: 0.05, envIntensity: 2.2, transmission: 0.72 },
  sapphire: { id: 'sapphire', name: '사파이어', short: 'SAP', color: 0x123a96, ior: 1.77, roughness: 0.05, envIntensity: 2.2, transmission: 0.72 },
  citrine: { id: 'citrine', name: '시트린', short: 'CIT', color: 0xe0900f, ior: 1.55, roughness: 0.06, envIntensity: 2.1, transmission: 0.7 },
  topaz: { id: 'topaz', name: '토파즈 (스위스 블루)', short: 'TPZ', color: 0x3fa9dd, ior: 1.62, roughness: 0.04, envIntensity: 2.3, transmission: 0.78 },
  // 블랙 다이아몬드는 다이아몬드와 같은 굴절률(2.417)이지만 빛을 통과시키지 않습니다.
  // 몸체는 깊은 검정으로 두고, 매끈한 표면(거칠기 0.02)과 코트층이 방향광을 또렷한
  // 하이라이트로 받아 브릴리언트 컷 패싯 경계가 빛으로 살아나게 합니다.
  // envIntensity 는 다이아몬드(2.6) 대비 비율 — 환경 반사를 낮춰 검정이 회색으로 뜨지 않게 합니다.
  blackDiamond: {
    id: 'blackDiamond',
    name: '블랙 다이아몬드',
    short: 'BLK',
    color: 0x0a0b0d,
    ior: 2.417,
    roughness: 0.02,
    envIntensity: 0.2,
    transmission: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.004,
    specularIntensity: 0.15,
    opaque: true,
  },
}

export const GEM_ORDER: GemId[] = ['diamond', 'ruby', 'sapphire', 'citrine', 'topaz', 'blackDiamond']

export const OUTSIDE_PROFILES: { id: OutsideProfile; label: string; en: string; hint: string }[] = [
  { id: 'flat', label: '평면', en: 'Flat', hint: '바깥면이 평평하고 모서리만 살짝 깎은 클래식 단면 — 가장 단단하고 물량이 많은 형태' },
  { id: 'halfRound', label: '반원', en: 'Half-Round', hint: '바깥면이 둥글게 부푼 기본형 — 빛이 고르게 흐르고 착용감이 좋아 결혼반지에 가장 많이 씁니다' },
  { id: 'knifeEdge', label: '나이프 에지', en: 'Knife-Edge', hint: '바깥면 중앙에 능선이 선 삼각 단면 — 빛을 날카롭게 반사합니다' },
  { id: 'halfRoundEdge', label: '반원 모서리', en: 'Half-Round Edge', hint: '평평한 바깥면의 모서리를 크게 둥글린 단면 — 부드러우면서도 면이 넓습니다' },
]

/** 이전 저장값(profile) → 새 단면 (불러오기 호환) */
export function migrateProfile(profile: ProfileId | undefined): { outside: OutsideProfile; twist: boolean } {
  switch (profile) {
    case 'flat':
      return { outside: 'flat', twist: false }
    case 'bevel':
      return { outside: 'knifeEdge', twist: false }
    case 'twist':
      return { outside: 'halfRound', twist: true }
    default:
      return { outside: 'halfRound', twist: false }
  }
}

export const INSIDE_PROFILES: { id: InsideProfile; label: string; en: string; hint: string }[] = [
  { id: 'lightComfort', label: '라이트 컴포트', en: 'Light Comfort-Fit', hint: '안쪽 모서리를 살짝만 둥글린 기본 안쪽면 — 손가락에 닿는 면적이 넓습니다' },
  { id: 'comfort', label: '컴포트', en: 'Comfort-Fit', hint: '안쪽 모서리를 둥글려 끼고 벗기 쉽게 한 표준 컴포트 핏' },
  { id: 'heavyComfort', label: '헤비 컴포트', en: 'Heavy Comfort-Fit', hint: '안쪽을 크게 둥글린 두꺼운 밴드용 — 무게가 손가락에 고르게 퍼집니다' },
  { id: 'scooped', label: '스쿱', en: 'Scooped', hint: '안쪽면을 오목하게 파낸 형태 — 금속은 줄고 손가락이 닿는 가장자리만 남아 가볍습니다' },
]

/** 안쪽면 모서리 라운드 계수 — light < comfort < heavy */
export const INSIDE_ROUND: Record<InsideProfile, number> = {
  lightComfort: 0.35,
  comfort: 0.62,
  heavyComfort: 1,
  scooped: 0.28,
}

/** 스쿱 파낸 깊이 계수(밴드 두께 대비) */
export const SCOOP_DEPTH_K = 0.16

/** 이전 저장값(comfort) → 새 안쪽면 */
export function migrateComfort(comfort: ComfortFit | undefined): InsideProfile {
  if (comfort === 'off') return 'lightComfort'
  if (comfort === 'strong') return 'heavyComfort'
  return 'comfort'
}

/* ── 밴드 바깥면 질감 9종 (IMG_2456) ──
 * roughness·clearcoat·normalScale 은 PBR 재질 값입니다. 실제 요철은 surface.ts 가
 * 외부 파일 없이 절차적으로 만드는 노멀·러프니스 맵이 담당합니다.
 */
export const SURFACE_TEXTURES: {
  id: SurfaceTextureId
  label: string
  en: string
  hint: string
  roughness: number
  clearcoat: number
  clearcoatRoughness: number
  /** 노멀맵 세기 */
  normalScale: number
  /** 무늬 1겹이 차지하는 크기(mm) — uv 가 mm 단위라 반복 횟수를 여기서 정합니다 */
  patternMm: number
  /** 요철의 실제 높이(mm) — 노멀맵 기울기를 물리 크기로 환산합니다 */
  heightMm: number
  /** 맵을 쓰지 않는 매끈한 마감 */
  smooth?: boolean
}[] = [
  {
    id: 'polish',
    label: '유광',
    en: 'High Polish',
    hint: '거울처럼 반사되는 광택 — 요철 없이 매끈합니다(도감의 High Polish)',
    roughness: 0.06,
    clearcoat: 0.45,
    clearcoatRoughness: 0.12,
    normalScale: 0,
    patternMm: 1,
    heightMm: 0,
    smooth: true,
  },
  {
    id: 'matte',
    label: '무광',
    en: 'Matte',
    hint: '반사를 낮춘 부드러운 무광 — 미세한 모래알 요철이 빛을 흩습니다(Matte)',
    roughness: 0.42,
    clearcoat: 0.05,
    clearcoatRoughness: 0.5,
    normalScale: 0.45,
    patternMm: 0.9,
    heightMm: 0.012,
  },
  {
    id: 'hammered',
    label: '해머드',
    en: 'Hammered',
    hint: '망치로 두드린 오목한 면들이 겹친 수공예 질감 — 면 경계마다 빛이 갈립니다(Hammered)',
    roughness: 0.2,
    clearcoat: 0.3,
    clearcoatRoughness: 0.18,
    normalScale: 1.15,
    patternMm: 1.9,
    heightMm: 0.12,
  },
  {
    id: 'satin',
    label: '새틴',
    en: 'Satin',
    hint: '한 방향으로 결이 흐르는 브러시 마감 — 둘레 방향 결이 매끈하게 흐릅니다(Satin)',
    roughness: 0.3,
    clearcoat: 0.12,
    clearcoatRoughness: 0.3,
    normalScale: 0.5,
    patternMm: 1.6,
    heightMm: 0.01,
  },
  {
    id: 'stone',
    label: '스톤',
    en: 'Stone',
    hint: '표면석처럼 알갱이가 살아 있는 거친 무광 질감 — 빛이 넓게 퍼집니다(Stone)',
    roughness: 0.46,
    clearcoat: 0.04,
    clearcoatRoughness: 0.6,
    normalScale: 1.0,
    patternMm: 1.8,
    heightMm: 0.05,
  },
  {
    id: 'diamondDust',
    label: '다이아몬드 더스팅',
    en: 'Diamond Dusting',
    hint: '미세한 다이아몬드 가루를 뿌린 듯 작은 반짝임이 깔린 마감(Diamond Dusting)',
    roughness: 0.14,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    normalScale: 0.9,
    patternMm: 0.7,
    heightMm: 0.05,
  },
  {
    id: 'diamondCut',
    label: '다이아몬드 컷',
    en: 'Diamond Cut',
    hint: '일정한 각도로 깎아낸 큰 패싯이 빛을 조각내는 마감(Diamond Cut)',
    roughness: 0.1,
    clearcoat: 0.55,
    clearcoatRoughness: 0.1,
    normalScale: 1.35,
    patternMm: 2.6,
    heightMm: 0.22,
  },
  {
    id: 'florentine',
    label: '플로렌틴',
    en: 'Florentine',
    hint: '가는 사선이 교차하는 플로렌스식 조각 마감 — 고급스러운 선 결이 돕니다(Florentine)',
    roughness: 0.26,
    clearcoat: 0.2,
    clearcoatRoughness: 0.22,
    normalScale: 0.85,
    patternMm: 2.2,
    heightMm: 0.035,
  },
  {
    id: 'ice',
    label: '아이스 텍스처',
    en: 'Ice Texture',
    hint: '얼음 결정처럼 각진 단면이 무작위로 어긋난 질감 — 반짝임이 방향마다 다릅니다(Ice Texture)',
    roughness: 0.18,
    clearcoat: 0.6,
    clearcoatRoughness: 0.08,
    normalScale: 1.0,
    patternMm: 2.2,
    heightMm: 0.12,
  },
]

export function surfaceTexture(id: SurfaceTextureId): (typeof SURFACE_TEXTURES)[number] {
  return SURFACE_TEXTURES.find((s) => s.id === id) ?? SURFACE_TEXTURES[0]
}

export const COMFORT: { id: ComfortFit; label: string; k: number }[] = [
  { id: 'off', label: '끔', k: 0 },
  { id: 'soft', label: '약', k: 0.5 },
  { id: 'strong', label: '강', k: 1 },
]

export const STONE_SHAPES: { id: StoneShape; label: string; cut: StoneCut; aspect: number; hint: string }[] = [
  { id: 'round', label: '라운드', cut: 'brilliant', aspect: 1, hint: '브릴리언트 컷 — 원형. 8개의 카이트(비젤)·8개의 스타·16개의 어퍼 거들 면' },
  { id: 'oval', label: '오벌', cut: 'brilliant', aspect: 1.4, hint: '브릴리언트 컷 타원형 — 폭:길이 = 1:1.4 (정석 오벌 비율)' },
  { id: 'pear', label: '페어', cut: 'brilliant', aspect: 4 / 3, hint: '브릴리언트 컷 물방울형 — 폭:길이 = 3:4, 둥근 몸통 + 뾰족한 팁' },
  { id: 'marquise', label: '마퀴즈', cut: 'brilliant', aspect: 2, hint: '브릴리언트 컷 보트형 — 폭:길이 = 1:2, 양 끝이 뾰족합니다' },
  { id: 'emerald', label: '에메랄드컷', cut: 'step', aspect: 1.3, hint: '스텝 컷 — 모서리를 깎은 직사각형, 계단형 면' },
  { id: 'cabochon', label: '캐보션', cut: 'cabochon', aspect: 1.15, hint: '패싯 없이 매끈하게 연마한 볼록 돔' },
]

export function stoneShape(id: StoneShape): (typeof STONE_SHAPES)[number] {
  return STONE_SHAPES.find((s) => s.id === id) ?? STONE_SHAPES[0]
}

/** 스톤 실측 크기 — sizeMm 는 폭(짧은 축), 길이 = 폭 × aspect */
export function stoneDimensions(shape: StoneShape, sizeMm: number): { width: number; length: number } {
  return { width: sizeMm, length: sizeMm * stoneShape(shape).aspect }
}

export const SETTINGS: { id: SettingType; label: string; hint: string }[] = [
  {
    id: 'basket',
    label: '바스켓',
    hint: '바스켓: 열린 프레임 바스켓 위에 프롱으로 스톤을 얹습니다. 빛이 가장 잘 들어가 반짝임이 좋고, 프롱 타입·개수로 모양을 바꿉니다(도감의 Basket).',
  },
  {
    id: 'pegHead',
    label: '페그 헤드',
    hint: '페그 헤드: V자 4프롱 헤드와 중앙 페그 기둥으로 스톤을 밴드보다 높이 띄웁니다 — 작은 스톤도 도드라져 보입니다(도감의 Peg Head).',
  },
  {
    id: 'decorative',
    label: '데코레이티브',
    hint: '데코레이티브: 튤립처럼 벌어진 장식 갤러리(6프롱)가 스톤을 감쌉니다 — 보안성과 장식을 함께 갖춘 고전 헤드(도감의 Decorative).',
  },
  {
    id: 'vProng',
    label: 'V 프롱',
    hint: 'V 프롱(셰브론): 발톱을 V자로 세워 스톤 모서리를 감싸 잡습니다. 페어·마퀴즈·에메랄드 같은 각진·뾰족한 스톤에 특히 잘 맞습니다(도감의 V-Prong).',
  },
  { id: 'bezel', label: '베젤', hint: '베젤: 스톤 둘레를 금속 테로 감쌉니다. 프롱보다 안전하지만 스톤이 조금 작아 보입니다.' },
  {
    id: 'halfBezel',
    label: '하프 베젤',
    hint: '하프 베젤: 양쪽(폭 방향)만 곡선 벽으로 감싸고 앞뒤는 열어 둡니다 — 베젤의 보호와 프롱의 개방감을 함께 가집니다(도감의 Half Bezel).',
  },
  {
    id: 'barChannel',
    label: '바/채널',
    hint: '바/채널: 두 금속 벽 사이에 스톤을 물리고 스톤 사이마다 가로 막대(바)를 세워 하나씩 잡습니다 — 숄더에 촘촘히 쓰는 방식(도감의 Bar/Channel).',
  },
  {
    id: 'channel',
    label: '채널',
    hint: '채널: 두 개의 금속 벽 사이에 작은 스톤을 나란히 물려 넣습니다(숄더 장식).',
  },
  {
    id: 'brightCut',
    label: '브라이트 컷',
    hint: '브라이트 컷: 밴드 위에 사각 모따기 홈을 파고 그 안에 스톤을 앉힌 뒤 네 모서리를 비드 프롱으로 잡습니다 — 홈의 광택면이 반짝임을 더합니다(도감의 Bright-Cut).',
  },
  {
    id: 'bridgeAccent',
    label: '브리지 액센트',
    hint: '브리지 액센트: 메인 바스켓 아래 브리지(숄더)에 작은 포인트 스톤을 하나 더 세팅합니다 — 헤드를 한층 화려하게(도감의 Bridge Accent).',
  },
  {
    id: 'illusion',
    label: '일루전',
    hint: '일루전: 반사 각면 메탈 플레이트가 작은 센터 스톤을 감싸 실제보다 크게 보이게 합니다 — 4프롱 바스켓 구조(도감의 Illusion).',
  },
  {
    id: 'trellis',
    label: '트렐리스',
    hint: '트렐리스: 스톤 사이를 X자로 교차하는 지지대가 감싸 잡는 3석 구조 — 옆에서 보면 격자 창이 보입니다(도감의 Trellis).',
  },
  {
    id: 'sharedProng',
    label: '공유 프롱',
    hint: '공유 프롱: 스톤을 한 줄로 세우고 이웃한 두 스톤이 프롱 한 쌍을 함께 씁니다 — 같은 크기 스톤을 촘촘히(도감의 Shared Prong).',
  },
  { id: 'halo', label: '헤일로', hint: '헤일로: 센터 스톤 둘레를 같은 윤곽의 작은 메레 스톤이 감쌉니다. 스톤이 크게 보입니다.' },
  {
    id: 'pave',
    label: '파베',
    hint: '파베: 밴드 상단에 2~3줄 메레 스톤을 지그재그로 파묻고, 양옆 테두리 레일과 스톤 사이 공유 비드로 잡습니다 — 밴드 표면이 그대로 세팅이 됩니다(도감의 Pavé).',
  },
  {
    id: 'flush',
    label: '플러쉬',
    hint: '플러쉬(자이프시): 밴드 두께 속에 스톤을 파묻고 테이블을 밴드 표면과 맞춥니다. 돌출되는 프롱·바스켓이 없습니다 — 보통 2.5mm 이하 잔석에 씁니다.',
  },
]

/** 프롱을 쓰는 세팅인지 — 프롱 타입·개수 선택을 보여줄지 판단합니다. */
export function usesProngs(id: SettingType): boolean {
  return id === 'basket' || id === 'pegHead' || id === 'decorative' || id === 'vProng' || id === 'bridgeAccent' || id === 'illusion' || id === 'prong4' || id === 'prong6'
}

/** 밴드에 직접 자리(홈)를 파는 세팅인지 */
export function isBandSeated(id: SettingType): boolean {
  return id === 'flush' || id === 'brightCut'
}

export function settingLabel(id: SettingType): string {
  return SETTINGS.find((s) => s.id === id)?.label ?? id
}

/** 프롱 타입 5종 (도감의 Prong Types) */
export const PRONG_TYPES: { id: ProngType; label: string; hint: string }[] = [
  { id: 'single', label: '싱글', hint: '싱글 프롱: 자리마다 발 하나. 가장 흔하고 빛이 잘 들어갑니다.' },
  { id: 'double', label: '더블', hint: '더블 프롱: 자리마다 가는 발 두 개를 나란히 세워 스톤을 더 단단히 잡습니다(도감의 Double Prong).' },
  { id: 'triple', label: '트리플', hint: '트리플 프롱: 자리마다 발 세 개 — 큰 스톤의 보안성을 높입니다(도감의 Triple).' },
  { id: 'claw', label: '클로', hint: '클로 프롱: 끝이 뾰족한 발톱 모양으로 스톤 모서리를 파고들어 잡습니다(도감의 Double Claw 계열).' },
  { id: 'decorative', label: '데코', hint: '데코 더블: 더블 프롱 사이에 장식 비드를 얹은 형태 — 장식성과 보안성을 함께(도감의 Decorative Double).' },
]

/** 프롱 개수·방향 6종 (도감의 Prong Count & Orientation) */
export const PRONG_COUNTS: {
  id: string
  count: ProngCount
  orient: ProngOrient
  label: string
  hint: string
}[] = [
  { id: '2v', count: 2, orient: 'vertical', label: '2 · 세로', hint: '2발 세로: 스톤 위·아래(폭 방향)에 발 하나씩 — 면에서 볼 때 12시·6시.' },
  { id: '2h', count: 2, orient: 'horizontal', label: '2 · 가로', hint: '2발 가로: 스톤 좌우(접선 방향)에 발 하나씩 — 면에서 볼 때 3시·9시.' },
  { id: '4s', count: 4, orient: 'standard', label: '4 · 기본', hint: '4발 기본: 네 모서리에 45° 대각으로 발을 세우는 가장 흔한 배치.' },
  { id: '4c', count: 4, orient: 'compass', label: '4 · 십자', hint: '4발 십자: 동·서·남·북(0°/90°/180°/270°)에 발을 세우는 배치.' },
  { id: '6', count: 6, orient: 'standard', label: '6발', hint: '6발: 60° 간격으로 고르게 — 큰 스톤을 단단히 잡습니다.' },
  { id: '8', count: 8, orient: 'standard', label: '8발', hint: '8발: 45° 간격으로 고르게 — 가장 안전하지만 스톤을 많이 덮습니다.' },
]

export function prongCountId(count: ProngCount, orient: ProngOrient): string {
  if (count === 2) return orient === 'horizontal' ? '2h' : '2v'
  if (count === 4) return orient === 'compass' ? '4c' : '4s'
  return String(count)
}

export const ENVIRONMENTS: { id: EnvironmentId; label: string; hint: string }[] = [
  { id: 'studio', label: '스튜디오', hint: '수업 시연용 기본 조명' },
  { id: 'softbox', label: '소프트박스', hint: '제품 사진풍의 부드러운 반사' },
  { id: 'dark', label: '다크', hint: '영상 촬영용 어두운 배경 + 강한 하이라이트' },
]

/* ── 호수 환산 (PRD 부록 A) ───────────────────────────────────────── */

/** KS 신게이지: 1호 = 내경 13.0mm, 1호당 +1/3mm */
export function ksToInnerDiameter(ks: number): number {
  return 13 + (ks - 1) / 3
}

export function innerDiameterToKs(mm: number): number {
  return (mm - 13) * 3 + 1
}

/** US: 내경 = 11.63 + 0.8128 × US */
export function innerDiameterToUs(mm: number): number {
  return (mm - 11.63) / 0.8128
}

export function usToInnerDiameter(us: number): number {
  return 11.63 + 0.8128 * us
}

export function innerCircumference(mm: number): number {
  return mm * Math.PI
}

/** 화면 표시용 US 호수(0.5 단위 반올림) */
export function formatUs(mm: number): string {
  const us = innerDiameterToUs(mm)
  return (Math.round(us * 2) / 2).toFixed(1)
}

/** KS 호수를 0.5 단위로 스냅하지 않고 1~30 정수로 유지 */
export function clampKs(ks: number): number {
  return Math.min(30, Math.max(1, Math.round(ks)))
}
