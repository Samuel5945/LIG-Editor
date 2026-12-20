import { useEffect, useState, type ReactElement } from 'react'
import { contextBadge, hasImageInput, modelCapability } from '@shared/modelCatalog'
import type { ModelCapabilityOverride, ProviderConfig } from '@shared/types'

interface ModelCapabilityEditorProps {
  provider: ProviderConfig
  onPatch: (patch: Partial<ProviderConfig>) => void
}

const tokensLabel = (value: number | undefined): string => (value ? value.toLocaleString('en-US') : '未知')

/** 当前文本模型的手动能力覆盖：目录为底，用户只覆盖明确知道的字段。 */
export function ModelCapabilityEditor({ provider, onPatch }: ModelCapabilityEditorProps): ReactElement {
  const modelId = provider.textModel.trim()
  const override = provider.modelCapabilities?.[modelId] ?? {}
  const automatic = modelCapability({ ...provider, modelCapabilities: undefined }, modelId)
  const effective = modelCapability(provider, modelId)
  const manualCount = Object.values(override).filter((v) => v !== undefined).length
  const [open, setOpen] = useState(!automatic.contextWindow || manualCount > 0)
  // 数字输入允许中间的 2 / 26 / 262 等草稿；只在 ≥1024 时写配置，避免受控输入逐位被清空
  const [contextDraft, setContextDraft] = useState(override.contextWindow?.toString() ?? '')
  const [outputDraft, setOutputDraft] = useState(override.maxOutput?.toString() ?? '')
  useEffect(() => setContextDraft(override.contextWindow?.toString() ?? ''), [modelId, override.contextWindow])
  useEffect(() => setOutputDraft(override.maxOutput?.toString() ?? ''), [modelId, override.maxOutput])

  const patchOverride = (patch: Partial<ModelCapabilityOverride>): void => {
    if (!modelId) return
    const next: ModelCapabilityOverride = { ...override, ...patch }
    if (next.contextWindow === undefined) delete next.contextWindow
    if (next.maxOutput === undefined) delete next.maxOutput
    if (next.vision === undefined) delete next.vision
    if (next.supportsTools === undefined) delete next.supportsTools
    const all = { ...(provider.modelCapabilities ?? {}) }
    if (Object.keys(next).length) all[modelId] = next
    else delete all[modelId]
    onPatch({ modelCapabilities: Object.keys(all).length ? all : undefined })
  }

  const patchTokens = (key: 'contextWindow' | 'maxOutput', raw: string): void => {
    if (!raw.trim()) {
      patchOverride({ [key]: undefined })
      return
    }
    const value = Number(raw)
    if (Number.isFinite(value) && value >= 1024) patchOverride({ [key]: Math.floor(value) })
  }

  const field = 'w-full rounded border border-panel-3 bg-panel-2 px-2 py-1.5 text-xs text-ink outline-none focus:border-accent'
  const label = 'mb-1 block text-[11px] text-ink-dim'

  return (
    <details
      className="mt-3 rounded-lg border border-panel-3 bg-panel-2/60 px-3 py-2"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer select-none text-xs font-medium text-ink">
        当前文本模型能力覆盖
        <span className="ml-2 font-normal text-ink-dim">{manualCount ? `${manualCount} 项手动设置` : '跟随内置目录'}</span>
      </summary>
      <div className="mt-3">
        <p className="mb-2 break-all text-[11px] text-ink-dim">模型：{modelId || '请先填写文本模型 ID'}</p>
        <div className="grid grid-cols-2 gap-3">
          <label>
            <span className={label}>上下文窗口（tokens）</span>
            <input
              aria-label="覆盖上下文窗口"
              className={field}
              type="number"
              min={1024}
              step={1024}
              value={contextDraft}
              placeholder={`自动：${tokensLabel(automatic.contextWindow)}`}
              disabled={!modelId}
              onChange={(e) => {
                setContextDraft(e.target.value)
                patchTokens('contextWindow', e.target.value)
              }}
            />
          </label>
          <label>
            <span className={label}>最大输出（tokens）</span>
            <input
              aria-label="覆盖最大输出"
              className={field}
              type="number"
              min={1024}
              step={1024}
              value={outputDraft}
              placeholder={`自动：${tokensLabel(automatic.maxOutput)}`}
              disabled={!modelId}
              onChange={(e) => {
                setOutputDraft(e.target.value)
                patchTokens('maxOutput', e.target.value)
              }}
            />
          </label>
          <label>
            <span className={label}>读图能力</span>
            <select
              aria-label="覆盖读图能力"
              className={field}
              disabled={!modelId}
              value={override.vision === undefined ? 'auto' : override.vision ? 'on' : 'off'}
              onChange={(e) => patchOverride({ vision: e.target.value === 'auto' ? undefined : e.target.value === 'on' })}
            >
              <option value="auto">自动（{automatic.inputModalities ? (hasImageInput(automatic) ? '支持' : '不支持') : '未知'}）</option>
              <option value="on">支持读图</option>
              <option value="off">不支持读图</option>
            </select>
          </label>
          <label>
            <span className={label}>工具协议</span>
            <select
              aria-label="覆盖工具协议"
              className={field}
              disabled={!modelId}
              value={override.supportsTools === undefined ? 'auto' : override.supportsTools ? 'on' : 'off'}
              onChange={(e) => patchOverride({ supportsTools: e.target.value === 'auto' ? undefined : e.target.value === 'on' })}
            >
              <option value="auto">自动（{automatic.supportsTools === undefined ? '探测' : automatic.supportsTools ? '原生' : '文本'}）</option>
              <option value="on">允许原生工具探测</option>
              <option value="off">仅文本工具协议</option>
            </select>
          </label>
        </div>
        <p className="mt-2 text-[11px] leading-5 text-ink-dim">
          当前生效：{contextBadge(effective) || '窗口未知'} · {tokensLabel(effective.maxOutput)} 输出 ·{' '}
          {hasImageInput(effective) ? '可读图' : '读图关闭/未知'} · {effective.supportsTools === false ? '文本工具' : '原生工具可探测'}。
          留空或选“自动”恢复目录；思考参数涉及供应商协议，不在此手填。
        </p>
      </div>
    </details>
  )
}
