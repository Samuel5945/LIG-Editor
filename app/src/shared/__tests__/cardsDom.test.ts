// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cardHtml, type CardItem } from '../cards'

const card = (over: Partial<CardItem>): CardItem => ({
  tag: '',
  title: '推广就四件事',
  body: '定位决定你是谁、给谁看\n平台决定内容形态',
  bgPrompt: '',
  bgImage: '',
  png: '',
  fontScale: 100,
  ...over
})

const mount = (html: string): void => {
  document.open()
  document.write(html)
  document.close()
}

describe('卡片字体栈在内联 style 中真实生效', () => {
  it('金句正文与引号保留声明的 serif 字体和字号', () => {
    mount(cardHtml(card({ kind: 'quote' }), { format: 'wechat', index: 8, total: 9, bgSrc: '' }))
    const stage = document.querySelector('[data-kind="quote"]')!
    const quote = stage.querySelector('div[style*="opacity: .72"]') as HTMLDivElement
    const body = stage.querySelector('p') as HTMLParagraphElement
    const pageNo = stage.querySelector('span') as HTMLSpanElement
    expect(quote.style.fontSize).toBe('150px')
    expect(quote.style.fontFamily).toContain('Noto Serif SC')
    expect(body.style.fontSize).toBe('56px')
    expect(body.style.lineHeight).toBe('1.75')
    expect(body.style.fontFamily).toContain('Noto Serif SC')
    expect(pageNo.style.fontSize).toBe('30px')
  })

  it('数据卡核心数字与普通卡页码的 font-size 不再被引号截断', () => {
    mount(cardHtml(card({ kind: 'data', body: '68%\n2026 年样本' }), { format: 'wechat', index: 1, total: 3, bgSrc: '' }))
    const metric = document.querySelector('[data-kind="data"] p') as HTMLParagraphElement
    expect(metric.style.fontSize).toBe('88px')
    expect(metric.style.fontFamily).toContain('Georgia')

    mount(cardHtml(card({}), { format: 'wechat', index: 1, total: 3, bgSrc: '' }))
    const pageNo = document.querySelector('[data-kind="standard"] span') as HTMLSpanElement
    expect(pageNo.style.fontSize).toBe('34px')
  })
})
