import { describe, expect, it } from 'vitest'
import { hasImageInput, modelCapability, shouldAttemptNativeTools } from '../modelCatalog'

const openai = 'https://api.openai.com/v1'
const anthropic = 'https://api.anthropic.com/v1'
const gateway = 'https://gateway.example.com/v1'

describe('主流模型能力目录', () => {
  it('GPT-5.4/5.5 与 mini 分档，视觉和原生工具可用', () => {
    const full = modelCapability({ baseUrl: openai }, 'gpt-5.5')
    const mini = modelCapability({ baseUrl: openai }, 'gpt-5.4-mini')
    expect(full.contextWindow).toBe(1_000_000)
    expect(full.maxOutput).toBe(128_000)
    expect(full.reasoning?.openaiParam).toBe('reasoning_effort')
    expect(full.supportsTools).toBe(true)
    expect(hasImageInput(full)).toBe(true)
    expect(mini.contextWindow).toBe(400_000)
  })

  it('GPT-4.1 / 4o / o 系不再落入未知的 16384 输出回退', () => {
    expect(modelCapability({ baseUrl: openai }, 'gpt-4.1').maxOutput).toBe(32_768)
    expect(modelCapability({ baseUrl: openai }, 'gpt-4o-mini').contextWindow).toBe(128_000)
    expect(modelCapability({ baseUrl: openai }, 'o3').maxOutput).toBe(100_000)
  })

  it('Claude 新模型分档；adaptive-only 的 Opus 4.7 不误报 extended thinking', () => {
    const sonnet = modelCapability({ baseUrl: anthropic }, 'claude-sonnet-4-6')
    const opus = modelCapability({ baseUrl: anthropic }, 'claude-opus-4-7')
    expect(sonnet.contextWindow).toBe(1_000_000)
    expect(sonnet.maxOutput).toBe(64_000)
    expect(sonnet.reasoning).toBeDefined()
    expect(opus.contextWindow).toBe(1_000_000)
    expect(opus.maxOutput).toBe(128_000)
    expect(opus.reasoning).toBeUndefined()
    expect(modelCapability({ baseUrl: anthropic }, 'claude-3-5-sonnet-20241022').maxOutput).toBe(8192)
  })

  it('Gemini 文本模型获得窗口、输出、视觉和工具声明', () => {
    const pro = modelCapability({ baseUrl: gateway }, 'gemini-2.5-pro')
    const flash = modelCapability({ baseUrl: gateway }, 'gemini-2.0-flash')
    expect(pro.contextWindow).toBe(1_000_000)
    expect(pro.maxOutput).toBe(65_536)
    expect(pro.supportsTools).toBe(true)
    expect(hasImageInput(pro)).toBe(true)
    expect(flash.maxOutput).toBe(8192)
  })

  it('第三方 OpenAI 网关保留窗口但不强发官方 reasoning_effort', () => {
    const cap = modelCapability({ baseUrl: gateway }, 'gpt-5.5')
    expect(cap.contextWindow).toBe(1_000_000)
    expect(cap.maxOutput).toBe(128_000)
    expect(cap.reasoning).toBeUndefined()
  })

  it('工具声明三态：false 直接文本协议，true 与未知都允许原生探测', () => {
    expect(shouldAttemptNativeTools({ supportsTools: false })).toBe(false)
    expect(shouldAttemptNativeTools({ supportsTools: true })).toBe(true)
    expect(shouldAttemptNativeTools({})).toBe(true)
  })

  it('第三方 Claude 按实际协议决定是否开放 extended thinking', () => {
    const native = modelCapability({ baseUrl: gateway, api: 'anthropic-messages' }, 'claude-sonnet-4-5')
    const openaiCompat = modelCapability({ baseUrl: gateway, api: 'openai-chat-completions' }, 'claude-sonnet-4-5')
    expect(native.reasoning).toBeDefined()
    expect(openaiCompat.reasoning).toBeUndefined()
    expect(openaiCompat.contextWindow).toBe(200_000)
  })
})

describe('模型能力手动覆盖', () => {
  it('目录外模型获得窗口、输出、读图与文本工具能力', () => {
    const cap = modelCapability(
      {
        baseUrl: gateway,
        modelCapabilities: { 'future-model': { contextWindow: 262_144, maxOutput: 32_768, vision: true, supportsTools: false } }
      },
      'future-model'
    )
    expect(cap.contextWindow).toBe(262_144)
    expect(cap.maxOutput).toBe(32_768)
    expect(hasImageInput(cap)).toBe(true)
    expect(shouldAttemptNativeTools(cap)).toBe(false)
  })

  it('已知模型只覆盖指定字段，其余目录声明保留', () => {
    const cap = modelCapability(
      { baseUrl: openai, modelCapabilities: { 'gpt-5.5': { maxOutput: 32_768, vision: false } } },
      'gpt-5.5'
    )
    expect(cap.contextWindow).toBe(1_000_000)
    expect(cap.maxOutput).toBe(32_768)
    expect(cap.reasoning?.openaiParam).toBe('reasoning_effort')
    expect(cap.supportsTools).toBe(true)
    expect(hasImageInput(cap)).toBe(false)
  })

  it('覆盖按模型隔离，非法 token 值不生效', () => {
    const provider = {
      baseUrl: gateway,
      modelCapabilities: { 'model-a': { contextWindow: 100, maxOutput: Number.NaN, vision: true } }
    }
    expect(modelCapability(provider, 'model-a').contextWindow).toBeUndefined()
    expect(modelCapability(provider, 'model-a').maxOutput).toBeUndefined()
    expect(modelCapability(provider, 'model-b').inputModalities).toBeUndefined()
  })
})
