import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { confirmAction } from '../confirm'
import { ToolLogCard, type ToolCardState } from './ToolLogCard'
import { ReasoningBlock } from './ReasoningBlock'
import { ChatAddMenu } from './ChatAddMenu'
import { TOOL_LABELS } from '../copilot/toolLabels'
import { Icon } from '../ui/Icon'
import { Button, Chip, FIELD_SHELL_CLS, IconButton, useFittingRow } from '../ui/primitives'
import type {
  ChatMessage,
  ChatSessionMeta,
  ChatToolSchema,
  ContentPart,
  MountedFolder,
  SkillInstallDirective,
  SkillResolveResult,
  ThinkingChoice,
  ToolCallInfo,
  ToolTraceEntry,
  WebSearchResult
} from '@shared/types'
import { buildToolSchemas, inventoryFor, parseTextToolCalls } from '@shared/llmText'
import { hasImageInput, modelCapability, modelRequestKey, shouldAttemptNativeTools, type ModelCapability } from '@shared/modelCatalog'
import { expandWrapperCalls, normalizeToolArgs } from '@shared/toolArgs'
import { extractInlineContent, parseSkillDirective } from '@shared/skillInstall'
import { cardsPlainText, parseAccentDirective } from '@shared/cards'
import { parseArticleUpdate } from '@shared/articleUpdate'
import type { ProviderConfig } from '@shared/types'
import { chatOnceWithTools, type ChatRoundResult } from '../copilot/llm'
import { ModelThinkingPill } from './ModelThinkingPill'
import type { ModelSel } from './ModelSelect'
import { chatContext, freeChatSystemPrompt, webContext } from '../copilot/prompts'
import { extractFileText } from '../copilot/material'
import { parseAccentIntent } from '@shared/accentIntent'
import { shouldSubmitOnEnter } from '@shared/imeEnter'

/** 从消息 content（可能是多模态数组）提取纯文本（渲染/标题/解析用） */
function contentText(content: string | ContentPart[]): string {
  if (typeof content === 'string') return content
  return content.filter((p) => p.type === 'text').map((p) => (p as { type: 'text'; text: string }).text).join('')
}

// ---- chat-tools v1：对话副驾驶工具调用 ----

const PUSH_TOOLS = ['push_draft', 'push_cards']
/** 最多 15 轮工具调用 + 1 轮文字收尾：覆盖「读目录/读多文件/写文章/设标题」这类完整任务 */
const TOOL_ROUNDS_MAX = 16
/** 连续 4 次失败才强制文字收尾；单轮中的其他独立调用照常执行 */
const TOOL_FAILS_MAX = 4
/** 单条工具结果进入模型历史的上限，避免一次大返回耗尽后续轮次的上下文 */
const TOOL_RESULT_MAX_CHARS = 24_000

/** 工具注册表缓存（静态，与供应商无关）+ 按「baseUrl|模型」记忆原生 tools 参数不被接受。
 *  两件事必须分开：模型不接受原生 tools ≠ 没有工具——文本协议（围栏/XML 标签）照样由本渲染层执行，
 *  所以清单仍要写进系统提示。早先是一个全局布尔，任何报错就把工具整体关掉且界面毫无提示
 *  （「导出 word」模型看不见 export_docx、于是把全文贴回对话，就是这么来的） */
let cachedChatTools: ChatToolSchema[] | null = null
let nativeToolsRejected = ''
// 原生通路「被证实」的模型：真的收到过 tool_calls 才算。
// 聚合供应商常收下 tools 参数却从不返回调用，只看有没有报错会把「未证实」当成「可用」，
// 于是不注入清单——模型就对工具一无所知（实测回答「立格编辑器不支持导出 Word」）
let nativeProvenKey = ''
// 上一次带原生 tools 试探的时刻：拒收后每隔一段时间自动再试一次（供应商可能后续支持）
let nativeProbeAt = 0

/** 工具清单（发给 API 的原生 tools 参数用；文本协议模式下同样靠它生成提示里的名单） */
const schemaByName = new Map<string, unknown>()

async function getToolRegistry(): Promise<ChatToolSchema[]> {
  if (cachedChatTools) return cachedChatTools
  try {
    cachedChatTools = buildToolSchemas(await window.api.invoke('agent:listTools'))
    for (const t of cachedChatTools) schemaByName.set(t.function.name, t.function.parameters)
  } catch {
    // 取不到清单（主进程异常等）就当没有工具，本轮纯文本
  }
  return cachedChatTools ?? []
}

/** 该模型是否还能发原生 tools：目录明确 false 直接文本协议，否则保留逐模型探测/拒收记忆 */
function nativeToolsFor(all: ChatToolSchema[], modelKey: string, cap: ModelCapability): ChatToolSchema[] {
  return shouldAttemptNativeTools(cap) && (!nativeToolsRejected || nativeToolsRejected !== modelKey) ? all : []
}

/** 供应商拒绝 tools 参数（报错带 tool 字样）：只记当前这个模型 */
function markNativeToolsRejected(modelKey: string): void {
  nativeToolsRejected = modelKey
}

/** 收到过原生 tool_calls = 这个模型的原生通路确实通 */
function markNativeProven(modelKey: string): void {
  nativeProvenKey = modelKey
}

function nativeProven(modelKey: string): boolean {
  return nativeProvenKey === modelKey
}

/** 清掉降级记忆重新试探（界面标记点击用） */
function resetNativeTools(): void {
  nativeToolsRejected = ''
  nativeProvenKey = ''
}

function safeParseArgs(argsJson: string): Record<string, unknown> {
  try {
    return JSON.parse(argsJson || '{}') as Record<string, unknown>
  } catch {
    return {}
  }
}

/** 参数摘要：一行键值串塞进工具卡。对象/数组转 JSON——String() 会变成没信息量的「[object Object]」 */
function argsSummary(argsJson: string): string {
  const args = safeParseArgs(argsJson)
  const keys = Object.keys(args)
  if (!keys.length) return ''
  const fmt = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v) ?? '')
  return keys
    .map((k) => `${k}: ${fmt(args[k]).slice(0, 40)}`)
    .join(' · ')
    .slice(0, 120)
}

/** 工具结果摘要：成功给内容片段，失败给原因（超长截断，完整结果可展开） */
function summarizeToolResult(r: { ok: boolean; result?: unknown; error?: string }): string {
  if (!r.ok) return `失败：${r.error ?? '未知错误'}`
  const s = typeof r.result === 'string' ? r.result : JSON.stringify(r.result)
  return s || '（无返回内容）'
}

/** 工具卡仍展示短摘要；这里限制的是进入模型历史的全文。超出时明确告知模型改用小范围/分段读取。 */
function limitToolResult(summary: string): string {
  if (summary.length <= TOOL_RESULT_MAX_CHARS) return summary
  return `${summary.slice(0, TOOL_RESULT_MAX_CHARS)}\n\n[工具结果已截断：原结果共 ${summary.length} 字符，仅向模型保留前 ${TOOL_RESULT_MAX_CHARS} 字符；请缩小查询范围或分段读取。]`
}

/** 工具守则：注入系统提示（当前工程 + 补丁优先 + 无依赖工具可并行 + 围栏降级协议）。
 *  inventory 由调用方按通路决定——原生 tools 能下发的模型不再重复列清单 */
function toolsGuardrail(project: string | null, inventory: string): string {
  return `\n\n<工具守则>\n${project ? `当前工程：「${project}」，涉及它的操作默认对它执行，但每个调用仍要显式带上 project=「${project}」。` : '当前未打开工程：需要工程参数时先 list_projects 查询，或先 create_project 立项再用它返回的工程名；写入类工具（write_article / patch_article / set_titles 等）一律要显式带 project，省略即失败。'}\n改正文优先用 patch_article（patches 传数组：[{"old":"原文唯一片段","new":"替换后文本"}]，old 须与正文逐字一致且全文唯一）；新写的整篇文章落成正文用 write_article（必须同时带 project 与 content），写前先读原文；已有正文的局部改动只用 patch_article，整篇重写或大幅调整走 article-update 围栏由作者在确认卡片里应用。\\n工程名照抄 list_projects / create_project 返回的 name 即可，标点变体（半角冒号、引号换成「」等）系统会自动归一匹配；名字里带奇怪标点时改传 dir（工程绝对路径）最稳。\n排版类请求分两层，两层常要连用：文本结构（分段、小标题、加粗、引用）用 patch_article，视觉参数（行距、字距、字体、段间距、引用形态、分隔线形态、加粗形态、圆角、内边距、表格样式、各类配色——set_theme 覆盖全部排版字段，键名与取值口径不确定就先调 get_guide 带 topic=theme 取字段表）用 set_theme；作者说「排版太挤」「不够醒目」「换个气质」时先看视觉层能不能解决，不要只动文字。\n作者要为某个分类设计整套排版主题 → 输出完整主题 JSON 调 save_theme_preset（accent 必填十六进制，其余字段按白名单口径给），保存即生效，该分类下的工程自动套用。\n工具返回里带 hint / ignoredKeys / unknownKeys 时（数值被夹取、键名不认识被忽略、只写入部分字段），必须把这些原样转述给用户，禁止把部分生效说成整套完成；用户给的值被改动过时，明确说出「你要的是 X，实际按 Y 生效」。\n没有依赖关系的工具调用可在同一轮并行发起（例如同时读取多个文件）；有先后依赖时等结果返回再决定下一步；结论要基于工具结果而非猜测。${inventory}\n用户想把你脑暴/撰写的内容落成工程：create_project（起简洁工程名）→ write_article 写入全文，完成后明确告知用户已落到哪个工程；只想存选题灵感时用 save_ideas。\n用户要大纲（从正文反推、整理或改写大纲）：忠实于现有正文结构提炼后调 save_outline 写 outline.md（# 标题为文章标题、## 为小节，节下一句说明）——大纲只落 outline.md，绝不改写 article.md；改大纲 ≠ 改正文，用户要改正文时才动 article。\n用户要爆款拆解/复盘（拆当前正文，或粘贴了一篇外部文章让你拆）：按六分区（标题与钩子/开头三行/结构骨架/情绪与节奏/选题与受众/可复用套路，末尾「- 骨架：」一行）输出报告并调 save_teardown 写 teardown.md——判断不了的维度如实写「看不出」；用户接着要借骨架写新文时，把骨架行转成大纲调 save_outline。\n工具结果未确认成功前，不得声称已完成写入；工具失败时按返回的原因改正参数再试一次，仍失败就如实说明哪一步没做成、需要用户补什么，不得说「已完成」。\n若无法原生调用工具，改用文本协议发起（每次一个）：\n\`\`\`tool-call\n{"name": "工具名", "arguments": { 参数 }}\n\`\`\`\n或 <tool_call><function=工具名><parameter=参数名>值（可多行）</parameter></function></tool_call>。\n</工具守则>`
}

