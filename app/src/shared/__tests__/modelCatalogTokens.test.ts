/**
 * 上下文预算与模型身份：
 * - 中文按字、ASCII 按约 4 字符/token，避免英文/代码被旧估算高估约 2.5 倍；
 * - tool_calls.arguments 与图片必须计入消息预算（长文常藏在工具参数里）；
 * - 原生工具记账使用当前生效的供应商 baseUrl + textModel。
 */
import { describe, expect, it } from 'vitest'
import { estimateMessageTokens, estimateTokens, modelRequestKey } from '../modelCatalog'
import type { ChatMessage } from '../types'

describe('模型上下文预算', () => {
  it('区分 CJK 与 ASCII：中文按字，英文/代码约 4 字符一 token', () => {
    expect(estimateTokens('你好，世界')).toBe(5)
    expect(estimateTokens('abcdefgh')).toBe(2)
    expect(estimateTokens('const value = 1234')).toBe(5)
  })

  it('把 tool_calls 的参数计入消息预算', () => {
    const textOnly = estimateMessageTokens({ content: '' })
    const withCall = estimateMessageTokens({
      content: '',
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'write_article', arguments: 'x'.repeat(4000) } }
      ]
    })
    expect(withCall - textOnly).toBeGreaterThanOrEqual(1000)
  })

  it('多模态图片有保守预算，不再按零 token 处理', () => {
    const message: ChatMessage = {
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }
      ]
    }
    expect(estimateMessageTokens(message)).toBeGreaterThanOrEqual(1024)
  })
})

describe('当前生效模型身份', () => {
  it('使用实际生效供应商与模型，而不是全局默认', () => {
    expect(modelRequestKey({ baseUrl: 'https://session.example/v1', textModel: 'session-model' })).toBe(
      'https://session.example/v1|session-model'
    )
    expect(modelRequestKey(null)).toBe('unknown')
  })
})
