// @vitest-environment jsdom
/** 文档附件全文输入：不再在素材层写死 20000 字，窗口适配统一交给主进程。 */
import { describe, expect, it } from 'vitest'
import { extractFileText } from '../copilot/material'

describe('extractFileText · 长文档附件', () => {
  it('txt / md 超过旧 20000 字上限仍保留尾部', async () => {
    const text = '素材'.repeat(12_000) + '\n尾部关键信息'
    const result = await extractFileText(new File([text], 'long.txt', { type: 'text/plain' }))
    expect(result).toContain('尾部关键信息')
    expect(result).not.toContain('素材过长已截断')
  })
})