/** 经主进程执行单个工具，返回给模型的文本结果（成功给内容/失败给原因） */
async function runToolCall(tc: ToolCallInfo): Promise<string> {
  const r = await window.api.invoke('agent:callTool', tc.name, safeParseArgs(tc.arguments))
  return summarizeToolResult(r)
}

interface ChatPanelProps {
  project: string | null
  /** 当前正文（编辑器实时内容，工程上下文注入用） */
  article: string
  /** 工程形态：cards 时上下文改注入贴图文案 */
  format: 'article' | 'cards' | null
  /** 挂载的 Skill 全文（App 持有） */
  skill: string | null
  onToast: (msg: string) => void
  /** 打开「模型接入 / 设置」弹窗：对话报配置类错误（没填 Key / 没选模型 / 鉴权失败）时给一键去配置的入口 */
  onOpenSettings?: () => void
  /** 对话安装 Skill 成功后通知 App 重拉挂载列表 */
  onSkillsChanged: () => void
  /** AI 生成整套主题入库（save_theme_preset 成功）后通知 App 重拉自定义主题列表，主题库即时生效 */
  onCustomThemesChanged?: () => void
  /** 对话换强调色确认后经 App 转发 CardsPanel.setAccent（仅贴图形态可用） */
  onApplyAccent?: (color: string | null) => Promise<void>
  /** 对话换文章强调色确认后经 App 写 meta.accent（仅文章形态可用） */
  onApplyArticleAccent?: (color: string | null) => Promise<void>
  /** 对话修改正文确认后经 App 写回编辑器（仅文章形态可用） */
  onApplyArticle?: (md: string) => void
  /** 空白态功能卡片：切到「脑暴创作」/「审阅」页签 */
  onGoBrainstorm: () => void
  onGoReview: () => void
  /** save_outline 落盘后跳向导大纲步（看/拖拽重排反推出的大纲） */
  onGoOutlineStep?: () => void
}

/** 空白态功能卡片的预设提问（发送时自动附带工程上下文） */
const PRESET_INSPIRE =
  '今天有什么值得写的选题？结合当前日期给我 5 个灵感，每个用一句话说明切入角度和为什么现在写。'
const PRESET_TAGS =
  '根据工程上下文里的内容，推荐 10 个发布时适合带的话题标签（#xx 形式），按引流潜力排序，并说明前 3 个为什么合适。'
/** 从成文反推大纲：模型读上下文里的正文 → 提炼标题/小节 → save_outline 落 outline.md（守则里钉死不动正文） */
const PRESET_DEOUTLINE =
  '从当前工程正文反推一份大纲：# 文章标题 + ## 各小节标题（每节一句话说明该节写了什么，忠实于现有正文结构，不新增不删节）。整理好后调 save_outline 存入工程的 outline.md。注意：只写大纲文件，不要改写正文。'
/** 爆款拆解：当前工程正文或用户粘贴的外部文章 → 五维拆解报告 → save_teardown 落 teardown.md */
const PRESET_TEARDOWN =
  '把当前工程正文当爆款做拆解复盘：按「标题与钩子 / 开头三行 / 结构骨架 / 情绪与节奏 / 选题与受众 / 可复用套路」六个分区输出拆解报告，最后用「- 骨架：」给一行可迁移的小节序列。完成后调 save_teardown 存入工程的 teardown.md。判断不了的维度如实写「看不出」，不要编造机制。'

/** 对话安装 Skill 确认卡片的状态机（按 assistant 消息索引挂卡） */
interface InstallCard {
  status: 'resolving' | 'candidates' | 'ready' | 'installing' | 'done' | 'error'
  directive: SkillInstallDirective
  result?: SkillResolveResult
  error?: string
}

/**
 * 纯对话面板：自由多轮对话 + 会话历史落 chat/*.json
 * 脑暴/生成在「脑暴」面板，审阅在「审阅」面板，标题在「标题/封面」tab——各自独立上下文，互不影响
 */
