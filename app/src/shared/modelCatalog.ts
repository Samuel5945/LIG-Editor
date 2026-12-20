/**
 * 模型能力目录：已知供应商模型的静态能力声明（上下文窗口/最大输出/输入模态/思考/生图），
 * 参照 ZCode 对 provider 模型的声明方式。数据来源：ZCode 商汤 provider 配置与其内置模板的
 * qwen 模型规则（contextWindow、inputFormat、reasoningLevel、maxOutputTokens）。
 * 未知模型返回空声明 —— 调用侧按「无能力信息」处理，保持与目录引入前相同的行为。
 */

import type { ChatMessage, ContentPart, ModelInfo, ProviderConfig, ThinkingLevel } from './types'

export interface ModelCapability {
  /** 上下文窗口（tokens） */
  contextWindow?: number
  /** 最大输出 tokens */
  maxOutput?: number
  /** 支持的输入模态；含 'image' = 可读图（vision 输入） */
  inputModalities?: ('text' | 'image')[]
  /** 思考（推理）能力 */
  reasoning?: {
    /** 默认开启思考 */
    defaultOn: boolean
    /**
     * OpenAI 兼容路径的思考控制参数：
     * - 'reasoning_effort'：档位直达，levels 声明该模型接受的档位集（UI 出展开选择菜单）
     * - 'enable_thinking'：true/false 双向可开关（qwen3.5/3.6/3.7 系、qwen-plus/flash、qwen3-vl-plus），纯开关无档位
     * - 'thinking_type'：{thinking:{type:enabled|disabled}} 对象开关，档位降级为开——deepseek/glm/kimi
     *   官方 API 的约定，未知 baseUrl 兜底走这套（这些端点不认 reasoning_effort，硬发会 400）
     * Anthropic 兼容路径统一走 thinking 块，不看此字段
     */
    openaiParam?: 'enable_thinking' | 'reasoning_effort' | 'thinking_type'
    /** 该模型接受的思考档位集（UI 预置菜单）；缺省 = 纯开关无档位。含 'none' = 可显式关闭 */
    levels?: ThinkingLevel[]
  }
  /** 是否支持原生工具调用（function calling / tool use） */
  supportsTools?: boolean
  /** 生图模型（输出图像，不用于文本对话） */
  outputImage?: boolean
}

/** 档位中文标签（选择菜单与思考块标识共用）：对齐主流 Agent 的 reasoning effort 叫法（低/中/高），2026-11-02 起 */
export const THINKING_LEVEL_LABEL: Record<ThinkingLevel, string> = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大'
}

/** 商汤 token 网关实测档位集（2026-10-25 probe：effort=none 真关闭 reasoning 归零；
 *  非法值 400 报文直接回显完整词汇表，kimi-k3 同一套）。qwen3.8（阿里百炼）只认 low/medium/high */
const EFFORT_LEVELS_FULL: ThinkingLevel[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_LEVELS_QWEN: ThinkingLevel[] = ['low', 'medium', 'high']

interface CatalogEntry {
  /** 模型 id 匹配（允许带日期/版本后缀，如 qwen3.7-max-2026-06-08） */
  match: RegExp
  cap: ModelCapability
}

const SENSENOVA_MODELS: CatalogEntry[] = [
  // deepseek 系按 v4 家族声明上下文/思考（实测列表含 deepseek-flash / deepseek-v4-flash / deepseek-v4-pro / deepseek-v4.1-flash）。
  // 商汤 token 网关收 reasoning_effort 全档（probe 实测），glm-5.2 基线思考开着 → defaultOn 修正为 true。
  // 视觉能力双源（2026-11-05 商汤网关红块图探针实测 + 2026-11-06 TokenRhythm 官方 /api/models
  // capabilities.vision 互验，两源全部吻合）：deepseek-flash 真读图答「红色」；deepseek-v4-* 收图
  // 不报错但推理自述「没有图 attached」（网关静默丢图）且 TR 官方也标 vision=false → 纯文本；
  // glm-5.2 带图 400、glm-5.3 自述无图像处理能力、TR 均标 vision=false → 纯文本；
  // kimi-k3 探针被限流未测成，TR 官方标 vision=true → 维持有视觉。
  { match: /^deepseek-flash/, cap: { contextWindow: 1_048_576, maxOutput: 65_536, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'reasoning_effort', levels: EFFORT_LEVELS_FULL }, supportsTools: true } },
  // v4.1 系：TR 官方标 vision=true（modal 含 image）；商汤网关暂未上架该模型，上架后值得再探一轮
  { match: /^deepseek-v4\.1/, cap: { contextWindow: 1_000_000, maxOutput: 65_536, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'reasoning_effort', levels: EFFORT_LEVELS_FULL }, supportsTools: true } },
  { match: /^deepseek/, cap: { contextWindow: 1_048_576, maxOutput: 65_536, inputModalities: ['text'], reasoning: { defaultOn: true, openaiParam: 'reasoning_effort', levels: EFFORT_LEVELS_FULL }, supportsTools: true } },
  { match: /^kimi-k3/, cap: { contextWindow: 1_000_000, maxOutput: 131_072, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'reasoning_effort', levels: EFFORT_LEVELS_FULL }, supportsTools: true } },
  { match: /^glm-5/, cap: { contextWindow: 1_000_000, maxOutput: 65_536, inputModalities: ['text'], reasoning: { defaultOn: true, openaiParam: 'reasoning_effort', levels: EFFORT_LEVELS_FULL }, supportsTools: true } },
  { match: /^sensenova-6\.8-flash(?:-lite)?$/, cap: { contextWindow: 262_144, maxOutput: 65_536, inputModalities: ['text', 'image'], supportsTools: true } },
  { match: /^sensenova-u1(?:\.5-lite|-fast)$/, cap: { outputImage: true } }
]

