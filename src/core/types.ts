/**
 * 김영훈의 Jewelry Lab — 도메인 타입
 *
 * 이 파일 이하 src/core/* 는 DOM·React에 의존하지 않는 순수 모듈입니다.
 * (PRD 5.3의 packages/geometry·catalog·export 경계와 1:1 대응하도록 폴더를 나눴습니다.)
 * 단위는 항상 mm / g 입니다.
 */

/* ── 밴드 단면 프로파일 ─────────────────────────────────────────
 * 실무 도감(IMG_2455)의 표기 그대로 바깥면(Outside)과 안쪽면(Inside)을 따로 고릅니다.
 *  · 바깥: 평면(Flat) · 반원(Half-Round) · 나이프 에지(Knife-Edge) · 반원 모서리(Half-Round Edge)
 *  · 안쪽: 라이트 컴포트 핏 · 컴포트 핏 · 헤비 컴포트 핏 · 스쿱(Scooped)
 */
export type OutsideProfile = 'flat' | 'halfRound' | 'knifeEdge' | 'halfRoundEdge'
export type InsideProfile = 'lightComfort' | 'comfort' | 'heavyComfort' | 'scooped'
/** @deprecated 이전 저장값(profile) 호환용 — 새 설계는 outside/inside 를 씁니다. */
export type ProfileId = 'dome' | 'flat' | 'bevel' | 'twist'
export type ComfortFit = 'off' | 'soft' | 'strong'

/** 밴드 바깥면 질감 — 실무 도감(IMG_2456)의 마감 9종 */
export type SurfaceTextureId =
  | 'polish'
  | 'matte'
  | 'hammered'
  | 'satin'
  | 'stone'
  | 'diamondDust'
  | 'diamondCut'
  | 'florentine'
  | 'ice'

export type StoneShape = 'round' | 'oval' | 'pear' | 'marquise' | 'emerald' | 'cabochon'

/** 세팅 스타일 — 실무 도감(Prong Types & Prong Count · 13 Popular Setting Styles)의 14종 */
export type SettingType =
  /** 바스켓 — 열린 프롱 헤드 (예전 prong4·prong6 의 새 이름) */
  | 'basket'
  /** 페그 헤드 — V자 4프롱 + 중앙 페그 기둥으로 스톤을 높이 띄운 헤드 */
  | 'pegHead'
  /** 데코레이티브 — 튤립/교차 장식 갤러리가 있는 6프롱 */
  | 'decorative'
  /** V 프롱 — 셰브론(V자) 발톱으로 잡는 세팅 */
  | 'vProng'
  | 'bezel'
  /** 하프 베젤 — 양쪽(폭 방향)만 곡선 벽으로 감싸고 앞뒤가 열린 반베젤 */
  | 'halfBezel'
  | 'channel'
  | 'barChannel'
  /** 브라이트 컷 — 밴드 위 사각 모따기 홈 + 4코너 비드 프롱 */
  | 'brightCut'
  /** 브리지 액센트 — 메인 바스켓 아래 브리지에 작은 포인트 스톤 */
  | 'bridgeAccent'
  /** 일루전 — 반사 각면 메탈 플레이트가 작은 센터 스톤을 크게 보이게 하는 4프롱 바스켓 */
  | 'illusion'
  /** 트렐리스 — X자로 교차하는 지지대의 3석 구조 */
  | 'trellis'
  | 'sharedProng'
  | 'halo'
  | 'pave'
  | 'flush'
  /** @deprecated 저장값 호환 — basket + 프롱 4발 */
  | 'prong4'
  /** @deprecated 저장값 호환 — basket + 프롱 6발 */
  | 'prong6'

