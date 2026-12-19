// @vitest-environment jsdom
/**
 * 输入区「＋」菜单（ChatAddMenu）行为契约：
 * 1. 点＋展开浮层，列出附件 / 挂载目录 / 调用 Skill / 联网搜索 / 工程上下文；
 * 2. 附件、挂载目录点击后收起并回调父级；
 * 3. 调用 Skill 进二级列表（读 skill:list，隐藏禁用条目），点选读 skill:read 后回调会话 Skill；
 * 4. 联网 / 上下文开关回调；没有打开工程时点上下文只提示、不回调。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { createElement as h } from 'react'
import { ChatAddMenu } from '../components/ChatAddMenu'
import { installApiStub, installDomShims, type ApiStub } from './helpers/ipcStub'

afterEach(cleanup)

let api: ApiStub
beforeEach(() => {
  installDomShims()
  api = installApiStub()
})

const props = (over: Partial<Parameters<typeof ChatAddMenu>[0]> = {}): Parameters<typeof ChatAddMenu>[0] => ({
  onAttach: vi.fn(),
  onMountFolder: vi.fn(),
  webOn: false,
  onToggleWeb: vi.fn(),
  ctxOn: false,
  ctxAvailable: true,
  onToggleCtx: vi.fn(),
  activeSkillName: null,
  onSkillChange: vi.fn(),
  onToast: vi.fn(),
  ...over
})

describe('ChatAddMenu 输入区＋菜单', () => {
  it('点＋展开五项；点附件收起并触发选择文件', () => {
    const p = props()
    render(h(ChatAddMenu, p))
    expect(screen.queryByText('附件（图片 / 文档）')).toBeNull()
    fireEvent.click(screen.getByLabelText(/^添加/))
    expect(screen.getByText('附件（图片 / 文档）')).toBeTruthy()
    expect(screen.getByText('挂载本地文件夹')).toBeTruthy()
    expect(screen.getByText('调用 Skill')).toBeTruthy()
    expect(screen.getByText('联网搜索')).toBeTruthy()
    expect(screen.getByText('工程上下文')).toBeTruthy()
    fireEvent.click(screen.getByText('附件（图片 / 文档）'))
    expect(p.onAttach).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('附件（图片 / 文档）')).toBeNull()
  })

  it('浮层面板必须是 fixed 定位（否则 left/bottom 失效、面板落到 body 末尾且被全屏遮罩挡住点击）', () => {
    render(h(ChatAddMenu, props()))
    fireEvent.click(screen.getByLabelText(/^添加/))
    const item = screen.getByText('附件（图片 / 文档）')
    const panel = item.closest('div[class*="shadow"]') as HTMLElement
    expect(panel).toBeTruthy()
    expect(panel.className).toContain('fixed')
    expect(panel.className).toContain('z-50')
  })

  it('挂载本地文件夹点击后收起并回调', () => {
    const p = props()
    render(h(ChatAddMenu, p))
    fireEvent.click(screen.getByLabelText(/^添加/))
    fireEvent.click(screen.getByText('挂载本地文件夹'))
    expect(p.onMountFolder).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('挂载本地文件夹')).toBeNull()
  })

  it('调用 Skill：二级列表读 skill:list（隐藏禁用项），点选读 skill:read 并回调', async () => {
    api.on('skill:list', () => [
      { name: 'xhs-style', description: '小红书风格', dir: '', enabled: true },
      { name: 'disabled-one', description: '已禁用', dir: '', enabled: false }
    ])
    api.on('skill:read', () => '# SKILL 正文')
    const p = props()
    render(h(ChatAddMenu, p))
    fireEvent.click(screen.getByLabelText(/^添加/))
    fireEvent.click(screen.getByText('调用 Skill'))
    expect(await screen.findByText('xhs-style')).toBeTruthy()
    expect(screen.queryByText('disabled-one')).toBeNull()
    expect(screen.getByText('不使用 Skill')).toBeTruthy()
    fireEvent.click(screen.getByText('xhs-style'))
    await waitFor(() => expect(p.onSkillChange).toHaveBeenCalledWith({ name: 'xhs-style', content: '# SKILL 正文' }))
    expect(p.onToast).toHaveBeenCalledWith('已调用 Skill：xhs-style')
  })

  it('联网 / 上下文右侧以开关样式展示并反映当前状态', () => {
    render(h(ChatAddMenu, props({ webOn: true, ctxOn: false })))
    fireEvent.click(screen.getByLabelText(/^添加/))
    const switches = screen.getAllByRole('switch')
    expect(switches).toHaveLength(2)
    expect(switches[0].getAttribute('aria-checked')).toBe('true')
    expect(switches[1].getAttribute('aria-checked')).toBe('false')
  })

  it('联网与上下文开关回调；无工程时点上下文只提示', () => {
    const p = props({ ctxAvailable: false })
    render(h(ChatAddMenu, p))
    fireEvent.click(screen.getByLabelText(/^添加/))
    fireEvent.click(screen.getByText('联网搜索'))
    expect(p.onToggleWeb).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('工程上下文'))
    expect(p.onToggleCtx).not.toHaveBeenCalled()
    expect(p.onToast).toHaveBeenCalledWith('先打开一个工程，才能附带工程上下文')
  })
})