const DASHSCOPE_MODELS: CatalogEntry[] = [
  // qwen3.8 系：思考恒开（openai-compat 下用 reasoning_effort 调档，无关闭档——false 落为不发参数）
  { match: /^qwen3\.8-(?:max|flash)/, cap: { contextWindow: 1_000_000, maxOutput: 131_072, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'reasoning_effort', levels: EFFORT_LEVELS_QWEN }, supportsTools: true } },
  { match: /^qwen3\.7-(?:plus|flash)/, cap: { contextWindow: 1_000_000, maxOutput: 131_072, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'enable_thinking' }, supportsTools: true } },
  { match: /^qwen3\.7-max/, cap: { contextWindow: 1_000_000, maxOutput: 131_072, inputModalities: ['text'], reasoning: { defaultOn: true, openaiParam: 'enable_thinking' }, supportsTools: true } },
  { match: /^qwen3\.6-(?:plus|flash)/, cap: { contextWindow: 1_000_000, maxOutput: 65_536, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'enable_thinking' }, supportsTools: true } },
  { match: /^qwen3\.5-(?:plus|flash)/, cap: { contextWindow: 1_000_000, maxOutput: 65_536, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'enable_thinking' }, supportsTools: true } },
  { match: /^qwen3-vl-plus/, cap: { contextWindow: 262_144, maxOutput: 32_768, inputModalities: ['text', 'image'], reasoning: { defaultOn: true, openaiParam: 'enable_thinking' }, supportsTools: true } },
  { match: /^qwen3-max/, cap: { contextWindow: 262_144, maxOutput: 65_536, inputModalities: ['text'], supportsTools: true } },
  { match: /^qwen-plus/, cap: { contextWindow: 1_000_000, maxOutput: 32_768, inputModalities: ['text'], reasoning: { defaultOn: true, openaiParam: 'enable_thinking' }, supportsTools: true } },
  { match: /^qwen-flash/, cap: { contextWindow: 1_000_000, maxOutput: 32_768, inputModalities: ['text'], reasoning: { defaultOn: true, openaiParam: 'enable_thinking' }, supportsTools: true } }
]

// ---- 主流文本模型家族：官方同步 API 的稳定档位，不把 beta 窗口/输出当成默认可用 ----
const OPENAI_EFFORT_REASONING: NonNullable<ModelCapability['reasoning']> = {
  openaiParam: 'reasoning_effort',
  defaultOn: true,
  levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']
}
const CLAUDE_THINKING: NonNullable<ModelCapability['reasoning']> = {
  defaultOn: false,
  levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
}
const TEXT_AND_IMAGE: NonNullable<ModelCapability['inputModalities']> = ['text', 'image']

