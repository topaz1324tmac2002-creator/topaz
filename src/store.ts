import { create } from 'zustand'
import {
  DEFAULT_DESIGN,
  type BandParams,
  type Design,
  type EngravingParams,
  type EnvironmentId,
  type MetalId,
  type StoneParams,
} from './core/types'
import { migrateComfort, migrateProfile } from './core/catalog'

export type TabId = 'band' | 'stone' | 'engrave' | 'material' | 'export'
export type ToastKind = 'info' | 'warn' | 'error' | 'ok'
export interface Toast {
  id: number
  text: string
  kind: ToastKind
}

const STORAGE_KEY = 'jewelry-studio:design:v1'
const HISTORY_MS = 800
const HISTORY_MAX = 50

let lastKey = ''
let lastAt = 0
let toastSeq = 0
let saveTimer: ReturnType<typeof setTimeout> | null = null

function loadSaved(): Design {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_DESIGN
    const parsed = JSON.parse(raw) as Partial<Design>
    return {
      band: migrateBand(parsed.band),
      stone: migrateStone(parsed.stone),
      engraving: { ...DEFAULT_DESIGN.engraving, ...(parsed.engraving ?? {}) },
      metal: parsed.metal ?? DEFAULT_DESIGN.metal,
      environment: parsed.environment ?? DEFAULT_DESIGN.environment,
    }
  } catch {
    return DEFAULT_DESIGN
  }
}

/** 이전 버전 저장값(profile·comfort)을 새 단면 모델(outside·inside·twist·texture)로 옮깁니다. */
function migrateBand(saved: Partial<BandParams> | undefined): BandParams {
  const b = saved ?? {}
  const fromProfile = migrateProfile(b.profile)
  const band: BandParams = {
    sizeKR: b.sizeKR ?? DEFAULT_DESIGN.band.sizeKR,
    widthMm: b.widthMm ?? DEFAULT_DESIGN.band.widthMm,
    thicknessMm: b.thicknessMm ?? DEFAULT_DESIGN.band.thicknessMm,
    outside: b.outside ?? fromProfile.outside,
    inside: b.inside ?? migrateComfort(b.comfort),
    twist: b.twist ?? fromProfile.twist,
    texture: b.texture ?? DEFAULT_DESIGN.band.texture,
  }
  return band
}

/** 이전 저장값(prong4·prong6)을 새 세팅 모델(바스켓 + 프롱 개수·방향)로 옮깁니다. */
function migrateStone(saved: Partial<StoneParams> | undefined): StoneParams {
  const st = saved ?? {}
  const legacy = st.setting === 'prong4' ? 4 : st.setting === 'prong6' ? 6 : 0
  const merged: StoneParams = { ...DEFAULT_DESIGN.stone, ...st } as StoneParams
  if (legacy) {
    merged.setting = 'basket'
    merged.prongCount = (legacy === 6 ? 6 : 4) as StoneParams['prongCount']
    merged.prongOrient = 'standard'
  }
  if (!merged.prongType) merged.prongType = 'single'
  if (!merged.prongCount) merged.prongCount = 4
  if (!merged.prongOrient) merged.prongOrient = 'standard'
  return merged
}

function scheduleSave(design: Design): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(design))
    } catch {
      /* 저장 공간 부족 등은 조용히 무시 */
    }
  }, 1000)
}

interface State {
  design: Design
  tab: TabId
  highQuality: boolean
  toast: Toast | null
  undoStack: Design[]
  redoStack: Design[]

  setTab: (tab: TabId) => void
  patchBand: (patch: Partial<BandParams>, key?: string) => void
  patchStone: (patch: Partial<StoneParams>, key?: string) => void
  patchEngraving: (patch: Partial<EngravingParams>, key?: string) => void
  setMetal: (metal: MetalId) => void
  setEnvironment: (env: EnvironmentId) => void
  setHighQuality: (on: boolean) => void
  undo: () => void
  redo: () => void
  resetDesign: () => void
  showToast: (text: string, kind?: ToastKind) => void
  dismissToast: (id: number) => void
}

const initialDesign = typeof localStorage === 'undefined' ? DEFAULT_DESIGN : loadSaved()

export const useStore = create<State>()((set, get) => {
  /** 실행 취소 스택에 이전 상태를 쌓습니다. 같은 조작의 연속 입력은 0.8초 안에서 하나로 묶습니다. */
  const commit = (next: Design, key: string): void => {
    const now = Date.now()
    const coalesce = key === lastKey && now - lastAt < HISTORY_MS
    lastKey = key
    lastAt = now
    const prev = get().design
    if (!coalesce) {
      set((s) => ({
        design: next,
        undoStack: [...s.undoStack, prev].slice(-HISTORY_MAX),
        redoStack: [],
      }))
    } else {
      set({ design: next })
    }
    scheduleSave(next)
  }

  return {
    design: initialDesign,
    tab: 'band',
    highQuality: true,
    toast: null,
    undoStack: [],
    redoStack: [],

    setTab: (tab) => set({ tab }),

    patchBand: (patch, key = 'band:' + Object.keys(patch).join(',')) => {
      const s = get()
      commit({ ...s.design, band: { ...s.design.band, ...patch } }, key)
    },
    patchStone: (patch, key = 'stone:' + Object.keys(patch).join(',')) => {
      const s = get()
      commit({ ...s.design, stone: { ...s.design.stone, ...patch } }, key)
    },
    patchEngraving: (patch, key = 'engrave:' + Object.keys(patch).join(',')) => {
      const s = get()
      commit({ ...s.design, engraving: { ...s.design.engraving, ...patch } }, key)
    },
    setMetal: (metal) => commit({ ...get().design, metal }, 'metal'),
    setEnvironment: (environment) => commit({ ...get().design, environment }, 'environment'),

    setHighQuality: (on) => set({ highQuality: on }),

    undo: () => {
      const s = get()
      const prev = s.undoStack[s.undoStack.length - 1]
      if (!prev) return
      lastKey = ''
      set({
        design: prev,
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack, s.design],
      })
      scheduleSave(prev)
    },
    redo: () => {
      const s = get()
      const next = s.redoStack[s.redoStack.length - 1]
      if (!next) return
      lastKey = ''
      set({
        design: next,
        redoStack: s.redoStack.slice(0, -1),
        undoStack: [...s.undoStack, s.design],
      })
      scheduleSave(next)
    },
    resetDesign: () => {
      const s = get()
      set({ design: DEFAULT_DESIGN, undoStack: [...s.undoStack, s.design], redoStack: [] })
      scheduleSave(DEFAULT_DESIGN)
    },

    showToast: (text, kind = 'info') => {
      const id = ++toastSeq
      set({ toast: { id, text, kind } })
      setTimeout(() => {
        if (get().toast?.id === id) set({ toast: null })
      }, 3200)
    },
    dismissToast: (id) => set((s) => (s.toast?.id === id ? { toast: null } : {})),
  }
})

useStore.subscribe((s) => {
  if (s.design) scheduleSave(s.design)
})
