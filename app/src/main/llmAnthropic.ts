import { net } from 'electron'
import type { ChatMessage, ChatStartOptions, LlmTestResult, ProviderConfig } from '@shared/types'
import { modelCapability } from '@shared/modelCatalog'
import { parseAnthropicStreamLine } from '@shared/llmText'
import { broadcast } from './ipc'
import { apiUserAgent, friendlyHttpError } from './apiUa'

/**
 * Anthropic Messages 兼容适配（商汤等双协议供应商）：
 * 把应用内部的 OpenAI 形状消息映射为 /v1/messages 请求，把 Anthropic SSE 归一回
 * llm:stream / llm:done 相同事件，渲染层不感知协议差异。
 * 端点 = baseUrl + '/messages'（baseUrl 统一带 /v1，避免 /v1/v1/messages 叠加 404）
 * 网络用 net.fetch（走系统代理），与 llm.ts 同理
 */

const ANTHROPIC_VERSION = '2023-06-01'
/** 商汤兼容网关的 thinking 预算上限 1024；官方 Anthropic 按用户档位给足推理空间 */
const GATEWAY_THINKING_BUDGET = 1024

function isOfficialAnthropic(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === 'api.anthropic.com'
  } catch {
    return false
  }
}

function officialThinkingBudget(thinking: ChatStartOptions['thinking']): number {
  if (thinking === 'minimal') return 1024
  if (thinking === 'low') return 2048
  if (thinking === 'high') return 8192
  if (thinking === 'xhigh' || thinking === 'max') return 16_384
  return 4096
}

function messagesUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '') + '/messages'
}

/** 商汤等兼容网关对 x-api-key / Bearer 均接受，双发以覆盖两种实现；
 * UA 覆盖为纯 ASCII（中文 UA 会被 gRPC 网关 500，见 apiUa.ts） */
function authHeaders(apiKey: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': ANTHROPIC_VERSION,
    'User-Agent': apiUserAgent()
  }
  if (apiKey) {
    h['x-api-key'] = apiKey
    h.Authorization = `Bearer ${apiKey}`
  }
  return h
}

/** dataURL → { media_type, data }；非 dataURL（http 直链）返回 null，Anthropic 协议仅接受 base64 */
function parseDataUrl(url: string): { mediaType: string; data: string } | null {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(url)
  return m ? { mediaType: m[1], data: m[2] } : null
}

function textOfContent(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content
  return content
    .map((p) => (p.type === 'text' ? p.text : ''))
    .filter(Boolean)
    .join('\n')
}

/** OpenAI 形状消息 → Anthropic 请求体：
 * system 提字段；连续 tool 消息合并为同一条 user 的 tool_result 列表；连续同角色消息合并以满足交替约束；
 * 开启 extended thinking 时，带回带 signature 的思考块（必须在 text/tool_use 之前）。 */