/** 프롱 타입 — 싱글·더블·트리플·클로·데코레이티브 더블 */
export type ProngType = 'single' | 'double' | 'triple' | 'claw' | 'decorative'
/** 프롱 개수 — 2·4·6·8발 */
export type ProngCount = 2 | 4 | 6 | 8
/** 프롱 방향 — 2발(세로/가로), 4발(기본 45°/십자), 6·8발은 방향 없음 */
export type ProngOrient = 'vertical' | 'horizontal' | 'standard' | 'compass'
export type GemId = 'diamond' | 'ruby' | 'sapphire' | 'citrine' | 'topaz' | 'blackDiamond'
export type MetalId = 'gold18k' | 'gold14k' | 'rose18k' | 'white18k' | 'silver925' | 'pt950'
export type EnvironmentId = 'studio' | 'softbox' | 'dark'
export type EngravePosition = 'inner' | 'outer'
/** 보석 커팅 방식 — 모양에서 결정됩니다 */
export type StoneCut = 'brilliant' | 'step' | 'cabochon'

export interface BandParams {
  /** KS(한국) 호수 1~30 */
  sizeKR: number
  /** 밴드 폭 mm */
  widthMm: number
  /** 밴드 두께 mm */
  thicknessMm: number
  /** 바깥면 단면 */
  outside: OutsideProfile
  /** 안쪽면 단면 */
  inside: InsideProfile
  /** 나선 리브(로프형) 장식 — 어떤 바깥면 위에도 얹을 수 있습니다 */
  twist: boolean
  /** 바깥면 마감 질감 */
  texture: SurfaceTextureId
  /** @deprecated 이전 저장값 호환용 */
  profile?: ProfileId
  /** @deprecated 이전 저장값 호환용 */
  comfort?: ComfortFit
}

export interface StoneParams {
  shape: StoneShape
  setting: SettingType
  /** 프롱 타입(프롱을 쓰는 세팅에서만 적용) */
  prongType: ProngType
  /** 프롱 개수 2·4·6·8 */
  prongCount: ProngCount
  /** 프롱 방향(2발·4발에서만 적용) */
  prongOrient: ProngOrient
  /** 스톤 개수 1~9 */
  count: number
  /** 스톤 지름(짧은 축) mm */
  sizeMm: number
  /** 프롱 지름 mm */
  prongMm: number
  /** 배치 회전 오프셋(도) */
  rotationDeg: number
  /** 보석 재질(색) */
  gem: GemId
}

export interface EngravingParams {
  enabled: boolean
  text: string
  position: EngravePosition
  /** 문자 높이 mm */
  heightMm: number
}

export interface Design {
  band: BandParams
  stone: StoneParams
  engraving: EngravingParams
  metal: MetalId
  environment: EnvironmentId
}

export interface Metal {
  id: MetalId
  name: string
  short: string
  /** PBR 기준색 */
  color: number
  roughness: number
  /** 비중 g/cm³ (PRD 3.5 표) */
  density: number
  /** 주물 수축률 */
  shrink: number
}

export interface Gem {
  id: GemId
  name: string
  short: string
  /** 기준색 */
  color: number
  /** 굴절률(IOR) */
  ior: number
  roughness: number
  /** 환경 반사 강도 */
  envIntensity: number
  /** 투과(transmission) 세기 */
  transmission: number
  /** 표면 코트층 세기 — 패싯 경계의 날카로운 반사광을 만듭니다(기본 1) */
  clearcoat?: number
  /** 코트층 거칠기(기본 0.02) */
  clearcoatRoughness?: number
  /** 유전체 반사 하이라이트 세기(기본 1) */
  specularIntensity?: number
  /** 빛을 통과시키지 않는 보석 — 투과 대신 표면 반사로만 표현합니다(블랙 다이아몬드) */
  opaque?: boolean
}

export const DEFAULT_DESIGN: Design = {
  band: {
    sizeKR: 12,
    widthMm: 4,
    thicknessMm: 1.8,
    outside: 'halfRound',
    inside: 'comfort',
    twist: false,
    texture: 'polish',
  },
  stone: {
    shape: 'round',
    setting: 'basket',
    prongType: 'single',
    prongCount: 4,
    prongOrient: 'standard',
    count: 1,
    sizeMm: 4,
    prongMm: 0.9,
    rotationDeg: 0,
    gem: 'diamond',
  },
  engraving: {
    enabled: false,
    text: '2026 KIM',
    position: 'inner',
    heightMm: 1.2,
  },
  metal: 'gold18k',
  environment: 'studio',
}
