import { Node } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { useId, useMemo, useState, useSyncExternalStore, type ReactElement } from 'react'
import type { MotionNode } from '@shared/markdown'
import { motionToSvg, extractMotionTexts, parseMotionAttrs, replaceMotionTexts, scanMotion, substituteMotionTokens, type MotionPalette } from '@shared/motionSvg'
import { motionPaletteFor } from '@shared/exportHtml'
import { Icon } from '../ui/Icon'

/**
 * motion：公众号动效块（对应 md 单行 <!-- motion: {json} -->）
 * 编辑器里实时渲染 SVG/SMIL 预览（Chromium 原生支持，热区可点），调色板与导出同源。
 * 片段非法时显示具体校验错误 + still 静态文字，作者可让副驾驶按报错修复。
 * 编辑面板两模式：「文字」逐条改 <text> 文案 + 图注/静态版，「源码」全量 JSON。
 */

export interface MotionStorage {
  palette: MotionPalette
  /** ArticleEditor 注入：主题/昼夜变化时换调色板并通知 NodeView 重渲染 */
  setPalette: (p: MotionPalette) => void
  subscribe: (cb: () => void) => () => void
}

function MotionView({ node, editor, deleteNode, updateAttributes }: NodeViewProps): ReactElement {
  const storage = editor.storage.motion as MotionStorage
  const palette = useSyncExternalStore(storage.subscribe, () => storage.palette)
  const attrs = node.attrs as MotionNode['attrs']
  // 编辑器内 ID 命名空间按 NodeView 实例分配（SMIL 事件引用是 document 全局，同文多块/同块多份不能撞）
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const svg = useMemo(
    () => motionToSvg(attrs, { idPrefix: `e${uid}k`, palette }),
    [attrs, palette, uid]
  )
  const error = useMemo(
    () => (svg ? null : scanMotion(substituteMotionTokens(attrs.body, palette)).error ?? '动效片段为空'),
    [svg, attrs.body, palette]
  )

  // 内联编辑（同 FigSuggest 的 input 模式，atom 节点内无焦点抢占）：
  // 文字模式 = 每条 <text> 一个输入框 + 图注/静态版字段（作者日常只改文案）；
  // 源码模式 = 展开 JSON 全量编辑（改几何/高级动画用），两模式切换时互相同步草稿
  const [editing, setEditing] = useState(false)
  const [editMode, setEditMode] = useState<'text' | 'json'>('text')
  const [draft, setDraft] = useState('')
  const [textDrafts, setTextDrafts] = useState<string[]>([])
  const [captionDraft, setCaptionDraft] = useState('')
  const [stillDraft, setStillDraft] = useState('')

  const parsed = useMemo(() => {
    if (!editing || editMode !== 'json') return null
    let raw: unknown
    try {
      raw = JSON.parse(draft)
    } catch {
      return { attrs: null, error: 'JSON 格式错误' }
    }
    const a = parseMotionAttrs(raw)
    if (!a) return { attrs: null, error: '缺 body/still 或字段类型非法' }
    const err = scanMotion(substituteMotionTokens(a.body, palette)).error
    return { attrs: a, error: err }
  }, [editing, editMode, draft, palette])

  const textParsed = useMemo(() => {
    if (!editing || editMode !== 'text') return null
    const body = replaceMotionTexts(attrs.body, textDrafts)
    return { body, error: scanMotion(substituteMotionTokens(body, palette)).error }
  }, [editing, editMode, attrs.body, textDrafts, palette])

  const applyTextDrafts = (): string =>
    replaceMotionTexts(attrs.body, textDrafts)

  const switchMode = (m: 'text' | 'json'): void => {
    if (m === editMode) return
    if (m === 'json') {
      setDraft(
        JSON.stringify({ ...attrs, body: applyTextDrafts(), caption: captionDraft, still: stillDraft }, null, 2)
      )
    } else {
      let raw: unknown
      try {
        raw = JSON.parse(draft)
      } catch {
        raw = null
      }
      const a = raw ? parseMotionAttrs(raw) : null
      if (a) {
        setTextDrafts(extractMotionTexts(a.body))
        setCaptionDraft(a.caption)
        setStillDraft(a.still)
      }
    }
    setEditMode(m)
  }

  const openEdit = (): void => {
    const texts = extractMotionTexts(attrs.body)
    setTextDrafts(texts)
    setCaptionDraft(attrs.caption ?? '')
    setStillDraft(attrs.still ?? '')
    setDraft(JSON.stringify(attrs, null, 2))
    setEditMode(texts.length ? 'text' : 'json')
    setEditing(true)
  }
  const save = (): void => {
    if (editMode === 'text') {
      if (textParsed && !textParsed.error) {
        updateAttributes({ body: textParsed.body, caption: captionDraft, still: stillDraft })
        setEditing(false)
      }
      return
    }
    if (parsed?.attrs) {
      updateAttributes(parsed.attrs)
      setEditing(false)
    }
  }
  const editError = editMode === 'text' ? textParsed?.error : parsed?.error
  const canSave = editMode === 'text' ? Boolean(textParsed && !textParsed.error) : Boolean(parsed?.attrs)

  return (
    <NodeViewWrapper className="my-3" data-drag-handle>
      <div className="overflow-hidden rounded-xl border border-panel-3 bg-panel-2">
        <div className="flex items-center gap-1.5 border-b border-panel-3 px-3 py-1.5">
          <Icon name="zap" size={12} className="text-accent" />
          <span className="text-[10.5px] text-ink-dim">公众号动效 · 点击画面可试</span>
          <button
            type="button"
            onClick={() => (editing ? setEditing(false) : openEdit())}
            className="ml-auto rounded-md px-1.5 py-0.5 text-[11px] text-ink-dim hover:bg-panel-3 hover:text-ink"
            title="编辑动效源码（JSON）"
          >
            <Icon name="pencil" size={12} />
          </button>
          <button
            type="button"
            onClick={() => deleteNode()}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-ink-dim hover:bg-panel-3 hover:text-st-bad"
            title="删除此动效块"
          >
            <Icon name="trash" size={12} />
          </button>
        </div>
        {editing ? (
          <div contentEditable={false} className="px-3 py-2.5">
            <div className="mb-2 inline-flex rounded-md border border-panel-3 p-0.5 text-[11px]">
              {(['text', 'json'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => switchMode(m)}
                  className={`rounded px-2 py-0.5 transition-colors ${
                    editMode === m ? 'bg-accent/15 font-semibold text-accent' : 'text-ink-dim hover:text-ink'
                  }`}
                >
                  {m === 'text' ? '文字' : '源码'}
                </button>
              ))}
            </div>
            {editMode === 'text' ? (
              <div className="flex flex-col gap-1.5">
                {textDrafts.map((t, i) => (
                  <label key={i} className="flex items-center gap-2">
                    <span className="w-12 shrink-0 text-[10px] text-ink-dim">文字 {i + 1}</span>
                    <input
                      value={t}
                      onChange={(e) =>
                        setTextDrafts((arr) => arr.map((v, k) => (k === i ? e.target.value : v)))
                      }
                      className="h-7 w-full rounded-md border border-panel-3 bg-panel px-2 text-[12px] text-ink outline-none focus:border-accent"
                    />
                  </label>
                ))}
                <label className="flex items-center gap-2">
                  <span className="w-12 shrink-0 text-[10px] text-ink-dim">图注</span>
                  <input
                    value={captionDraft}
                    onChange={(e) => setCaptionDraft(e.target.value)}
                    className="h-7 w-full rounded-md border border-panel-3 bg-panel px-2 text-[12px] text-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="flex items-center gap-2" title="导出时始终随行的小字：客户端剥掉 SVG，读者也能读到内容">
                  <span className="w-12 shrink-0 text-[10px] text-ink-dim">静态版</span>
                  <input
                    value={stillDraft}
                    onChange={(e) => setStillDraft(e.target.value)}
                    className="h-7 w-full rounded-md border border-panel-3 bg-panel px-2 text-[12px] text-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
            ) : (
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                spellCheck={false}
                className="h-56 w-full resize-y rounded-md border border-panel-3 bg-panel p-2 font-mono text-[11px] leading-relaxed text-ink outline-none focus:border-accent"
              />
            )}
            <div className="mt-1.5 flex items-center gap-2">
              <p className={`flex-1 text-[11px] ${editError ? 'text-st-bad' : 'text-st-done'}`}>
                {editError ?? '校验通过'}
              </p>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-md px-2 py-1 text-[11px] text-ink-dim hover:bg-panel-3"
              >
                取消
              </button>
              <button
                type="button"
                onClick={save}
                disabled={!canSave}
                className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-semibold text-white hover:brightness-110 disabled:opacity-40"
              >
                保存
              </button>
            </div>
          </div>
        ) : svg ? (
          <div contentEditable={false} dangerouslySetInnerHTML={{ __html: svg }} />
        ) : (
          <div contentEditable={false} className="px-3 py-2.5">
            <p className="mb-1 flex items-center gap-1 text-[11px] text-st-bad">
              <Icon name="warn" size={12} />
              未过校验，导出时只显示静态文字
            </p>
            <p className="text-[11px] text-ink-dim">{error}</p>
          </div>
        )}
        {!editing && (attrs.caption || attrs.still) && (
          <div contentEditable={false} className="border-t border-panel-3 px-3 py-1.5">
            {attrs.caption && <p className="text-[11px] text-ink-dim">{attrs.caption}</p>}
            {attrs.still && <p className="text-[11px] text-ink-dim">{attrs.still}</p>}
          </div>
        )}
      </div>
    </NodeViewWrapper>
  )
}

export const MotionBlock = Node.create({
  name: 'motion',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      body: { default: '' },
      viewBox: { default: '0 0 480 190' },
      still: { default: '' },
      caption: { default: '' },
      height: { default: null }
    }
  },

  addStorage(): MotionStorage {
    const listeners = new Set<() => void>()
    const storage: MotionStorage = {
      palette: motionPaletteFor(),
      setPalette: (p) => {
        storage.palette = p
        listeners.forEach((cb) => cb())
      },
      subscribe: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      }
    }
    return storage
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-motion]',
        getAttrs: (el) => {
          try {
            return JSON.parse((el as HTMLElement).dataset.motionAttrs ?? '') as Record<string, unknown>
          } catch {
            return false
          }
        }
      }
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', { 'data-motion': '', 'data-motion-attrs': JSON.stringify(HTMLAttributes) }]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MotionView)
  }
})