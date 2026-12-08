import { useStore } from '../store'
import {
  GEMS,
  GEM_ORDER,
  PRONG_COUNTS,
  PRONG_TYPES,
  SETTINGS,
  STONE_SHAPES,
  isBandSeated,
  ksToInnerDiameter,
  prongCountId,
  settingLabel,
  stoneShape,
  usesProngs,
} from '../core/catalog'
import { estimateCarat } from '../core/stones'
import { Segmented, Section, Slider, Stat } from './controls'

export function StonePanel({ warnings }: { warnings: string[] }): JSX.Element {
  const stone = useStore((s) => s.design.stone)
  const band = useStore((s) => s.design.band)
  const patchStone = useStore((s) => s.patchStone)
  const hasStone = stone.count > 0
  const circumference = 2 * Math.PI * (ksToInnerDiameter(band.sizeKR) / 2)
  const spec = stoneShape(stone.shape)
  const footprint = stone.sizeMm * spec.aspect
  const setting = SETTINGS.find((s) => s.id === stone.setting)
  const prongMode = usesProngs(stone.setting)
  const countId = prongCountId(stone.prongCount, stone.prongOrient)
  const prongCountSpec = PRONG_COUNTS.find((p) => p.id === countId) ?? PRONG_COUNTS[2]

  return (
    <div className="stack">
      <Section
        title="스톤"
        aside={<span className="badge">{hasStone ? `${stone.count}개 · ${stone.sizeMm.toFixed(1)}mm` : '없음'}</span>}
      >
        <Slider
          label="스톤 개수"
          value={stone.count}
          min={0}
          max={9}
          step={1}
          unit="개"
          hint="0으로 두면 스톤 없는 순수 밴드가 됩니다. 개수를 늘리면 상단 원주에 균등 배치됩니다."
          onChange={(v) => patchStone({ count: v }, 'stone:count')}
        />
        <Slider
          label="스톤 크기"
          value={stone.sizeMm}
          min={1.5}
          max={8}
          step={0.1}
          unit="mm"
          hint={
            hasStone
              ? `다이아몬드 기준 약 ${estimateCarat(stone.sizeMm, stone.shape).toFixed(2)}ct (1개, 참고값)`
              : undefined
          }
          onChange={(v) => patchStone({ sizeMm: v }, 'stone:size')}
        />
      </Section>

      <Section title="모양" aside={<span className="badge soft">{spec.cut === 'step' ? '스텝 컷' : spec.cut === 'cabochon' ? '캐보션' : '브릴리언트'}</span>}>
        <Segmented
          label="스톤 모양"
          value={stone.shape}
          options={STONE_SHAPES.map((s) => ({ value: s.id, label: s.label }))}
          hint={spec.hint}
          onChange={(v) => patchStone({ shape: v }, 'stone:shape')}
        />
      </Section>

      <Section title="보석 색" aside={<span className="badge">{GEMS[stone.gem].short}</span>}>
        <Segmented
          value={stone.gem}
          wrap={GEM_ORDER.length > 5}
          options={GEM_ORDER.map((id) => ({ value: id, label: GEMS[id].name.replace(' (스위스 블루)', '') }))}
          onChange={(v) => patchStone({ gem: v }, 'stone:gem')}
        />
        <p className="field-hint">
          굴절률 {GEMS[stone.gem].ior.toFixed(2)} · {GEMS[stone.gem].name}. 색은 3D 뷰와 렌더 품질(투과광)에
          바로 반영됩니다.
        </p>
      </Section>

      <Section title="세팅" aside={<span className="badge soft">{settingLabel(stone.setting)}</span>}>
        <Segmented
          label="세팅 스타일"
          value={stone.setting}
          dense
          options={SETTINGS.map((s) => ({ value: s.id, label: s.label }))}
          hint={setting?.hint}
          onChange={(v) => patchStone({ setting: v }, 'stone:setting')}
        />
      </Section>

      {prongMode ? (
        <Section title="프롱" aside={<span className="badge soft">{`${prongCountSpec.label} · ${PRONG_TYPES.find((t) => t.id === stone.prongType)?.label ?? ''}`}</span>}>
          <Segmented
            label="프롱 타입"
            value={stone.prongType}
            options={PRONG_TYPES.map((t) => ({ value: t.id, label: t.label }))}
            hint={PRONG_TYPES.find((t) => t.id === stone.prongType)?.hint}
            onChange={(v) => patchStone({ prongType: v }, 'stone:prongType')}
          />
          <Segmented
            label="프롱 개수 · 방향"
            value={countId}
            wrap
            options={PRONG_COUNTS.map((p) => ({ value: p.id, label: p.label }))}
            hint={prongCountSpec.hint}
            onChange={(v) => {
              const spec2 = PRONG_COUNTS.find((p) => p.id === v)
              if (spec2) patchStone({ prongCount: spec2.count, prongOrient: spec2.orient }, 'stone:prongCount')
            }}
          />
          <Slider
            label="프롱 지름"
            value={stone.prongMm}
            min={0.6}
            max={1.4}
            step={0.05}
            unit="mm"
            decimals={2}
            hint="스톤 지름의 0.34배를 넘으면 자동으로 가늘게 맞춥니다."
            onChange={(v) => patchStone({ prongMm: v }, 'stone:prong')}
          />
        </Section>
      ) : null}

      <Section title="배치" >
        {stone.setting === 'flush' || stone.setting === 'brightCut' ? (
          <p className="field-hint">
            이 밴드 두께 {band.thicknessMm.toFixed(1)}mm 에서 자리를 파고 앉힐 수 있는 스톤은 약{' '}
            {Math.max(1.5, (band.thicknessMm - 0.2) / 0.614).toFixed(1)}mm 이하입니다. 파빌리온이 두께를 넘으면
            스톤을 조금 띄워 손가락 면을 뚫지 않게 하고 경고합니다.
          </p>
        ) : null}
        {isBandSeated(stone.setting) || stone.setting === 'pave' || stone.setting === 'sharedProng' || stone.setting === 'channel' ? null : (
          <Slider
            label="배치 회전"
            value={stone.rotationDeg}
            min={-90}
            max={90}
            step={1}
            unit="°"
            onChange={(v) => patchStone({ rotationDeg: v }, 'stone:rotation')}
          />
        )}
      </Section>

      <Section title="배치 검증">
        <div className="stats-grid">
          <Stat label="스톤 외접" value={footprint.toFixed(1)} unit="mm" />
          <Stat label="밴드 원주" value={circumference.toFixed(1)} unit="mm" />
          <Stat label="세팅" value={settingLabel(stone.setting)} />
        </div>
        {warnings.length === 0 ? (
          <p className="field-hint ok-text">간섭 없음 — 이웃 스톤 사이 최소 금속 두께가 확보되어 있습니다.</p>
        ) : (
          warnings.map((w) => (
            <p key={w} className="field-hint warn-text">
              ⚠ {w}
            </p>
          ))
        )}
      </Section>
    </div>
  )
}