export function toAnthropicBody(
  provider: ProviderConfig,
  messages: ChatMessage[],
  options?: ChatStartOptions & { stream: boolean }
): Record<string, unknown> {
  const cap = modelCapability(provider, provider.textModel)
  const official = isOfficialAnthropic(provider.baseUrl)
  const requestedThinking = options?.thinking
  const thinkingWanted =
    requestedThinking === undefined || requestedThinking === null
      ? (cap.reasoning?.defaultOn ?? false)
      : requestedThinking !== false && requestedThinking !== 'none'
  // 目录明确不支持 extended thinking 的旧 Claude / adaptive-only Claude 禁止残留档位误发；
  // 目录外官方新型号仍允许用户显式探测，默认不擅自开启。
  const knownWithoutThinking = cap.contextWindow !== undefined && !cap.reasoning
  const thinkingParamAllowed =
    !knownWithoutThinking && (Boolean(cap.reasoning) || (official && requestedThinking !== undefined && requestedThinking !== null))
  const thinkingBudget = official ? officialThinkingBudget(requestedThinking) : GATEWAY_THINKING_BUDGET
  const maxOut = cap.maxOutput ?? (official ? 16_384 : 8192)

  const systemParts: string[] = []
  const out: { role: 'user' | 'assistant'; content: Record<string, unknown>[] }[] = []
  const pushBlocks = (role: 'user' | 'assistant', blocks: Record<string, unknown>[]): void => {
    if (!blocks.length) return
    const last = out[out.length - 1]
    if (last?.role === role) last.content.push(...blocks)
    else out.push({ role, content: blocks })
  }

  for (const msg of messages) {
    if (msg.role === 'system') {
      const t = textOfContent(msg.content)
      if (t) systemParts.push(t)
      continue
    }
    if (msg.role === 'tool') {
      pushBlocks('user', [{ type: 'tool_result', tool_use_id: msg.tool_call_id ?? '', content: textOfContent(msg.content) }])
      continue
    }
    const blocks: Record<string, unknown>[] = []
    if (msg.role === 'assistant' && thinkingWanted && thinkingParamAllowed) {
      for (const block of msg.thinkingBlocks ?? []) {
        if (block.signature) blocks.push({ type: 'thinking', thinking: block.thinking, signature: block.signature })
      }
    }
    if (typeof msg.content === 'string') {
      if (msg.content) blocks.push({ type: 'text', text: msg.content })
    } else {
      for (const part of msg.content) {
        if (part.type === 'text') {
          if (part.text) blocks.push({ type: 'text', text: part.text })
        } else {
          const img = parseDataUrl(part.image_url.url)
          if (img) blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })
        }
      }
    }
    // assistant 历史里的工具调用 → tool_use 块；无签名的 reasoning 文本不能伪造 thinking 块
    for (const tc of msg.tool_calls ?? []) {
      let input: unknown = {}
      try {
        input = JSON.parse(tc.function.arguments || '{}')
      } catch {
        input = {}
      }
      blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input })
    }
    pushBlocks(msg.role === 'assistant' ? 'assistant' : 'user', blocks)
  }

  return {
    model: provider.textModel,
    ...(systemParts.length ? { system: systemParts.join('\n\n') } : {}),
    messages: out,
    max_tokens: Math.max(maxOut, thinkingParamAllowed && thinkingWanted ? thinkingBudget + 2048 : 2048),
    stream: options?.stream ?? false,
    ...(thinkingParamAllowed
      ? { thinking: thinkingWanted ? { type: 'enabled', budget_tokens: thinkingBudget } : { type: 'disabled' } }
      : {}),
    ...(options?.tools?.length
      ? { tools: options.tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })) }
      : {})
  }
}

/** 试连：发一条最小 messages 请求 */
export async function anthropicTestProvider(provider: ProviderConfig): Promise<LlmTestResult> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30_000)
  try {
    const res = await net.fetch(messagesUrl(provider.baseUrl), {
      method: 'POST',
      headers: authHeaders(provider.apiKey),
      body: JSON.stringify({
        model: provider.textModel,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'ping，请仅回复 pong' }] }],
        max_tokens: 8
      }),
      signal: ctrl.signal
    })
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300)
      return { ok: false, message: friendlyHttpError(res.status, text) }
    }
    const json = (await res.json()) as { content?: { type: string; text?: string }[] }
    const reply = (json.content ?? [])
      .map((b) => (b.type === 'text' ? b.text ?? '' : ''))
      .join('')
      .slice(0, 40)
    return { ok: true, message: `连接成功，模型 ${provider.textModel} 已响应（${reply}）` }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, message: ctrl.signal.aborted ? '连接超时（30s）' : msg }
  } finally {
    clearTimeout(timer)
  }
}

/** 非流式对话：拼接 text 块。signal 可外部中止（如上下文摘要随对话「停止」一起取消） */
export async function anthropicChatComplete(
  provider: ProviderConfig,
  messages: ChatMessage[],
  timeoutMs = 300_000,
  signal?: AbortSignal,
  thinking?: boolean
): Promise<string> {
  const res = await net.fetch(messagesUrl(provider.baseUrl), {
    method: 'POST',
    headers: authHeaders(provider.apiKey),
    body: JSON.stringify(toAnthropicBody(provider, messages, { stream: false, thinking })),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  })
  if (!res.ok) throw new Error(friendlyHttpError(res.status, (await res.text()).slice(0, 300)))
  const json = (await res.json()) as { content?: { type: string; text?: string }[] }
  const reply = (json.content ?? []).map((b) => (b.type === 'text' ? b.text ?? '' : '')).join('')
  if (!reply.trim()) throw new Error('模型返回了空回复')
  return reply
}

