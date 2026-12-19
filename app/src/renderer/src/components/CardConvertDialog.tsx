import { useEffect, type ReactElement } from 'react'
import { CARD_FORMAT_LABEL, CARD_KIND_LABEL, type CardFormat, type CardItem } from '@shared/cards'
import { Icon } from '../ui/Icon'

interface CardConvertDialogProps {
  format: CardFormat
  cards: CardItem[]
  hasExisting: boolean
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** 文章 → 贴图的结构预览：AI 结果先审阅，确认后才写 cards.json 并切换工程形态。 */
export default function CardConvertDialog({
  format,
  cards,
  hasExisting,
  busy,
  onCancel,
  onConfirm
}: CardConvertDialogProps): ReactElement {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <section role="dialog" aria-modal="true" aria-label="贴图结构预览" className="flex max-h-[86vh] w-[760px] max-w-full flex-col overflow-hidden rounded-2xl border border-panel-3 bg-panel shadow-2xl">
        <header className="flex shrink-0 items-start gap-3 border-b border-panel-3 px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-ink">{CARD_FORMAT_LABEL[format]} · 结构预览</h2>
            <p className="mt-1 text-xs leading-5 text-ink-dim">
              共 {cards.length} 张。先核对拆卡顺序、卡型和事实；确认后进入贴图面板逐张精修并渲染。
            </p>
          </div>
          <button aria-label="关闭预览" onClick={onCancel} disabled={busy} className="rounded p-1 text-ink-dim hover:bg-panel-3 hover:text-ink disabled:opacity-40">
            <Icon name="x" size={17} />
          </button>
        </header>

        <div className="thin-scroll min-h-0 flex-1 space-y-2 overflow-y-auto bg-panel-2 p-4">
          {cards.map((card, i) => (
            <article key={i} className="rounded-xl border border-panel-3 bg-panel p-3.5">
              <div className="mb-2 flex items-center gap-2 text-[11px] text-ink-dim">
                <span className="rounded bg-panel-3 px-2 py-0.5 font-medium text-ink">
                  {i === 0 ? '封面' : i === cards.length - 1 ? '尾卡' : `第 ${i + 1} 张`}
                </span>
                {i > 0 && <span className="rounded bg-accent/10 px-2 py-0.5 text-accent">{CARD_KIND_LABEL[card.kind ?? 'standard']}</span>}
                {i === 0 && card.tag && <span>角标：{card.tag}</span>}
              </div>
              <h3 className="text-sm font-semibold leading-6 text-ink">{card.title || '（无标题）'}</h3>
              <p className="mt-1 whitespace-pre-line text-xs leading-5 text-ink-dim">{card.body.replace(/\*\*([^*]+)\*\*/g, '$1') || '（无正文）'}</p>
            </article>
          ))}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t border-panel-3 px-5 py-4">
          <p className="min-w-0 flex-1 text-[11px] leading-5 text-ink-dim">
            原文章保留。{hasExisting ? '现有卡组会先存档，再写入这组新卡。' : '确认后才会创建卡组，不会在生成阶段改动工程。'}
          </p>
          <button onClick={onCancel} disabled={busy} className="rounded-lg px-3 py-2 text-xs text-ink-dim hover:bg-panel-3 hover:text-ink disabled:opacity-40">
            返回修改文章
          </button>
          <button onClick={onConfirm} disabled={busy || !cards.length} className="rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40">
            {busy ? '正在写入…' : `应用并渲染 ${cards.length} 张`}
          </button>
        </footer>
      </section>
    </div>
  )
}