const OPENAI_MODELS: CatalogEntry[] = [
  { match: /^gpt-5\.[45](?:-mini|-nano)/, cap: { contextWindow: 400_000, maxOutput: 128_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: OPENAI_EFFORT_REASONING } },
  { match: /^gpt-5\.[45]/, cap: { contextWindow: 1_000_000, maxOutput: 128_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: OPENAI_EFFORT_REASONING } },
  { match: /^gpt-5/, cap: { contextWindow: 400_000, maxOutput: 128_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: OPENAI_EFFORT_REASONING } },
  { match: /^o(?:1|3|4)/, cap: { contextWindow: 200_000, maxOutput: 100_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: { openaiParam: 'reasoning_effort', defaultOn: true, levels: ['low', 'medium', 'high'] } } },
  { match: /^gpt-4\.1/, cap: { contextWindow: 1_000_000, maxOutput: 32_768, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^gpt-4o/, cap: { contextWindow: 128_000, maxOutput: 16_384, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^gpt-4-turbo/, cap: { contextWindow: 128_000, maxOutput: 4096, inputModalities: TEXT_AND_IMAGE, supportsTools: true } }
]

const ANTHROPIC_MODELS: CatalogEntry[] = [
  // Opus 4.7 是 adaptive thinking；当前适配器只实现 extended thinking，不能误发 thinking.budget_tokens
  { match: /^claude-opus-4[.-]7/, cap: { contextWindow: 1_000_000, maxOutput: 128_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^claude-opus-4[.-]6/, cap: { contextWindow: 1_000_000, maxOutput: 128_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: CLAUDE_THINKING } },
  { match: /^claude-sonnet-4[.-]6/, cap: { contextWindow: 1_000_000, maxOutput: 64_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: CLAUDE_THINKING } },
  { match: /^claude-haiku-4[.-]5/, cap: { contextWindow: 200_000, maxOutput: 64_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: CLAUDE_THINKING } },
  { match: /^claude-sonnet-(?:4|3[.-]7)/, cap: { contextWindow: 200_000, maxOutput: 64_000, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: CLAUDE_THINKING } },
  { match: /^claude-opus-4/, cap: { contextWindow: 200_000, maxOutput: 32_768, inputModalities: TEXT_AND_IMAGE, supportsTools: true, reasoning: CLAUDE_THINKING } },
  { match: /^claude-3[.-]5-sonnet/, cap: { contextWindow: 200_000, maxOutput: 8192, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^claude-3/, cap: { contextWindow: 200_000, maxOutput: 4096, inputModalities: TEXT_AND_IMAGE, supportsTools: true } }
]

const GEMINI_MODELS: CatalogEntry[] = [
  { match: /^gemini-4/, cap: { contextWindow: 1_000_000, maxOutput: 65_536, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^gemini-3/, cap: { contextWindow: 1_000_000, maxOutput: 65_536, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^gemini-2[.-]5/, cap: { contextWindow: 1_000_000, maxOutput: 65_536, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^gemini-2[.-]0/, cap: { contextWindow: 1_000_000, maxOutput: 8192, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^gemini-1[.-]5-pro/, cap: { contextWindow: 2_000_000, maxOutput: 8192, inputModalities: TEXT_AND_IMAGE, supportsTools: true } },
  { match: /^gemini-1[.-]5/, cap: { contextWindow: 1_000_000, maxOutput: 8192, inputModalities: TEXT_AND_IMAGE, supportsTools: true } }
]

const withoutReasoning = (entries: CatalogEntry[]): CatalogEntry[] =>
  entries.map((e) => ({ match: e.match, cap: { ...e.cap, reasoning: undefined } }))
const OPENAI_GATEWAY_MODELS = withoutReasoning(OPENAI_MODELS)
const ANTHROPIC_GATEWAY_MODELS = withoutReasoning(ANTHROPIC_MODELS)

function tableForProvider(baseUrl: string): CatalogEntry[] {
  const url = baseUrl.toLowerCase()
  if (url.includes('sensenova.cn')) return SENSENOVA_MODELS
  if (url.includes('dashscope.aliyuncs.com')) return DASHSCOPE_MODELS
  if (url.includes('api.openai.com')) return OPENAI_MODELS
  if (url.includes('api.anthropic.com')) return ANTHROPIC_MODELS
  if (url.includes('generativelanguage.googleapis.com')) return GEMINI_MODELS
  return []
}

/** 未知供应商时按模型名前缀跨表兜底（qwen/deepseek/kimi/glm 系模型能力大体随模型本体）。
 *  deepseek/glm/kimi 兜底成 thinking_type 开关而非商汤的 effort 全档：这些家族的官方 API 不认
 *  reasoning_effort，硬发 400；只有商汤 token 网关（tableForProvider 命中）实测收全档 */
function tableForModelId(modelId: string, api?: ProviderConfig['api']): CatalogEntry[] | null {
  if (/^qwen/.test(modelId)) return DASHSCOPE_MODELS
  // OpenAI 官方思考字段不是所有网关都实现；跨供应商只继承确定与协议无关的能力
  if (/^(?:gpt-|o\d)/.test(modelId)) return OPENAI_GATEWAY_MODELS
  if (/^gemini-/.test(modelId)) return GEMINI_MODELS
  if (/^claude-/.test(modelId)) return api === 'anthropic-messages' ? ANTHROPIC_MODELS : ANTHROPIC_GATEWAY_MODELS
  if (/^(?:deepseek|kimi|sensenova|glm)/.test(modelId)) {
    return SENSENOVA_MODELS.map((e) =>
      e.cap.reasoning
        ? { match: e.match, cap: { ...e.cap, reasoning: { ...e.cap.reasoning, openaiParam: 'thinking_type' as const, levels: undefined } } }
        : e
    )
  }
  return null
}

export function modelCapability(
  provider: Pick<ProviderConfig, 'baseUrl'> & { api?: ProviderConfig['api']; modelCapabilities?: ProviderConfig['modelCapabilities'] },
  modelId: string
): ModelCapability {
  const entry = tableForProvider(provider.baseUrl)?.find((e) => e.match.test(modelId))
  const fallback = entry ? undefined : tableForModelId(modelId, provider.api)?.find((e) => e.match.test(modelId))
  const base = entry?.cap ?? fallback?.cap ?? {}
  const override = provider.modelCapabilities?.[modelId]
  if (!override) return base
  const validTokens = (value: number | undefined, fallbackValue: number | undefined): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 1024 ? Math.floor(value) : fallbackValue
  return {
    ...base,
    contextWindow: validTokens(override.contextWindow, base.contextWindow),
    maxOutput: validTokens(override.maxOutput, base.maxOutput),
    inputModalities: override.vision === undefined ? base.inputModalities : override.vision ? ['text', 'image'] : ['text'],
    supportsTools: override.supportsTools ?? base.supportsTools
  }
}

/** 生图模型关键词（目录未收录时的启发式兜底；视频生成模型一并归入生图列，不可作文本对话） */
const IMAGE_MODEL_RE = /image|dall[-_]?e|flux|seedream|seedance|cogview|wan\d|stable-diffusion|sd3|hidream|kolors|irag|photon/i

/** 把拉取到的模型 id 列表按 文本/生图 分列：目录 outputImage 命中或关键词命中 → 生图，其余 → 文本 */
export function classifyModels(provider: Pick<ProviderConfig, 'baseUrl'>, ids: string[]): { text: ModelInfo[]; image: ModelInfo[] } {
  const text: ModelInfo[] = []
  const image: ModelInfo[] = []
  for (const id of ids) {
    const cap = modelCapability(provider, id)
    if (cap.outputImage || (!cap.contextWindow && !cap.inputModalities && IMAGE_MODEL_RE.test(id))) {
      image.push({ id })
    } else {
      text.push({ id })
    }
  }
  const byId = (a: ModelInfo, b: ModelInfo): number => a.id.localeCompare(b.id)
  return { text: text.sort(byId), image: image.sort(byId) }
}

/** 上下文窗口展示徽章：1048576 → 「1M」、262144 → 「256K」；未声明返回空 */
export function contextBadge(cap: ModelCapability): string {
  if (!cap.contextWindow) return ''
  if (cap.contextWindow >= 1_000_000) return `${Math.round(cap.contextWindow / 100_000) / 10}M`
  return `${Math.round(cap.contextWindow / 1024)}K`
}

export function hasImageInput(cap: ModelCapability): boolean {
  return cap.inputModalities?.includes('image') ?? false
}

/** 原生工具请求策略：仅目录明确 false 时直接走文本协议；true 与未知都允许尝试。
 * 未知不能擅自禁用，true 也仍要等真实 tool_calls 验证后才停止注入文本清单（聚合网关可能静默忽略 tools）。 */
export function shouldAttemptNativeTools(cap: Pick<ModelCapability, 'supportsTools'>): boolean {
  return cap.supportsTools !== false
}

/** 当前生效模型的身份：原生工具支持情况按它记账，不能用全局默认模型替代会话覆盖模型 */
export function modelRequestKey(provider: Pick<ProviderConfig, 'baseUrl' | 'textModel'> | null | undefined): string {
  return provider ? `${provider.baseUrl}|${provider.textModel}` : 'unknown'
}

/** 文本 token 粗估：CJK 按字、ASCII 按约 4 字符/token，其余 Unicode 按约 1.6 字符/token。
 * 旧实现不区分语言一律 /1.6，会把英文与代码高估约 2.5 倍，导致长上下文被过早截断。 */
export function estimateTokens(content: string | ContentPart[]): number {
  const text =
    typeof content === 'string'
      ? content
      : content.filter((p) => p.type === 'text').map((p) => p.text).join('')
  let cjk = 0
  let ascii = 0
  let other = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef)
    ) {
      cjk++
    } else if (cp <= 0x7f) {
      ascii++
    } else {
      other++
    }
  }
  return Math.ceil(cjk + ascii / 4 + other / 1.6)
}

/** 一条消息的完整 token 粗估：正文之外计入角色开销与 tool_calls（写文章的正文常在 arguments 里）。
 * 图片由供应商按分辨率计费，这里为每张图留 1024 token 的保守预算，避免多图请求完全不计入上下文。 */
export function estimateMessageTokens(message: Pick<ChatMessage, 'content' | 'tool_calls'>): number {
  let total = estimateTokens(message.content) + 4
  if (Array.isArray(message.content)) {
    total += message.content.filter((p) => p.type === 'image_url').length * 1024
  }
  for (const call of message.tool_calls ?? []) {
    total += estimateTokens(call.function.name) + estimateTokens(call.function.arguments) + 12
  }
  return total
}