export default function ChatPanel({
  project,
  article,
  format,
  skill,
  onToast,
  onOpenSettings,
  onSkillsChanged,
  onCustomThemesChanged,
  onApplyAccent,
  onApplyArticleAccent,
  onApplyArticle,
  onGoBrainstorm,
  onGoReview,
  onGoOutlineStep
}: ChatPanelProps): ReactElement {
  const [sessions, setSessions] = useState<ChatSessionMeta[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  /** 输入框内工具胶囊行的单行测量：narrow=右栏太窄，胶囊退成纯图标（§4 长标签降级） */
  const pillsRow = useFittingRow<HTMLDivElement>()
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [webOn, setWebOn] = useState(false)
  const [ctxOn, setCtxOn] = useState(true)
  const [searching, setSearching] = useState(false)
  const [cards, setCards] = useState<Record<number, InstallCard>>({})
  // 换强调色确认卡状态（按 assistant 消息索引挂卡）
  const [accentCards, setAccentCards] = useState<Record<number, 'applying' | 'done' | 'error'>>({})
  // 修改正文确认卡状态（按 assistant 消息索引挂卡）
  const [articleCards, setArticleCards] = useState<Record<number, 'done'>>({})
  // 工具调用卡（chat-tools v1，按 assistant 气泡索引挂卡）+ 推送确认卡
  const [toolCards, setToolCards] = useState<Record<number, ToolCardState[]>>({})
  const toolCardsRef = useRef<Record<number, ToolCardState[]>>({})
  const [pushConfirm, setPushConfirm] = useState<{ tool: string; summary: string; resolve: (ok: boolean) => void } | null>(null)
  // 本轮 save_outline 落过盘：收尾给一条「去大纲步」深链（反推→查看/重排的断点在导航上接通）
  const [outlineSaved, setOutlineSaved] = useState(false)
  // 会话桶：默认跟当前工程走；「临时」切换后看向临时对话桶（settings/chat-temp/，与主进程 TEMP_CHAT_KEY 对应）
  const [tempMode, setTempMode] = useState(false)
  const chatBucket = !project || tempMode ? '__temp__' : project
  // 附件：图片（dataURL 走 vision）+ 文档（提取文本拼入消息）
  const [attachImages, setAttachImages] = useState<{ name: string; dataUrl: string }[]>([])
  const [attachDocs, setAttachDocs] = useState<{ name: string; text: string }[]>([])
  // 挂载的本地文件夹（只读素材库）：主进程扫描生成项目速览，对话按需用 mounted_* 工具读取
  // 与附件不同：挂载在会话内持续有效（每轮都注入速览），直到用户点 × 卸载
  const [mounts, setMounts] = useState<MountedFolder[]>([])
  // 会话内调用的 Skill（「＋」菜单里选）：有值时覆盖全局挂载的写作风格 Skill 注入系统提示
  const [sessionSkill, setSessionSkill] = useState<{ name: string; content: string } | null>(null)
  const attachRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<(() => void) | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const sessionCreatedRef = useRef<string | null>(null)
  // 当前文本供应商：思考开关/读图 gating/能力徽章/上下文裁剪都按它的模型目录声明走
  const [textProvider, setTextProvider] = useState<{
    name: string
    baseUrl: string
    textModel: string
    api?: ProviderConfig['api']
    modelCapabilities?: ProviderConfig['modelCapabilities']
  } | null>(null)
  // 全量供应商（ModelSelect 分组列已填 Key 的供应商与其模型缓存；llmChanged 时刷新）
  const [llmAll, setLlmAll] = useState<{ providers: ProviderConfig[]; textProviderId: string | null } | null>(null)
  // 会话级模型覆盖（ModelSelect 按会话记忆）：null = 跟随全局默认
  const [modelSel, setModelSel] = useState<ModelSel | null>(null)
  // 思考选择：null = 跟随模型目录默认；false = 关；字符串 = 显式档位（商汤全档 none~max，
  // qwen3.8 三档；enable_thinking 协议由主进程降级为开关，Anthropic 预算无空间）
  const [thinkLevel, setThinkLevel] = useState<ThinkingChoice>(null)
  // 当前回复的流式思考过程（完成后随消息落盘，历史渲染走 m.reasoning）
  const [streamReasoning, setStreamReasoning] = useState('')
  // 会话级覆盖命中已填 Key 的供应商才生效，否则跟随全局 textProvider
  const selProvider = modelSel ? (llmAll?.providers.find((p) => p.id === modelSel.providerId && p.apiKey) ?? null) : null
  const effProvider = selProvider ? { ...selProvider, textModel: modelSel!.modelId } : textProvider
  const cap: ModelCapability = effProvider ? modelCapability(effProvider, effProvider.textModel) : {}
  // addAttachments 的 useCallback 依赖里不放 cap（对象每次渲染重建），经 ref 取最新值
  const capRef = useRef(cap)
  capRef.current = cap

  // 供应商变化（设置里改模型/换 Key 后）即时刷新能力声明
  useEffect(() => {
    const load = (): void => {
      void window.api
        .invoke('settings:getLlm')
        .then((s) => {
          setLlmAll({ providers: s.providers, textProviderId: s.textProviderId })
          const p = s.providers.find((x) => x.id === s.textProviderId) ?? s.providers[0] ?? null
          setTextProvider(
            p
              ? { name: p.name, baseUrl: p.baseUrl, textModel: p.textModel, api: p.api, modelCapabilities: p.modelCapabilities }
              : null
          )
        })
        .catch(() => {})
    }
    load()
    return window.api.on('settings:llmChanged', load)
  }, [])

  // 换模型后档位校验：显式档位不在新模型的 levels（或新模型无思考能力）就回跟随——
  // 否则主进程 openaiThinkingParams 会静默丢参数，胶囊显示的档位与实际下发不一致
  useEffect(() => {
    if (typeof thinkLevel === 'string' && thinkLevel !== 'none') {
      const lv = cap.reasoning
      if (!lv || (lv.levels && !lv.levels.includes(thinkLevel))) setThinkLevel(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cap 随 effProvider 重建，按模型身份触发即可
  }, [effProvider?.baseUrl, effProvider?.textModel, thinkLevel])

  // Ctrl+T 循环思考档位（ZCode 同款快捷键，滑杆旁的徽章即提示）：跟随 → 关 → 各档 → 跟随。
  // 经 ref 取最新 cap/thinkLevel，监听只挂一次；模型不支持思考时不响应
  const thinkCycleRef = useRef({ cap, thinkLevel })
  thinkCycleRef.current = { cap, thinkLevel }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 't' || e.key === 'T'))) return
      const { cap: c, thinkLevel: cur } = thinkCycleRef.current
      const r = c.reasoning
      if (!r) return
      e.preventDefault()
      const stops: ThinkingChoice[] = r.levels ? [null, false, ...r.levels.filter((l) => l !== 'none')] : [null, false, true]
      const i = stops.findIndex((s) => s === cur || (s === false && cur === 'none'))
      setThinkLevel(stops[(i + 1) % stops.length])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 拉取供应商模型列表（ModelSelect「拉取模型列表」项）：llm:fetchModels 刷缓存后回读全量
  const fetchModels = useCallback(async (p: ProviderConfig): Promise<void> => {
    await window.api.invoke('llm:fetchModels', p)
    const s = await window.api.invoke('settings:getLlm')
    setLlmAll({ providers: s.providers, textProviderId: s.textProviderId })
  }, [])

  // 会话级模型覆盖经 ref 进 send（send 的依赖里不放每次渲染重建的对象，同 capRef 模式）
  const modelReqRef = useRef<{ providerId: string; modelId: string } | null>(null)
  modelReqRef.current = selProvider && modelSel ? { providerId: selProvider.id, modelId: modelSel.modelId } : null
  // 原生工具支持情况也按当前生效模型记账；不能用全局默认模型覆盖会话里实际选中的模型
  const effProviderRef = useRef(effProvider)
  effProviderRef.current = effProvider

  // ---- 会话列表 / 切换 ----

  const refreshSessions = useCallback(async () => {
    setSessions(await window.api.invoke('chat:list', chatBucket))
  }, [chatBucket])

  useEffect(() => {
    // 切工程：退出临时桶视角并重置会话上下文
    setTempMode(false)
    setSessionId(null)
    setMessages([])
    setModelSel(null)
    setCards({})
    setAccentCards({})
    setArticleCards({})
    setToolCards({})
    toolCardsRef.current = {}
    setPushConfirm(null)
    sessionCreatedRef.current = null
  }, [project])

  useEffect(() => {
    // 切会话桶（工程 ↔ 临时对话）：清空当前会话状态并加载目标桶的会话列表
    setSessionId(null)
    setMessages([])
    setModelSel(null)
    setCards({})
    setAccentCards({})
    setArticleCards({})
    setToolCards({})
    toolCardsRef.current = {}
    setPushConfirm(null)
    sessionCreatedRef.current = null
    refreshSessions()
  }, [chatBucket, refreshSessions])

  const newSession = useCallback(() => {
    setSessionId(null)
    setMessages([])
    setModelSel(null)
    setCards({})
    setAccentCards({})
    setArticleCards({})
    setToolCards({})
    toolCardsRef.current = {}
    setPushConfirm(null)
    sessionCreatedRef.current = null
  }, [])

  /** 删除当前会话：已落盘的删文件，未落盘的（临时对话）直接清空重开 */
  const deleteSession = useCallback(async () => {
    if (sessionId) {
      if (!(await confirmAction('删除当前会话？\n会话文件将被移除，不可恢复。', { okLabel: '删除' }))) return
      try {
        await window.api.invoke('chat:delete', chatBucket, sessionId)
        onToast('会话已删除')
      } catch (err) {
        onToast(`删除失败：${err instanceof Error ? err.message : err}`)
      }
      refreshSessions()
    }
    newSession()
  }, [chatBucket, sessionId, onToast, refreshSessions, newSession])

  const loadSession = useCallback(
    async (id: string) => {
      if (!id) return
      const s = await window.api.invoke('chat:read', chatBucket, id)
      setSessionId(s.id)
      setMessages(s.messages)
      // 会话级模型覆盖跟着会话走：落盘过的恢复，没落盘的回跟随全局默认
      setModelSel(s.providerId && s.modelId ? { providerId: s.providerId, modelId: s.modelId } : null)
      setCards({})
      setAccentCards({})
      setArticleCards({})
      // 历史工具卡一并复原（切走再切回来也能看到当时调了什么工具）
      const restored: Record<number, ToolCardState[]> = {}
      for (const [idx, list] of Object.entries(s.toolTrace ?? {})) {
        const n = Number(idx)
        if (!Number.isInteger(n)) continue
        restored[n] = list.map((t) => ({
          name: t.name,
          argsSummary: t.argsSummary,
          status: t.status,
          result: t.result
        }))
      }
      setToolCards(restored)
      toolCardsRef.current = restored
      setPushConfirm(null)
      sessionCreatedRef.current = s.created_at
    },
    [chatBucket]
  )

  /** 每轮完成后把消息落盘 chat/<id>.json（无工程走临时对话桶 settings/chat-temp/） */
  const persist = useCallback(
    async (msgs: ChatMessage[]) => {
      if (msgs.length === 0) return
      const now = new Date().toISOString()
      let id = sessionId
      if (!id) {
        id = now.replace(/[:.]/g, '-')
        setSessionId(id)
      }
      if (!sessionCreatedRef.current) sessionCreatedRef.current = now
      const firstUser = msgs.find((m) => m.role === 'user')
      // 工具调用留痕随会话落盘（进行中的项不存）：事后能分清「没调工具」「调了失败」「调成功却撒谎」
      const trace: Record<string, ToolTraceEntry[]> = {}
      for (const [idx, list] of Object.entries(toolCardsRef.current)) {
        const settled = list.filter((c) => c.status !== 'running')
        if (settled.length)
          trace[idx] = settled.map((c) => ({
            name: c.name,
            argsSummary: c.argsSummary,
            status: c.status === 'error' ? ('error' as const) : ('done' as const),
            result: c.result
          }))
      }
      await window.api.invoke('chat:write', chatBucket, {
        id,
        title: contentText(firstUser?.content ?? '新会话').slice(0, 24),
        created_at: sessionCreatedRef.current,
        updated_at: now,
        messages: msgs,
        toolTrace: Object.keys(trace).length ? trace : undefined,
        // 会话级模型覆盖随会话落盘：切回来还认（ModelSel 按会话记忆）
        providerId: modelReqRef.current?.providerId,
        modelId: modelReqRef.current?.modelId
      })
      refreshSessions()
    },
    [chatBucket, sessionId, refreshSessions]
  )

  // 自动滚到底
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages])

  // ---- 对话安装 Skill：指令 → resolve 预览 → 确认卡片 → 安装 ----

  /** 发起 resolve：inline 来源从用户消息原文提取内容（不经模型复述） */
  const resolveCard = useCallback(async (idx: number, directive: SkillInstallDirective, userText: string) => {
    const d = { ...directive }
    if (d.source === 'inline') d.content = extractInlineContent(userText)
    setCards((prev) => ({ ...prev, [idx]: { status: 'resolving', directive: d } }))
    try {
      const result = await window.api.invoke('skill:resolve', d)
      // 合集仓库：resolve 返回候选列表（content 为空），转候选选择态，点选后拿候选 ref 重走 resolve
      setCards((prev) => ({
        ...prev,
        [idx]: { status: result.candidates?.length ? 'candidates' : 'ready', directive: d, result }
      }))
    } catch (err) {
      setCards((prev) => ({
        ...prev,
        [idx]: { status: 'error', directive: d, error: err instanceof Error ? err.message : String(err) }
      }))
    }
  }, [])

  /** 候选选择态点选：用该候选的 blob 链接重新 resolve（走单文件解析链路出预览） */
  const pickCandidate = useCallback(
    (idx: number, card: InstallCard, ref: string) => {
      void resolveCard(idx, { ...card.directive, ref }, '')
    },
    [resolveCard]
  )

  const cancelCard = useCallback((idx: number) => {
    setCards((prev) => {
      const next = { ...prev }
      delete next[idx]
      return next
    })
  }, [])

  const installCard = useCallback(
    async (idx: number) => {
      const card = cards[idx]
      if (card?.status !== 'ready' || !card.result || card.result.scriptDep) return
      setCards((prev) => ({ ...prev, [idx]: { ...card, status: 'installing' } }))
      try {
        const name = await window.api.invoke('skill:installResolved', card.result.name, card.result.content)
        setCards((prev) => ({ ...prev, [idx]: { ...card, status: 'done' } }))
        onToast(`已安装 Skill：${name}`)
        onSkillsChanged()
      } catch (err) {
        setCards((prev) => ({
          ...prev,
          [idx]: { ...card, status: 'error', error: err instanceof Error ? err.message : String(err) }
        }))
      }
    },
    [cards, onToast, onSkillsChanged]
  )

  /** 换强调色确认卡点「应用」：按工程形态分流——贴图整组重渲，文章写 meta.accent 即时跟色 */
  const applyAccent = useCallback(
    async (idx: number, color: string | null) => {
      const apply = format === 'cards' ? onApplyAccent : onApplyArticleAccent
      if (!apply) return
      setAccentCards((prev) => ({ ...prev, [idx]: 'applying' }))
      try {
        await apply(color)
        setAccentCards((prev) => ({ ...prev, [idx]: 'done' }))
      } catch (err) {
        setAccentCards((prev) => ({ ...prev, [idx]: 'error' }))
        onToast(`换色失败：${err instanceof Error ? err.message : err}`)
      }
    },
    [format, onApplyAccent, onApplyArticleAccent, onToast]
  )

  /** 修改正文确认卡点「应用」：经 App 写回编辑器（md 唯一事实源，自动保存接管） */
  const applyArticle = useCallback(
    (idx: number, md: string) => {
      if (!onApplyArticle) return
      onApplyArticle(md)
      setArticleCards((prev) => ({ ...prev, [idx]: 'done' }))
      onToast('修改稿已应用到正文')
    },
    [onApplyArticle, onToast]
  )

  /** 索引 idx 之前最近一条用户消息原文（inline 内容提取用） */
  const userTextBefore = useCallback(
    (idx: number): string => {
      for (let i = idx - 1; i >= 0; i--) if (messages[i].role === 'user') return contentText(messages[i].content)
      return ''
    },
    [messages]
  )

  // ---- 发送一轮 ----

  /** 当轮自动附带的工程上下文：贴图工程喂卡片文案，否则喂正文（只拼 API 请求，不进可见历史）。
   *  正文全文传入；若累计历史超窗，由主进程统一摘要，未知窗口模型也不再被旧版 8000 字上限卡住 */
  const buildContext = useCallback(
    async (): Promise<string> => {
      if (!ctxOn || !project) return ''
      if (format === 'cards') {
        const deck = await window.api.invoke('cards:read', project)
        if (!deck?.cards.length) return ''
        const label = deck.format === 'xhs' ? '小红书' : '公众号'
        return chatContext('cards', `格式：${label}贴图，共 ${deck.cards.length} 张\n${cardsPlainText(deck.cards)}`)
      }
      return chatContext('article', article)
    },
    [ctxOn, project, format, article]
  )

  // ---- 附件处理 ----
  const addAttachments = useCallback(
    async (files: FileList | null) => {
      if (!files) return
      for (const f of Array.from(files)) {
        if (f.type.startsWith('image/')) {
          // 模型目录声明了输入模态但不带 image：直接拦下，免得请求发出去才报错
          const c = capRef.current
          if (c.inputModalities && !hasImageInput(c)) {
            onToast(`当前模型不支持读图（vision），已跳过：${f.name}`)
            continue
          }
          const dataUrl = await new Promise<string>((res) => {
            const r = new FileReader()
            r.onload = () => res(r.result as string)
            r.readAsDataURL(f)
          })
          setAttachImages((prev) => [...prev, { name: f.name, dataUrl }])
        } else if (/\.(txt|md|pdf|html|htm)$/i.test(f.name)) {
          const text = await extractFileText(f)
          setAttachDocs((prev) => [...prev, { name: f.name, text }])
        } else {
          onToast(`不支持的文件类型：${f.name}（仅图片 / txt / md / pdf / html）`)
        }
      }
    },
    [onToast]
  )

  /** 挂载本地文件夹：弹原生目录选择框 → 主进程只读扫描生成项目速览 */
  const pickMount = useCallback(async () => {
    try {
      const m = await window.api.invoke('mount:pick')
      if (!m) return
      setMounts((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
      onToast(`已挂载目录：${m.name}（可读文本 ${m.textFiles} 个，已生成项目速览）`)
    } catch (err) {
      onToast(`挂载失败：${err instanceof Error ? err.message : err}`)
    }
  }, [onToast])

  /** 卸载目录：主进程释放只读访问权限，速览不再注入 */
  const removeMount = useCallback(
    (id: string) => {
      window.api.invoke('mount:remove', id).catch(() => {})
      setMounts((prev) => prev.filter((m) => m.id !== id))
    },
    []
  )

  const send = useCallback(
    async (preset?: string) => {
      const text = (preset ?? input).trim()
      if (streaming) return
      if (!text && attachImages.length === 0 && attachDocs.length === 0) return
      // 纯换强调色指令：客户端直连，跳过 LLM（省 token + 即时生效）；拿不准则回落下方正常流程
      const accentIntent = parseAccentIntent(text)
      const accentApply = format === 'cards' ? onApplyAccent : onApplyArticleAccent
      if (accentIntent && accentApply) {
        if (!preset) setInput('')
        setError(null)
        setStreaming(true)
        const userMsg: ChatMessage = { role: 'user', content: text }
        setMessages([...messages, userMsg])
        try {
          await accentApply(accentIntent.color)
          const kind = format === 'cards' ? '贴图' : '文章'
          const reply = accentIntent.color
            ? `已把${kind}强调色改为 ${accentIntent.color}，排版/导出/推送同步跟色。`
            : `已恢复${kind}默认强调色。`
          const all = [...messages, userMsg, { role: 'assistant', content: reply } as ChatMessage]
          setMessages(all)
          await persist(all)
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
        } finally {
          setStreaming(false)
        }
        return
      }
      if (!preset) setInput('')
      setError(null)
      setStreaming(true)
      setStreamReasoning('')
      setOutlineSaved(false)
      // 开了联网：先搜再喂——结果只拼进当轮 API 请求，不进可见历史/落盘会话
      let web: WebSearchResult[] = []
      if (webOn) {
        setSearching(true)
        try {
          web = await window.api.invoke('web:search', text.slice(0, 80))
        } catch (err) {
          onToast(`联网搜索失败，已离线回答：${err instanceof Error ? err.message : err}`)
        } finally {
          setSearching(false)
        }
      }
      const ctx = await buildContext()
      // 文档附件：提取文本拼入上下文
      const docCtx = attachDocs.length > 0
        ? `<附件文档>\n${attachDocs.map((d) => `【${d.name}】\n${d.text}`).join('\n\n---\n\n')}\n</附件文档>\n`
        : ''
      // 挂载目录：注入项目速览（限长），细节由模型调 mounted_* 工具按需读取
      const mountCtx = mounts.length > 0
        ? `<挂载目录>\n${mounts
            .map(
              (m) =>
                `【${m.name}】${m.path}（扫描 ${m.scannedFiles} 个文件，可读文本 ${m.textFiles} 个${m.overviewTruncated || m.scanTruncated ? '，速览有截断' : ''}）\n${m.overview}`
            )
            .join('\n\n---\n\n')}\n</挂载目录>\n` +
          `以上是用户挂载的本地文件夹（只读素材库，目录里只有文本/源码/文档可读，构建依赖目录、二进制、密钥类文件已被排除）。` +
          `速览只给骨架；写文章或引用细节前，先用 mounted_list_dir / mounted_search_files / mounted_read_file 按需查看真实文件（path 用相对目录根的正斜杠路径），不要凭速览臆测。` +
          `挂载目录里的内容会发送给当前模型供应商。\n`
        : ''
      // 可见消息：文本 + 图片数量提示
      const mountNote = mounts.length > 0 ? ` [挂载目录：${mounts.map((m) => m.name).join('、')}]` : ''
      const imgNote = (attachImages.length > 0 ? ` [附 ${attachImages.length} 张图片]` : '') + mountNote
      const display = [...messages, { role: 'user', content: text + imgNote } as ChatMessage]
      setMessages([...display, { role: 'assistant', content: '' }])
      // API 消息：有图片时走多模态 ContentPart[]，否则纯文本
      const textContent = `${ctx}${mountCtx}${docCtx}${web.length > 0 ? `${webContext(web)}\n` : ''}${text}`
      let apiContent: string | ContentPart[]
      if (attachImages.length > 0) {
        apiContent = [
          ...attachImages.map((img) => ({ type: 'image_url' as const, image_url: { url: img.dataUrl } })),
          { type: 'text' as const, text: textContent }
        ]
      } else {
        apiContent = textContent
      }
      const apiUser: ChatMessage = { role: 'user', content: apiContent }
      // 发完清附件
      setAttachImages([])
      setAttachDocs([])
      // 工具通路全自动：清单注入的判据是「这个模型真的返回过原生 tool_calls」，不是「请求没报错」；
      // 被记为拒收后每 10 分钟再自动试一次原生（供应商可能后续支持），
      // 试错的那一次由循环里的静默重试兜住，用户不需要看到任何状态
      const modelKey = modelRequestKey(effProviderRef.current)
      const registry = await getToolRegistry()
      if (nativeToolsRejected === modelKey && Date.now() - nativeProbeAt > 600_000) resetNativeTools()
      const native = nativeToolsFor(registry, modelKey, capRef.current)
      if (native.length) nativeProbeAt = Date.now()
      const proven = nativeProven(modelKey)
      const api: ChatMessage[] = [
        {
          role: 'system',
          content:
            freeChatSystemPrompt(sessionSkill?.content ?? skill, { toolsAvailable: registry.length > 0 }) +
            toolsGuardrail(project, inventoryFor(registry, native, proven))
        },
        ...messages,
        apiUser
      ]
      // 思考开关（null=模型目录默认）。完整历史交给主进程按窗口自动摘要，渲染层不再提前静默裁剪。
      const thinkingReq = thinkLevel === null ? undefined : thinkLevel
      // 会话级模型覆盖（ModelSelect 选中且供应商有效时非空）：随请求下发，不动全局默认
      const modelReq = modelReqRef.current
      const history = [...api]
      // 工具循环（chat-tools v1）：读类静默 / 写类结果卡 / 推送确认卡；最多 TOOL_ROUNDS_MAX 轮
      const bubbleIdx = display.length
      const onDelta = (full: string): void => {
        setMessages([...display, { role: 'assistant', content: full } as ChatMessage])
      }
      const onReasoning = (full: string): void => setStreamReasoning(full)
      const addToolCard = (tc: ToolCallInfo): number => {
        const list = toolCardsRef.current[bubbleIdx] ?? []
        const idx = list.length
        const next = {
          ...toolCardsRef.current,
          [bubbleIdx]: [...list, { name: tc.name, argsSummary: argsSummary(tc.arguments), status: 'running' as const }]
        }
        toolCardsRef.current = next
        setToolCards(next)
        return idx
      }
      const finishToolCard = (idx: number, ok: boolean, summary: string): void => {
        const list = [...(toolCardsRef.current[bubbleIdx] ?? [])]
        list[idx] = { ...list[idx], status: ok ? 'done' : 'error', result: summary.slice(0, 800) }
        const next = { ...toolCardsRef.current, [bubbleIdx]: list }
        toolCardsRef.current = next
        setToolCards(next)
      }
      const requestPushConfirm = (tc: ToolCallInfo): Promise<boolean> =>
        new Promise<boolean>((resolve) => {
          setPushConfirm({ tool: tc.name, summary: argsSummary(tc.arguments), resolve })
        })

      abortRef.current = null
      // 最后一轮的文本/思考提升到 try 外：失败落盘（保留现场）时 catch 里也能拿到
      let lastText = ''
      let lastReasoning = ''
      let lastThinkingBlocks: ChatMessage['thinkingBlocks']
      try {
        let forceTextOnly = false
        let toolFails = 0
        // 本轮各工具的最后一次结果（同名工具以最后一次为准，改对了就不算失败）：
        // 收尾时据此如实标注未落盘，防模型声称完成
        const outcomes = new Map<string, boolean>()
        for (let round = 0; round < TOOL_ROUNDS_MAX; round++) {
          // 最后一轮不给工具：到达上限时模型只能文字总结；连续失败后也强制文字收尾
          const useTools = native.length > 0 && !forceTextOnly && round < TOOL_ROUNDS_MAX - 1
          const ask = (withTools: boolean): Promise<ChatRoundResult> => {
            const r = chatOnceWithTools(history, {
              tools: withTools ? native : undefined,
              thinking: thinkingReq,
              providerId: modelReq?.providerId,
              modelId: modelReq?.modelId,
              onDelta,
              onReasoning
            })
            abortRef.current = r.abort
            return r.promise
          }
          let res: ChatRoundResult
          try {
            res = await ask(useTools)
          } catch (err) {
            const em = err instanceof Error ? err.message : String(err)
            // 原生 tools 被这个供应商拒收：本轮静默改走文本协议重试——不打断用户，也不需要他看到状态
            if (!useTools || !/tool/i.test(em)) throw err
            markNativeToolsRejected(modelKey)
            res = await ask(false)
          }
          // 非原生路径：部分供应商不支持 tools 参数，模型以文本协议（XML 标签 / ```tool-call 围栏）发起调用——收编执行
          const textCalls = res.toolCalls?.length
            ? { calls: [] as ToolCallInfo[], cleaned: res.text }
            : parseTextToolCalls(res.text)
          if (res.toolCalls?.length && !nativeProven(modelKey)) markNativeProven(modelKey)
          if (res.reasoning) lastReasoning = res.reasoning
          lastThinkingBlocks = res.thinkingBlocks
          // 入参统一归一后再入历史与执行（原生与文本协议两条路同一口径）：
          // 模型爱写 line_height / 把数组写成 JSON 字符串，不归一的表现是工具报成功而 meta 没写
          const roundCalls: ToolCallInfo[] = expandWrapperCalls(
            res.toolCalls?.length
              ? res.toolCalls
              : textCalls.calls.map((c, k) => ({ id: `text_${round}_${k}`, name: c.name, arguments: c.arguments }))
          ).map((tc) => ({ ...tc, arguments: normalizeToolArgs(tc.arguments, schemaByName.get(tc.name)) }))
          lastText = textCalls.cleaned
          if (!roundCalls.length) break
          // 模型要调工具：assistant(tool_calls) 入 API 历史；同轮无依赖调用并发执行，结果仍按调用顺序回填
          history.push({
            role: 'assistant',
            content: lastText || '',
            ...(res.thinkingBlocks?.length ? { thinkingBlocks: res.thinkingBlocks } : {}),
            tool_calls: roundCalls.map((t) => ({
              id: t.id,
              type: 'function' as const,
              function: { name: t.name, arguments: t.arguments }
            }))
          })
          const pending = roundCalls.map((tc) => ({ tc, cardIdx: addToolCard(tc) }))
          // 推送是外发动作，逐个确认；其余只读/工程内工具不等待确认，可并行执行
          const approvals = new Map<string, boolean>()
          for (const { tc } of pending) {
            if (PUSH_TOOLS.includes(tc.name)) approvals.set(tc.id, await requestPushConfirm(tc))
          }
          const results = await Promise.all(
            pending.map(async ({ tc, cardIdx }) => {
              if (PUSH_TOOLS.includes(tc.name) && !approvals.get(tc.id)) {
                finishToolCard(cardIdx, false, '用户取消了推送')
                return { tc, summary: '用户取消了推送。', ok: false, countsAsFailure: false }
              }
              const summary = limitToolResult(await runToolCall(tc))
              const ok = !summary.startsWith('失败：')
              finishToolCard(cardIdx, ok, summary)
              // AI 生成的整套主题入库：立刻让 App 重拉自定义主题列表，
              // 作者不用重开应用就能在该分类的调性下拉里看到它（新分类目录也会随 workspace:changed 出现）
              if (ok && tc.name === 'save_theme_preset') onCustomThemesChanged?.()
              if (ok && tc.name === 'save_outline') setOutlineSaved(true)
              return { tc, summary, ok, countsAsFailure: !PUSH_TOOLS.includes(tc.name) }
            })
          )
          for (const r of results) {
            history.push({ role: 'tool', tool_call_id: r.tc.id, content: r.summary })
            if (r.countsAsFailure) {
              outcomes.set(r.tc.name, r.ok)
              toolFails = r.ok ? 0 : toolFails + 1
            }
          }
          // 单个失败不取消同轮其他调用；连续 4 次仍失败才停止，让模型说明缺什么而不是死循环
          if (toolFails >= TOOL_FAILS_MAX) {
            history.push({
              role: 'user',
              content: '工具已连续失败多次。请停止重试，直接向用户说明哪里出了问题、需要用户提供什么信息。'
            })
            forceTextOnly = true
          }
          if (round === TOOL_ROUNDS_MAX - 2) {
            // 下一轮到上限：要求模型文本总结，不再给工具
            history.push({ role: 'user', content: '请直接用文字总结以上操作的结果与结论，不要再调用工具。' })
            forceTextOnly = true
          }
        }
        // 仍有工具以失败收尾：相关内容并未写入，明确标注（模型在这一环最容易声称「已完成」）
        const stillFailing = [...outcomes]
          .filter(([, ok]) => !ok)
          .map(([name]) => TOOL_LABELS[name] ?? name)
        // 更荒唐的一类：一个工具都没跑却声称做完了（实测回答「小结已扩充」而正文一字未变）。
        // 判据只能靠措辞 + 本轮零工具调用，宁可多标一句也别让假完成蒙过去
        const claimsWrite =
          /(正文|小结|标题|文章|工程|贴图|卡片|文件)/.test(lastText) &&
          /((已|已经)[^。\n]{0,8}(扩充|修改|改好|改完|润色|调整|更新|改写|重写|写入|落盘|落入|落到|存进|保存|加上|加好))|(写入成功|导出成功|已落入|已保存到)/.test(
            lastText
          )
        const emittedBlock = /```(article-update|tool-call|skill-install|cards-accent)/.test(lastText)
        const notes: string[] = []
        if (stillFailing.length) notes.push(`注意：本轮仍有工具失败（${stillFailing.join('、')}），相关内容未确认写入工程。`)
        else if (claimsWrite && outcomes.size === 0 && !emittedBlock)
          notes.push('注意：本轮没有执行任何工具，也没有产出修改稿卡片——上述「已完成」不可信，内容并未落到工程。')
        const note = notes.length ? `${lastText.trim() ? '\n\n' : ''}${notes.join('\n')}` : ''
        const all = [
          ...display,
          { role: 'assistant', content: lastText + note, ...(lastReasoning ? { reasoning: lastReasoning } : {}), ...(lastThinkingBlocks?.length ? { thinkingBlocks: lastThinkingBlocks } : {}), ...(typeof thinkLevel === 'string' && thinkLevel !== 'none' ? { thinkingLevel: thinkLevel } : {}) } as ChatMessage
        ]
        setMessages(all)
        await persist(all)
        // 回复尾部带 skill-install 指令：自动发起预览，弹确认卡片（降级路径的围栏协议照常生效）
        const { directive } = parseSkillDirective(lastText)
        if (directive) resolveCard(all.length - 1, directive, text)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setError(msg)
        // 供应商拒收 tools 参数（报错带 tool 字样）：只记当前这个模型，工具转文本协议
        if (/tool/i.test(msg)) markNativeToolsRejected(modelKey)
        // 失败也落盘：保留现场供取证 + 已生成的部分文本与思考
        if (lastText || lastReasoning) {
          try {
            await persist([
              ...display,
              { role: 'assistant', content: lastText, ...(lastReasoning ? { reasoning: lastReasoning } : {}), ...(typeof thinkLevel === 'string' && thinkLevel !== 'none' ? { thinkingLevel: thinkLevel } : {}) } as ChatMessage
            ])
          } catch {
            // 落盘失败不掩盖原错误
          }
        }
      } finally {
        setStreaming(false)
        abortRef.current = null
      }
    },
    [input, streaming, messages, skill, sessionSkill, webOn, onToast, persist, resolveCard, buildContext, attachImages, attachDocs, mounts, format, onApplyAccent, onApplyArticleAccent, onCustomThemesChanged, cap, thinkLevel]
  )

  const abort = useCallback(() => abortRef.current?.(), [])


  // ---- 渲染 ----

  return (
    <>
      {/* 会话条（稿 A 标注④）：临时=可切换上下文胶囊，会话选择=圆角下拉，新建/删除收成图标按钮 */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-panel-3 px-3 py-2 text-xs">
        <Chip
          on={chatBucket === '__temp__' && !!project}
          icon="message"
          onClick={() => setTempMode((v) => !v)}
          title="临时对话：不落在任何工程下的会话（存于本机 settings）"
          className="shrink-0"
        >
          临时
        </Chip>
        <select
          value={sessionId ?? ''}
          onChange={(e) => (e.target.value ? loadSession(e.target.value) : newSession())}
          className="h-[26px] min-w-0 flex-1 rounded-full border border-panel-3 bg-panel-2 px-2.5 text-[11.5px] text-ink outline-none disabled:opacity-50"
        >
          <option value="">{chatBucket === '__temp__' ? '临时对话' : '当前会话'}</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <IconButton icon="plus" onClick={newSession} title="新会话" className="shrink-0 px-1.5" />
        <IconButton
          icon="trash"
          onClick={() => void deleteSession()}
          disabled={!project || (!sessionId && messages.length === 0)}
          title="删除当前会话"
          className="shrink-0 px-1.5 hover:text-st-bad"
        />
      </div>

      {/* 消息区：min-h-0 是必须的——flex 项默认 min-height:auto 不肯缩到内容以下，
          长会话会把下方输入区顶出右栏（外层 overflow-hidden 直接裁掉），表现就是「切换会话后对话框点不动」 */}
      <div ref={listRef} className="selectable thin-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-3 text-xs">
        {messages.length === 0 && (
          <div>
            <p className="mb-2 text-ink-dim">
              自由对话，Enter 发送。默认自动带上当前正文/贴图内容，可用下方「附件」胶囊。
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => void send(PRESET_INSPIRE)}
                className="rounded-lg border border-panel-3 bg-panel-2 p-2.5 text-left hover:bg-panel-3"
              >
                <span className="inline-flex items-center gap-1.5 font-semibold text-ink"><Icon name="bulb" size={12} className="text-accent" />今日灵感</span>
                <span className="mt-1 block leading-4 text-ink-dim">结合今天日期给 5 个选题灵感</span>
              </button>
              <button
                onClick={() => void send(PRESET_TAGS)}
                disabled={!project}
                title={project ? undefined : '先打开工程'}
                className="rounded-lg border border-panel-3 bg-panel-2 p-2.5 text-left hover:bg-panel-3 disabled:opacity-40"
              >
                <span className="inline-flex items-center gap-1.5 font-semibold text-ink"><Icon name="tag" size={12} className="text-accent" />话题标签推荐</span>
                <span className="mt-1 block leading-4 text-ink-dim">按当前正文/贴图推荐发布标签</span>
              </button>
              {project && format === 'article' && (
                <button
                  onClick={() => void send(PRESET_DEOUTLINE)}
                  title="从正文提炼标题与小节结构，存入 outline.md（创作向导的大纲步会带出）"
                  className="rounded-lg border border-panel-3 bg-panel-2 p-2.5 text-left hover:bg-panel-3"
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold text-ink"><Icon name="sort" size={12} className="text-accent" />从正文反推大纲</span>
                  <span className="mt-1 block leading-4 text-ink-dim">提炼小节结构存 outline.md，不动正文</span>
                </button>
              )}
              {project && format === 'article' && (
                <button
                  onClick={() => void send(PRESET_TEARDOWN)}
                  title="五维拆解当前正文（标题钩子/开头/骨架/节奏/受众），存入 teardown.md"
                  className="rounded-lg border border-panel-3 bg-panel-2 p-2.5 text-left hover:bg-panel-3"
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold text-ink"><Icon name="compass" size={12} className="text-accent" />爆款拆解复盘</span>
                  <span className="mt-1 block leading-4 text-ink-dim">拆为什么能火，套路存 teardown.md</span>
                </button>
              )}
            </div>
            {/* 跳转入口不再与对话内动作平起平坐：收窄成链接行（执行卡四张管「在这里做」，这两个管「去哪做」） */}
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={onGoBrainstorm}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] text-ink-dim hover:bg-panel-3 hover:text-ink"
              >
                <Icon name="brain" size={12} />去脑暴 · 出选题和正文
              </button>
              <button
                onClick={onGoReview}
                disabled={!project}
                title={project ? undefined : '先打开工程'}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] text-ink-dim hover:bg-panel-3 hover:text-ink disabled:opacity-40"
              >
                <Icon name="search" size={12} />去审阅 · 审阅与爆款拆解
              </button>
            </div>
          </div>
        )}
        {messages.map((m, i) => {
          // assistant 消息剥离 skill-install / cards-accent / article-update 指令块，指令转为下方确认卡片
          const mText = contentText(m.content)
          const parsed = m.role === 'assistant' ? parseSkillDirective(mText) : null
          const accentParsed = parsed ? parseAccentDirective(parsed.cleaned) : null
          const articleParsed = accentParsed ? parseArticleUpdate(accentParsed.cleaned) : null
          const card = cards[i]
          const accentState = accentCards[i]
          const articleState = articleCards[i]
          return (
            <div key={i} className={`mb-2 flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
              {m.role === 'assistant' &&
                (m.reasoning || (streaming && i === messages.length - 1 && streamReasoning)) && (
                  <ReasoningBlock
                    text={m.reasoning || streamReasoning}
                    streaming={streaming && i === messages.length - 1 && !m.reasoning}
                    level={streaming && i === messages.length - 1 ? (typeof thinkLevel === 'string' && thinkLevel !== 'none' ? thinkLevel : undefined) : m.thinkingLevel}
                  />
                )}
              <div
                className={`max-w-[92%] break-words whitespace-pre-wrap px-3 py-2 text-[12.5px] leading-relaxed ${
                  m.role === 'user' ? 'rounded-[12px_4px_12px_12px] bg-accent/15 text-ink' : 'rounded-[4px_12px_12px_12px] bg-panel-3 text-ink'
                }`}
              >
                {(articleParsed ? articleParsed.cleaned : mText) ||
                  (streaming && i === messages.length - 1 ? '…' : '')}
                {articleParsed?.pending && (
                  <span className="block text-ink-dim"><Icon name="pencil" size={12} className="mr-1" />正在生成修改稿…</span>
                )}
              </div>
              {toolCards[i]?.length ? <ToolLogCard cards={toolCards[i]} /> : null}
              {articleParsed?.update !== undefined && (
                <div className="mt-1 max-w-[90%] rounded-lg border border-panel-3 bg-panel-2 px-2.5 py-2">
                  <p className="flex items-center gap-1.5 font-semibold text-ink"><Icon name="file" size={12} className="text-accent" />修改正文（{articleParsed.update.length} 字）</p>
                  <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-ink-dim">
                    {articleParsed.update.slice(0, 120)}…
                  </p>
                  {format !== 'article' || !onApplyArticle ? (
                    <p className="mt-1 text-ink-dim">当前工程不是文章形态，无法应用</p>
                  ) : articleState === 'done' ? (
                    <p className="mt-1 flex items-center gap-1.5 text-st-done"><Icon name="checkCircle" size={12} className="" />已应用到正文</p>
                  ) : (
                    <>
                      <button
                        onClick={() => applyArticle(i, articleParsed.update!)}
                        className="mt-1.5 rounded bg-accent px-3 py-1 text-white hover:opacity-90"
                      >
                        应用到正文
                      </button>
                    </>
                  )}
                </div>
              )}
              {accentParsed?.accent !== undefined && (
                <div className="mt-1 max-w-[90%] rounded-lg border border-panel-3 bg-panel-2 px-2.5 py-2">
                  <p className="flex items-center gap-2 font-medium text-ink">
                    <Icon name="palette" size={12} className="mr-1" />换{format === 'cards' ? '贴图' : '文章'}强调色：
                    {accentParsed.accent ? (
                      <>
                        <span className="inline-block h-4 w-4 rounded-full border border-panel-3" style={{ background: accentParsed.accent }} />
                        {accentParsed.accent}
                      </>
                    ) : (
                      '恢复默认色'
                    )}
                  </p>
                  {format === 'cards' ? (
                    !onApplyAccent ? (
                      <p className="mt-1 text-ink-dim">换色通道未就绪，无法应用</p>
                    ) : accentState === 'done' ? (
                      <p className="mt-1 flex items-center gap-1.5 text-st-done"><Icon name="checkCircle" size={12} className="" />已应用，全组重渲完成</p>
                    ) : (
                      <button
                        onClick={() => void applyAccent(i, accentParsed.accent ?? null)}
                        disabled={accentState === 'applying'}
                        className="mt-1.5 rounded bg-accent px-3 py-1 text-white hover:opacity-90 disabled:opacity-40"
                      >
                        {accentState === 'applying' ? '应用中，整组重渲…' : '应用并重渲全组'}
                      </button>
                    )
                  ) : format === 'article' && onApplyArticleAccent ? (
                    accentState === 'done' ? (
                      <p className="mt-1 flex items-center gap-1.5 text-st-done"><Icon name="checkCircle" size={12} className="" />已应用，编辑器与导出排版已跟色</p>
                    ) : (
                      <button
                        onClick={() => void applyAccent(i, accentParsed.accent ?? null)}
                        disabled={accentState === 'applying'}
                        className="mt-1.5 rounded bg-accent px-3 py-1 text-white hover:opacity-90 disabled:opacity-40"
                      >
                        {accentState === 'applying' ? '应用中…' : '应用到文章排版'}
                      </button>
                    )
                  ) : (
                    <p className="mt-1 text-ink-dim">当前未打开工程，无法应用</p>
                  )}
                </div>
              )}
              {parsed?.directive && (
                <div className="mt-1 max-w-[90%] rounded-lg border border-panel-3 bg-panel-2 px-2.5 py-2">
                  {!card && (
                    <button
                      onClick={() => resolveCard(i, parsed.directive!, userTextBefore(i))}
                      className="rounded bg-panel-3 px-2 py-1 text-ink hover:bg-panel"
                    >
                      <Icon name="package" size={12} className="mr-1" />处理这个 Skill 安装请求
                    </button>
                  )}
                  {card?.status === 'resolving' && <p className="flex items-center gap-1.5 text-ink-dim"><Icon name="spinner" size={12} className="mr-0 animate-spin" />正在获取 Skill…</p>}
                  {card?.status === 'candidates' && card.result?.candidates && (
                    <>
                      <p className="flex items-center gap-1.5 font-semibold text-ink"><Icon name="package" size={12} className="" />合集仓库发现 {card.result.candidates.length} 个 Skill，选择要安装的：</p>
                      <div className="mt-1 max-h-56 space-y-1 overflow-y-auto pr-1">
                        {card.result.candidates.map((c) => (
                          <button
                            key={c.ref}
                            onClick={() => pickCandidate(i, card, c.ref)}
                            className="block w-full rounded bg-panel-3 px-2 py-1 text-left text-ink hover:bg-panel"
                          >
                            {c.name}
                            <span className="ml-1.5 break-all text-[11px] text-ink-dim">{c.path}</span>
                          </button>
                        ))}
                      </div>
                      <div className="mt-1.5 flex gap-2">
                        <button
                          onClick={() => cancelCard(i)}
                          className="rounded bg-panel-3 px-3 py-1 text-ink-dim hover:bg-panel"
                        >
                          取消
                        </button>
                      </div>
                    </>
                  )}
                  {(card?.status === 'ready' || card?.status === 'installing') && card.result && (
                    <>
                      <p className="flex items-center gap-1.5 font-semibold text-ink"><Icon name="package" size={12} className="" />安装 Skill：{card.result.name}</p>
                      <p className="mt-0.5 break-all text-ink-dim">来源：{card.result.origin}</p>
                      {card.result.description && (
                        <p className="mt-0.5 text-ink-dim">{card.result.description}</p>
                      )}
                      <p className="mt-0.5 text-ink-dim">
                        {card.result.content.length} 字
                        {card.result.exists ? '（已存在同名 Skill，装完会覆盖）' : ''}
                      </p>
                      {card.result.scriptDep && (
                        <p className="mt-0.5 break-all text-st-bad">
                          <Icon name="alert" size={12} className="mr-1" />检测到依赖脚本执行（{card.result.scriptDep}），本应用只能注入提示词、无法执行脚本，已阻止安装
                        </p>
                      )}
                      <div className="mt-1.5 flex gap-2">
                        {!card.result.scriptDep && (
                          <button
                            onClick={() => installCard(i)}
                            disabled={card.status === 'installing'}
                            className="rounded bg-accent px-3 py-1 text-white hover:opacity-90 disabled:opacity-40"
                          >
                            {card.status === 'installing' ? '安装中…' : '安装'}
                          </button>
                        )}
                        <button
                          onClick={() => cancelCard(i)}
                          disabled={card.status === 'installing'}
                          className="rounded bg-panel-3 px-3 py-1 text-ink-dim hover:bg-panel disabled:opacity-40"
                        >
                          取消
                        </button>
                      </div>
                    </>
                  )}
                  {card?.status === 'done' && (
                    <p className="flex items-center gap-1.5 text-st-done"><Icon name="checkCircle" size={12} className="" />已安装 Skill：{card.result?.name}</p>
                  )}
                  {card?.status === 'error' && (
                    <>
                      <p className="break-all text-st-bad"><Icon name="xCircle" size={12} className="mr-1" />{card.error}</p>
                      <button
                        onClick={() => resolveCard(i, parsed.directive!, userTextBefore(i))}
                        className="mt-1 rounded bg-panel-3 px-2 py-1 text-ink hover:bg-panel"
                      >
                        重试
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
        {outlineSaved && !streaming && onGoOutlineStep && (
          <button
            onClick={onGoOutlineStep}
            className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-[11.5px] text-accent hover:bg-accent/20"
          >
            <Icon name="checkCircle" size={12} />
            大纲已存 outline.md · 去大纲步查看并拖拽重排
            <Icon name="chevronRight" size={11} />
          </button>
        )}
        {error && (
          <p className="mt-1 break-all text-st-bad">
            <Icon name="xCircle" size={12} className="mr-1" />
            {error}
            {onOpenSettings && /API Key|模型接入|模型列表|鉴权|HTTP 401|HTTP 403/.test(error) && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="ml-1.5 inline-flex items-center gap-0.5 rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 align-middle text-[11px] font-semibold text-accent hover:bg-accent/20"
              >
                去模型接入
                <Icon name="chevronRight" size={10} />
              </button>
            )}
          </p>
        )}
        {searching && <p className="mt-1 text-ink-dim"><Icon name="globe" size={12} className="mr-1" />联网搜索中…</p>}
      </div>

      {/* 推送确认卡（chat-tools v1 外发动作）：用户点了才真正执行 */}
      {pushConfirm && (
        <div className="mx-3 mb-1.5 rounded-xl border border-accent/50 bg-panel-2 p-3 shadow-[0_4px_16px_rgba(0,0,0,.18)]">
          <p className="flex items-center gap-1.5 text-[13px] font-bold text-ink">
            <Icon name="send" size={13} className="text-accent" />
            确认推送：{TOOL_LABELS[pushConfirm.tool] ?? pushConfirm.tool}
          </p>
          <p className="mt-1 break-all font-mono text-[11px] text-ink-dim">{pushConfirm.summary || '（无参数摘要）'}</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button
              size="sm"
              variant="pri"
              icon="check"
              onClick={() => {
                pushConfirm.resolve(true)
                setPushConfirm(null)
              }}
            >
              确认推送
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                pushConfirm.resolve(false)
                setPushConfirm(null)
              }}
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {/* 输入区（shrink-0：附件预览条再高也不许被压，消息区该让的是自己那一份高度） */}
      <div className="shrink-0 border-t border-panel-3 p-2">
        {/* 附件预览条 */}
        {/* 附件预览条 */}
        {(attachImages.length > 0 || attachDocs.length > 0 || mounts.length > 0) && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            {mounts.map((m) => (
              <span
                key={`mount-${m.id}`}
                title={`挂载目录：${m.path}\n只读素材库（扫描 ${m.scannedFiles} 个文件，可读文本 ${m.textFiles} 个）；源码内容会发送给模型供应商`}
                className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[10px] text-ink"
              >
                <Icon name="folder" size={12} className="text-accent" />
                {m.name.length > 14 ? m.name.slice(0, 14) + '…' : m.name}
                <span className="text-ink-dim">· {m.textFiles} 文件</span>
                <button onClick={() => removeMount(m.id)} title="卸载此目录" className="text-st-bad">
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
            {attachImages.map((img, i) => (
              <span key={`img-${i}`} className="relative inline-block">
                <img src={img.dataUrl} alt={img.name} className="h-10 w-10 rounded border border-panel-3 object-cover" />
                <button
                  onClick={() => setAttachImages((prev) => prev.filter((_, k) => k !== i))}
                  className="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-st-bad text-white"
                >
                  <Icon name="x" size={8} />
                </button>
              </span>
            ))}
            {attachDocs.map((doc, i) => (
              <span key={`doc-${i}`} className="inline-flex items-center gap-1 rounded bg-panel-3 px-1.5 py-0.5 text-[10px] text-ink-dim">
                <Icon name="file" size={12} className="mr-1" /> {doc.name.length > 12 ? doc.name.slice(0, 12) + '…' : doc.name}
                <button onClick={() => setAttachDocs((prev) => prev.filter((_, k) => k !== i))} className="text-st-bad"><Icon name="x" size={10} /></button>
              </span>
            ))}
          </div>
        )}
        {/* 输入框壳（稿 A 标注⑥）：附件/联网/上下文并进框内工具胶囊行，聚焦主色描边 + 3px 光晕 */}
        <div className={`rounded-xl ${FIELD_SHELL_CLS} bg-panel-2`}>
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            // 组合中的 Enter 是「确认候选词上屏」，不是提交：早先按 e.key==='Enter' 直接发送，
            // 中文打一句按回车确认候选，半截拼音就被当成消息发出去并清空输入框（表现为「对话框偶尔打不了字」）
            if (!shouldSubmitOnEnter(e)) return
            e.preventDefault()
            void send()
          }}
          placeholder="自由对话，Enter 发送（可附带图片/文档）"
          className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-xs leading-relaxed text-ink outline-none placeholder:text-ink-dim"
        />
        <input
          ref={attachRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.pdf,.html,.htm"
          className="hidden"
          onChange={(e) => { void addAttachments(e.target.files); e.target.value = '' }}
        />
        {/* 工具胶囊行与上方文字同一 12px 列；发送/停止键在滚动区外面，永远点得到。
            左起「＋」菜单（附件 / 挂载目录 / 调用 Skill / 联网 / 上下文），已开启项以可点取消的胶囊展示；
            「＋」与开启胶囊在窄栏可收缩，模型×思考统一浮层始终留在行内 */}
        <div className="flex min-w-0 items-center gap-1 px-3 pb-2.5">
          <ChatAddMenu
            onAttach={() => attachRef.current?.click()}
            onMountFolder={() => void pickMount()}
            webOn={webOn}
            onToggleWeb={() => setWebOn((v) => !v)}
            ctxOn={ctxOn}
            ctxAvailable={!!project}
            onToggleCtx={() => setCtxOn((v) => !v)}
            activeSkillName={sessionSkill?.name ?? null}
            onSkillChange={setSessionSkill}
            onToast={onToast}
          />
          <div ref={pillsRow.ref} data-overflow={pillsRow.overflow ? '1' : '0'} className="chip-row flex min-w-0 flex-1 items-center gap-1">
            {sessionSkill && (
              <button
                type="button"
                onClick={() => {
                  setSessionSkill(null)
                  onToast(`已取消调用 Skill：${sessionSkill.name}`)
                }}
                title={`当前对话已调用 Skill：${sessionSkill.name}（点击取消）`}
                aria-label={`取消调用 Skill：${sessionSkill.name}`}
                className="inline-flex h-[26px] max-w-[150px] shrink-0 items-center gap-1 rounded-md bg-accent/15 px-2 text-[11.5px] font-semibold text-accent transition-colors hover:bg-accent/25"
              >
                <Icon name="sparkles" size={12} className="shrink-0" />
                <span className="truncate">{sessionSkill.name}</span>
                <Icon name="x" size={10} className="shrink-0" />
              </button>
            )}
            {webOn && (
              <button
                type="button"
                onClick={() => setWebOn(false)}
                title="联网搜索已开启（点击关闭）"
                aria-label="关闭联网搜索"
                className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md bg-accent/15 px-2 text-[11.5px] font-semibold text-accent transition-colors hover:bg-accent/25"
              >
                <Icon name="globe" size={12} />
                {!pillsRow.narrow && '联网'}
                <Icon name="x" size={10} />
              </button>
            )}
            {ctxOn && project && (
              <button
                type="button"
                onClick={() => setCtxOn(false)}
                title="工程上下文已开启（点击关闭）"
                aria-label="关闭工程上下文"
                className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md bg-accent/15 px-2 text-[11.5px] font-semibold text-accent transition-colors hover:bg-accent/25"
              >
                <Icon name="book" size={12} />
                {!pillsRow.narrow && '上下文'}
                <Icon name="x" size={10} />
              </button>
            )}
            {/* 模型 × 思考统一浮层（ZCode 形态）：供应商行→子菜单、模型列表（视觉徽章+✓）、
                底部思考强度渐变滑杆；Ctrl+T 循环档位。始终可点，不影响其他面板 */}
            <ModelThinkingPill
              providers={llmAll?.providers ?? []}
              defaultProviderId={llmAll?.textProviderId ?? null}
              defaultModelLabel={textProvider ? `${textProvider.name}/${textProvider.textModel}` : ''}
              modelSel={modelSel}
              onModelChange={(v) => {
                setModelSel(v)
                void persist(messages)
              }}
              onFetchModels={fetchModels}
              cap={cap}
              thinkLevel={thinkLevel}
              onThinkChange={setThinkLevel}
              compact={pillsRow.narrow}
              direction="up"
            />
          </div>
          {streaming ? (
            <button
              onClick={abort}
              title="停止生成"
              className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-panel-3 text-st-bad hover:bg-panel"
            >
              <Icon name="square" size={13} />
            </button>
          ) : (
            <button
              onClick={() => void send()}
              disabled={!input.trim() && attachImages.length === 0 && attachDocs.length === 0}
              title="发送（Enter）"
              className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-accent text-white hover:brightness-110 disabled:opacity-40"
            >
              <Icon name="send" size={14} />
            </button>
          )}
        </div>
        </div>
      </div>
    </>
  )
}
