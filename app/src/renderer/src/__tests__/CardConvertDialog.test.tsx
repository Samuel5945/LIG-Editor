// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement as h } from 'react'
import CardConvertDialog from '../components/CardConvertDialog'
import type { CardItem } from '@shared/cards'

afterEach(cleanup)

const cards: CardItem[] = [
  { tag: '实测', title: '这组图讲什么', body: '文章副标题', bgPrompt: '', bgImage: '', png: '' },
  { kind: 'steps', title: '先做什么', body: '**第一步**\n第二步', bgPrompt: '', bgImage: '', png: '' },
  { kind: 'data', title: '关键数字', body: '68%\n2026 年样本', bgPrompt: '', bgImage: '', png: '' }
]

const props = (over: Partial<Parameters<typeof CardConvertDialog>[0]> = {}): Parameters<typeof CardConvertDialog>[0] => ({
  format: 'wechat',
  cards,
  hasExisting: false,
  busy: false,
  onCancel: vi.fn(),
  onConfirm: vi.fn(),
  ...over
})

describe('文章转贴图结构预览', () => {
  it('展示张数、卡型与正文；强调标记不混入预览文字', () => {
    render(h(CardConvertDialog, props()))
    expect(screen.getByRole('dialog', { name: '贴图结构预览' })).toBeTruthy()
    expect(screen.getByText(/共 3 张/)).toBeTruthy()
    expect(screen.getByText('步骤卡')).toBeTruthy()
    expect(screen.getByText('数据卡')).toBeTruthy()
    expect(screen.getByText(/第一步/)).toBeTruthy()
    expect(screen.queryByText(/\*\*第一步/)).toBeNull()
  })

  it('取消只关闭预览，确认才回调应用；已有卡组时明确提示先存档', () => {
    const p = props({ hasExisting: true })
    render(h(CardConvertDialog, p))
    expect(screen.getByText(/现有卡组会先存档/)).toBeTruthy()
    fireEvent.click(screen.getByText('返回修改文章'))
    expect(p.onCancel).toHaveBeenCalledTimes(1)
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('应用并渲染 3 张'))
    expect(p.onConfirm).toHaveBeenCalledTimes(1)
  })

  it('写入进行中禁止取消、确认和 Esc 关闭', () => {
    const p = props({ busy: true })
    render(h(CardConvertDialog, p))
    expect((screen.getByText('正在写入…') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByText('返回修改文章') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(p.onCancel).not.toHaveBeenCalled()
  })
})
