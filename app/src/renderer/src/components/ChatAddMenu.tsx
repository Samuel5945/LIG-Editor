import { useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { SkillInfo } from '@shared/types'
import { Icon } from '../ui/Icon'
import { MenuItem, Popover, PopoverLabel } from '../ui/primitives'
import { popoverStyle, usePopoverAnchor } from '../ui/usePopoverAnchor'

const MENU_WIDTH = 240

/** 菜单行右侧的开关视觉（整行 MenuItem 已是按钮，这里只做非交互样式；点击由行处理） */
function RowSwitch({ on, disabled = false }: { on: boolean; disabled?: boolean }): ReactElement {
  return (
    <span
      role="switch"
      aria-checked={on}
      aria-disabled={disabled}
      className={`pointer-events-none relative inline-block h-[18px] w-[32px] shrink-0 rounded-full transition-colors ${
        disabled ? 'opacity-45' : ''
      } ${on && !disabled ? 'bg-accent' : 'bg-panel-3'}`}
    >
      <span
        className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-[rgb(var(--switch-knob))] shadow-[0_1px_3px_rgba(0,0,0,.25)] transition-all ${
          on && !disabled ? 'right-[2px]' : 'left-[2px]'
        }`}
      />
    </span>
  )
}

/** 会话内调用的 Skill（选中后注入对话系统提示，直到取消或切换） */
export interface CalledSkill {
  name: string
  content: string
}

interface ChatAddMenuProps {
  /** 「添加附件」：由父级弹文件选择框（图片 / txt / md / pdf / html） */
  onAttach: () => void
  /** 「挂载本地文件夹」：由父级弹原生目录选择框 */
  onMountFolder: () => void
  webOn: boolean
  onToggleWeb: () => void
  ctxOn: boolean
  /** 有打开工程才允许开工程上下文 */
  ctxAvailable: boolean
  onToggleCtx: () => void
  activeSkillName: string | null
  onSkillChange: (skill: CalledSkill | null) => void
  onToast: (msg: string) => void
}

/**
 * 输入区左下角「＋」按钮（主流对话形态）：点开浮层统一收口
 * - 添加：附件 / 挂载本地文件夹 / 调用 Skill（二级列表，读 skill:list + skill:read）
 * - 对话选项：联网搜索 / 工程上下文（带当前开关态）
 * 浮层挂 body + fixed 视口坐标（chip-row 裁剪坑见 usePopoverAnchor），向上展开。
 */
export function ChatAddMenu({
  onAttach,
  onMountFolder,
  webOn,
  onToggleWeb,
  ctxOn,
  ctxAvailable,
  onToggleCtx,
  activeSkillName,
  onSkillChange,
  onToast
}: ChatAddMenuProps): ReactElement {
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<'main' | 'skill'>('main')
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const [loadingSkills, setLoadingSkills] = useState(false)
  const [pickingSkill, setPickingSkill] = useState<string | null>(null)
  const { triggerRef, anchor, flip } = usePopoverAnchor(open, MENU_WIDTH)

  const close = (): void => {
    setOpen(false)
    setPanel('main')
  }

  const openSkills = async (): Promise<void> => {
    setPanel('skill')
    if (skills !== null) return
    setLoadingSkills(true)
    try {
      const list = await window.api.invoke('skill:list')
      setSkills(list.filter((s) => s.enabled !== false))
    } catch (err) {
      setSkills([])
      onToast(`读取 Skill 列表失败：${err instanceof Error ? err.message : err}`)
    } finally {
      setLoadingSkills(false)
    }
  }

  const pickSkill = async (s: SkillInfo): Promise<void> => {
    setPickingSkill(s.name)
    try {
      const content = await window.api.invoke('skill:read', s.name)
      onSkillChange({ name: s.name, content })
      onToast(`已调用 Skill：${s.name}`)
      close()
    } catch (err) {
      onToast(`读取 Skill 失败：${err instanceof Error ? err.message : err}`)
    } finally {
      setPickingSkill(null)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="添加（附件 / 挂载目录 / 调用 Skill）"
        title="添加：附件 / 挂载本地文件夹 / 调用 Skill / 联网 / 上下文"
        onClick={() => {
          setOpen((v) => !v)
          setPanel('main')
        }}
        className={`inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md border transition-colors ${
          open ? 'border-accent/40 bg-accent/15 text-accent' : 'border-panel-3 text-ink-dim hover:bg-panel-3 hover:text-ink'
        }`}
      >
        <Icon name="plus" size={14} />
      </button>
      {open &&
        anchor &&
        createPortal(
          <Popover onClose={close} style={{ ...popoverStyle(anchor, flip, 'up'), width: MENU_WIDTH }} className="fixed p-1.5">
            {panel === 'main' ? (
              <>
                <PopoverLabel>添加</PopoverLabel>
                <MenuItem
                  icon="clip"
                  onClick={() => {
                    close()
                    onAttach()
                  }}
                >
                  附件（图片 / 文档）
                </MenuItem>
                <MenuItem
                  icon="folder"
                  onClick={() => {
                    close()
                    onMountFolder()
                  }}
                >
                  挂载本地文件夹
                </MenuItem>
                <MenuItem icon="sparkles" onClick={() => void openSkills()}>
                  <span className="flex items-center justify-between gap-2">
                    <span>调用 Skill</span>
                    <Icon name="chevronRight" size={12} className="opacity-60" />
                  </span>
                </MenuItem>
                <div className="mx-1 my-1 border-t border-panel-3" />
                <PopoverLabel>对话选项</PopoverLabel>
                <MenuItem icon="globe" active={webOn} onClick={onToggleWeb}>
                  <span className="flex items-center justify-between gap-2">
                    <span>联网搜索</span>
                    <RowSwitch on={webOn} />
                  </span>
                </MenuItem>
                <MenuItem
                  icon="book"
                  active={ctxOn && ctxAvailable}
                  onClick={() => {
                    if (!ctxAvailable) {
                      onToast('先打开一个工程，才能附带工程上下文')
                      return
                    }
                    onToggleCtx()
                  }}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className={ctxAvailable ? '' : 'text-ink-dim'}>工程上下文</span>
                    <RowSwitch on={ctxOn && ctxAvailable} disabled={!ctxAvailable} />
                  </span>
                </MenuItem>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setPanel('main')}
                  className="mb-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-ink-dim hover:bg-panel-3 hover:text-ink"
                >
                  <Icon name="chevronLeft" size={12} /> 调用 Skill
                </button>
                <div className="mx-1 mb-1 border-t border-panel-3" />
                <div className="max-h-[260px] overflow-y-auto">
                  {loadingSkills ? (
                    <p className="flex items-center gap-1.5 px-2.5 py-2 text-[11.5px] text-ink-dim">
                      <Icon name="spinner" size={12} className="animate-spin" /> 正在读取 Skill 列表…
                    </p>
                  ) : (skills ?? []).length === 0 ? (
                    <p className="px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-dim">
                      还没有可用的 Skill。打开左侧「Skill 市场」安装，或在对话里让 AI 帮你装。
                    </p>
                  ) : (
                    <>
                      <MenuItem
                        icon="x"
                        active={!activeSkillName}
                        onClick={() => {
                          onSkillChange(null)
                          close()
                        }}
                      >
                        不使用 Skill
                      </MenuItem>
                      {(skills ?? []).map((s) => (
                        <MenuItem
                          key={s.name}
                          icon="package"
                          active={s.name === activeSkillName}
                          title={s.description || s.name}
                          onClick={() => void pickSkill(s)}
                        >
                          {pickingSkill === s.name ? `${s.name}（读取中…）` : s.name}
                        </MenuItem>
                      ))}
                    </>
                  )}
                </div>
                {activeSkillName && (
                  <p className="px-2.5 pb-1 pt-1 text-[10.5px] text-ink-dim">当前调用：{activeSkillName}</p>
                )}
              </>
            )}
          </Popover>,
          document.body
        )}
    </>
  )
}