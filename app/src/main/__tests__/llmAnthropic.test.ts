/** Anthropic 适配：并行 tool_result 合并、签名 thinking 回传、官方/网关预算与关闭档。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ProviderConfig } from '@shared/types'

const broadcastMock = vi.fn()
const fetchMock = vi.fn()
vi.mock('../ipc', () => ({ broadcast: (...args: unknown[]) => broadcastMock(...args) }))
vi.mock('electron', () => ({
  net: { fetch: (...args: unknown[]) => fetchMock(...args) },
  app: new Proxy({}, { get: (_t, k) => (k === 'getPath' ? () => '/tmp' : () => ({})) })
}))

import { anthropicChatStart, toAnthropicBody } from '../llmAnthropic'

const provider = (baseUrl: string, textModel = 'claude-test'): ProviderConfig =>
  ({ id: 'p', name: '测试', baseUrl, apiKey: 'k', textModel, imageModel: '', imageApi: 'openai-images', api: 'anthropic-messages' }) as ProviderConfig

interface Body {
  max_tokens: number
  thinking?: { type: string; budget_tokens?: number }
  messages: { role: string; content: Record<string, unknown>[] }[]
}
const bodyOf = (p: ProviderConfig, messages: ChatMessage[], thinking?: false | 'none' | 'high' | 'max' | true): Body =>
  toAnthropicBody(p, messages, { stream: true, thinking }) as unknown as Body

describe('toAnthropicBody · 消息与工具结果', () => {
  it('同一 assistant 的多个工具结果合并进一条 user，而不是连续多条 user', () => {
    const body = bodyOf(provider('https://token.sensenova.cn/v1', 'deepseek-v4-flash'), [
      { role: 'user', content: '读两个文件' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'a', type: 'function', function: { name: 'read_article', arguments: '{}' } },
          { id: 'b', type: 'function', function: { name: 'read_article', arguments: '{}' } }
        ]
      },
      { role: 'tool', tool_call_id: 'a', content: '结果 A' },
      { role: 'tool', tool_call_id: 'b', content: '结果 B' }
    ])
    expect(body.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(body.messages[2].content.map((b) => b.tool_use_id)).toEqual(['a', 'b'])
  })

  it('开启思考时签名块在 text/tool_use 前回传；关闭时不回传', () => {
    const p = provider('https://api.anthropic.com/v1')
    const messages: ChatMessage[] = [
      { role: 'user', content: '继续' },
      {
        role: 'assistant',
        content: '先读取',
        reasoning: '只有文本不算签名块',
        thinkingBlocks: [{ thinking: '完整思考', signature: 'sig_1' }],
        tool_calls: [{ id: 'a', type: 'function', function: { name: 'read_article', arguments: '{}' } }]
      }
    ]
    const enabled = bodyOf(p, messages, true)
    expect(enabled.messages[1].content[0]).toEqual({ type: 'thinking', thinking: '完整思考', signature: 'sig_1' })
    expect(enabled.messages[1].content.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_use'])

    const disabled = bodyOf(p, messages, false)
    expect(disabled.messages[1].content.map((b) => b.type)).toEqual(['text', 'tool_use'])
    expect(disabled.thinking).toEqual({ type: 'disabled' })
  })
})

describe('toAnthropicBody · 思考预算与输出上限', () => {
  it('兼容网关保持 1024；false 与 none 都显式关闭', () => {
    const p = provider('https://token.sensenova.cn/v1', 'deepseek-v4-flash')
    expect(bodyOf(p, [{ role: 'user', content: 'hi' }]).thinking).toEqual({ type: 'enabled', budget_tokens: 1024 })
    expect(bodyOf(p, [{ role: 'user', content: 'hi' }], false).thinking).toEqual({ type: 'disabled' })
    expect(bodyOf(p, [{ role: 'user', content: 'hi' }], 'none').thinking).toEqual({ type: 'disabled' })
  })

  it('目录明确不支持 extended thinking 的 Claude 不接受残留高档位', () => {
    for (const model of ['claude-opus-4-7', 'claude-3-5-sonnet-20241022']) {
      const body = bodyOf(provider('https://api.anthropic.com/v1', model), [{ role: 'user', content: 'hi' }], 'high')
      expect(body.thinking).toBeUndefined()
      expect(body.max_tokens).toBeGreaterThan(4096)
    }
  })

  it('官方目录外模型：high 给 8192 推理预算，未知输出上限提升到 16384', () => {
    const body = bodyOf(provider('https://api.anthropic.com/v1'), [{ role: 'user', content: 'hi' }], 'high')
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 })
    expect(body.max_tokens).toBe(16_384)
  })

  it('最高思考档的 max_tokens 仍严格大于思考预算', () => {
    const body = bodyOf(provider('https://api.anthropic.com/v1'), [{ role: 'user', content: 'hi' }], 'max')
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 16_384 })
    expect(body.max_tokens).toBeGreaterThan(16_384)
  })
})

describe('anthropicChatStart · 签名思考块捕获', () => {
  beforeEach(() => {
    broadcastMock.mockClear()
    fetchMock.mockClear()
  })

  it('thinking_delta + signature_delta 汇总后随 llm:done 返回', async () => {
    const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      body: (async function* () {
        yield enc('data: {"type":"message_start","message":{}}\n')
        yield enc('data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"分析"}}\n')
        yield enc('data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_123"}}\n')
        yield enc('data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_1","name":"read_article"}}\n')
        yield enc('data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n')
        yield enc('data: {"type":"message_stop"}\n')
      })()
    })
    await anthropicChatStart({
      requestId: 'r1',
      provider: provider('https://api.anthropic.com/v1'),
      messages: [{ role: 'user', content: '读取' }],
      options: { thinking: true },
      signal: new AbortController().signal
    })
    const done = broadcastMock.mock.calls.find((c) => c[0] === 'llm:done')?.[1] as {
      thinkingBlocks?: unknown
      toolCalls?: unknown
      error?: string
    }
    expect(done.error).toBeUndefined()
    expect(done.thinkingBlocks).toEqual([{ thinking: '分析', signature: 'sig_123' }])
    expect(done.toolCalls).toEqual([{ id: 'tu_1', name: 'read_article', arguments: '{}' }])
  })
})