interface ToolAccEntry {
  id: string
  name: string
  arguments: string
}

/** 发起流式对话（由 llm.ts 持有 AbortController 并注册 activeRequests） */
export async function anthropicChatStart(ctx: {
  requestId: string
  provider: ProviderConfig
  messages: ChatMessage[]
  options?: ChatStartOptions
  signal: AbortSignal
}): Promise<void> {
  const { requestId, provider, messages, options, signal } = ctx
  try {
    const init: RequestInit = {
      method: 'POST',
      headers: authHeaders(provider.apiKey),
      body: JSON.stringify(toAnthropicBody(provider, messages, { stream: true, thinking: options?.thinking, tools: options?.tools })),
      signal
    }
    let res = await net.fetch(messagesUrl(provider.baseUrl), init)
    if (res.status === 429) {
      // 限流：静默等 4 秒重试一次（429 的请求未被服务端执行，重试不重复计费）
      await new Promise((r) => setTimeout(r, 4000))
      res = await net.fetch(messagesUrl(provider.baseUrl), init)
    }
    if (!res.ok || !res.body) {
      const text = (await res.text()).slice(0, 300)
      broadcast('llm:done', { requestId, error: friendlyHttpError(res.status, text) })
      return
    }

    const decoder = new TextDecoder()
    let buffer = ''
    const tools = new Map<number, ToolAccEntry>()
    const thinking = new Map<number, { thinking: string; signature: string }>()
    let errored = false
    // 空流哨兵：网关限流时实测会回 HTTP 200 + 零事件的 SSE（kimi-k3 限流场景），若不拦
    // 就是无报错的空回复。事件归一在 shared/parseAnthropicStreamLine——非 null 且非 error
    // 的事件本身就是「流里有内容」的证据
    let sawStreamContent = false
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const raw of lines) {
        const ev = parseAnthropicStreamLine(raw)
        if (!ev) continue
        if (ev.kind === 'error') {
          errored = true
          broadcast('llm:done', { requestId, error: ev.message })
          return
        }
        sawStreamContent = true
        if (ev.kind === 'text') broadcast('llm:stream', { requestId, delta: ev.text })
        else if (ev.kind === 'thinking') {
          broadcast('llm:stream', { requestId, delta: '', reasoning: ev.text })
          const block = thinking.get(ev.index) ?? { thinking: '', signature: '' }
          block.thinking += ev.text
          thinking.set(ev.index, block)
        } else if (ev.kind === 'thinking-signature') {
          const block = thinking.get(ev.index) ?? { thinking: '', signature: '' }
          block.signature += ev.signature
          thinking.set(ev.index, block)
        } else if (ev.kind === 'tool-start') tools.set(ev.index, { id: ev.id, name: ev.name, arguments: '' })
        else if (ev.kind === 'tool-json') {
          const t = tools.get(ev.index)
          if (t) t.arguments += ev.fragment
        }
      }
    }
    if (errored) return
    if (!sawStreamContent) {
      broadcast('llm:done', {
        requestId,
        error:
          '模型返回了空流（HTTP 200 但没有任何内容事件）——常见于供应商限流或网关异常，可稍后重试、换一个模型或换供应商'
      })
      return
    }
    const list = [...tools.values()]
    const thinkingBlocks = [...thinking.values()].filter((b) => b.signature)
    broadcast('llm:done', {
      requestId,
      toolCalls: list.length
        ? list.map((t, i) => ({ id: t.id || `call_${i}`, name: t.name, arguments: t.arguments || '{}' }))
        : undefined,
      ...(thinkingBlocks.length ? { thinkingBlocks } : {})
    })
  } catch (err) {
    if (signal.aborted) {
      broadcast('llm:done', { requestId, error: '已中止' })
    } else {
      broadcast('llm:done', { requestId, error: err instanceof Error ? err.message : String(err) })
    }
  }
}
