import { useStore } from '../store'
import {
  INSIDE_PROFILES,
  OUTSIDE_PROFILES,
  SURFACE_TEXTURES,
  formatUs,
  innerCircumference,
  ksToInnerDiameter,
} from '../core/catalog'
import { buildProfile } from '../core/ring'
import { Segmented, Section, Slider, Stat, Toggle } from './controls'

export function BandPanel(): JSX.Element {
  const band = useStore((s) => s.design.band)
  const patchBand = useStore((s) => s.patchBand)

  const innerDiameter = ksToInnerDiameter(band.sizeKR)
  const profile = buildProfile(band)
  const outside = OUTSIDE_PROFILES.find((p) => p.id === band.outside)
  const inside = INSIDE_PROFILES.find((p) => p.id === band.inside)
  const texture = SURFACE_TEXTURES.find((t) => t.id === band.texture)

  return (
    <div className="stack">
      <Section
        title="호수"
        aside={<span className="badge">KS {band.sizeKR}호</span>}
      >
        <Slider
          label="한국(KS) 호수"
          value={band.sizeKR}
          min={1}
          max={30}
          step={1}
          unit="호"
          onChange={(v) => patchBand({ sizeKR: v }, 'band:size')}
        />
        <div className="stats-grid">
          <Stat label="내경" value={innerDiameter.toFixed(2)} unit="mm" />
          <Stat label="안둘레" value={innerCircumference(innerDiameter).toFixed(1)} unit="mm" />
          <Stat label="US" value={formatUs(innerDiameter)} unit="호" />
        </div>
        <p className="field-hint">
          반지 안쪽 지름을 기준으로 계산합니다(KS 신게이지 1호 = 13.0mm, 1호당 1/3mm). 호수를 모르면 종이에
          원을 그려 손가락 둘레를 재면 됩니다.
        </p>
      </Section>

      <Section title="밴드 치수">
        <Slider
          label="밴드 폭"
          value={band.widthMm}
          min={1.5}
          max={12}
          step={0.1}
          unit="mm"
          onChange={(v) => patchBand({ widthMm: v }, 'band:width')}
        />
        <Slider
          label="밴드 두께"
          value={band.thicknessMm}
          min={1}
          max={3.5}
          step={0.1}
          unit="mm"
          hint="주물 기준 권장 최소 0.8mm. 얇을수록 가볍지만 출력 실패 위험이 커집니다."
          onChange={(v) => patchBand({ thicknessMm: v }, 'band:thickness')}
        />
      </Section>

      <Section
        title="바깥면 단면 (Outside)"
        aside={<span className="badge soft">단면적 {profile.area.toFixed(2)}mm²</span>}
      >
        <Segmented
          value={band.outside}
          wrap
          options={OUTSIDE_PROFILES.map((p) => ({ value: p.id, label: p.label }))}
          hint={outside ? `${outside.en} — ${outside.hint}` : undefined}
          onChange={(v) => patchBand({ outside: v }, 'band:outside')}
        />
      </Section>

      <Section title="안쪽면 단면 (Inside)">
        <Segmented
          value={band.inside}
          wrap
          options={INSIDE_PROFILES.map((p) => ({ value: p.id, label: p.label }))}
          hint={inside ? `${inside.en} — ${inside.hint}` : undefined}
          onChange={(v) => patchBand({ inside: v }, 'band:inside')}
        />
        <Toggle
          label="트위스트 (나선 리브)"
          checked={band.twist}
          hint="바깥면을 나선으로 꼬아 로프 모양으로 만듭니다. 안쪽은 매끈한 원통으로 유지됩니다."
          onChange={(v) => patchBand({ twist: v }, 'band:twist')}
        />
      </Section>

      <Section title="밴드 질감 (Surface Texture)" aside={<span className="badge">{texture?.label}</span>}>
        <Segmented
          value={band.texture}
          wrap
          dense
          options={SURFACE_TEXTURES.map((t) => ({ value: t.id, label: t.label }))}
          hint={texture ? `${texture.en} — ${texture.hint}` : undefined}
          onChange={(v) => patchBand({ texture: v }, 'band:texture')}
        />
        <p className="field-hint">
          질감은 외부 이미지 없이 앱이 직접 만드는 노멀·거칠기 맵으로 표현됩니다. 3D 뷰에서는 금속 반사에,
          STL 출력에서는 무시됩니다(출력 후 세공·광택 공정으로 냅니다).
        </p>
      </Section>
    </div>
  )
}
