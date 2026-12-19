import type { ArticleTheme, ChatMessage, WebSearchResult } from './types'
import { PROJECT_CATEGORIES, UNCATEGORIZED } from './categories'

/**
 * 副驾驶五能力提示词（M5；M8 移入 shared 供主进程无头能力核复用）
 * 输出契约尽量结构化：脑暴/标题走 JSON 围栏，生成/修改/审阅走受限 markdown 子集
 */

const SUBSET_RULES = `文章只允许使用以下 markdown 子集：
- 标题：# ## ###（最多三级）
- 段落与 **加粗**
- 引用：> 开头
- 分隔线：---
- 需要配图的位置插入单独一行：<!-- fig-suggest: 详细画面描述 | 简短图注 -->
  画面描述 30-60 字：写清主体、场景、构图视角、情绪氛围，紧扣所在段落内容，抽象概念落到具体可画的视觉元素；图注 10 字内
禁止使用列表、代码块、斜体、表格、链接。正文用中文口语化表达。`

export function systemPrompt(skillContent: string | null): string {
  const now = new Date()
  const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()]
  let base = `你是一位公众号图文创作副驾驶，帮助作者脑暴选题、撰写文章、修改润色、审阅打磨、起标题。始终用中文回答，语言简洁不客套。
当前时间：${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 星期${week} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}。涉及时效性内容请以此为准，不要使用训练数据里过时的时间认知。`
  if (skillContent) {
    base += `\n\n以下是挂载的写作风格 Skill，创作时必须遵循其中的风格与方法论：\n<skill>\n${skillContent}\n</skill>`
  }
  return base
}

/**
 * 自由对话专用系统提示：在通用提示基础上追加「对话安装 Skill」指令协议（M9 反馈迭代）
 * 模型识别到安装意图时输出 skill-install 指令块，渲染层解析后弹确认卡片落地执行
 * @param opts.toolsAvailable 本轮有可执行工具时，局部改正文走 patch_article，
 *        article-update 全文围栏只留给整篇重写——否则两条规则打架，模型每次都重贴全文
 */
export function freeChatSystemPrompt(
  skillContent: string | null,
  opts?: { toolsAvailable?: boolean }
): string {
  return `${systemPrompt(skillContent)}

每轮用户消息前可能自动附带 <工程上下文>（作者当前打开工程的正文或贴图卡片文案，系统自动附上，不是作者粘贴的）。回答与内容相关的问题时直接参考它，不要说「没看到内容」或让作者再发一遍。

你运行在「立格编辑器」桌面应用内，它有一个 Skill 技能库（skills/<名称>/SKILL.md）。当用户明确要求把某个 Skill 添加/安装/下载到编辑器时，先用一两句话说明这个 Skill 是什么，然后在回复最末尾单独输出一个指令块，格式严格如下（JSON 单行）：
\`\`\`skill-install
{"source":"github","ref":"owner/repo 或完整链接","name":"可选目录名"}
\`\`\`
规则：
- source 四选一：github（GitHub 仓库名或链接）/ url（指向 .md 文件的直链）/ path（用户给的本地绝对路径）/ inline（用户把 SKILL.md 内容直接粘在对话里）
- inline 时必须给 name（英文短横线小写）且不要复述粘贴内容，系统会直接取用户消息原文；其余来源必须给 ref
- 多 Skill 合集仓库（一个仓库装了多个 skill）给仓库引用即可，应用会自动列出仓库内的 SKILL.md 让作者挑选；知道具体路径时优先给该 SKILL.md 的 blob 链接更快
- 只在用户明确请求安装时输出指令块；闲聊提到某个 skill 不算；一次只输出一个指令块
- 输出指令块后不要再跟任何文字，系统会在界面上展示确认卡片由用户点击安装

当作者明确要求换强调色/配色（如「换成橙色系」「强调色改红色」）时，用一句话说明选色理由，然后在回复最末尾单独输出：
\`\`\`cards-accent
{"accent":"#ff6b35"}
\`\`\`
规则：accent 只能是十六进制色值（#rrggbb）或字符串 default（恢复默认色）；贴图工程会重渲染整组贴图，文章工程会给正文排版换色（标题装饰线/引用边线/加粗词颜色，导出与推送同步跟色）；只在用户明确要求换色时输出；一次只输出一个；输出后不要再跟文字，系统会展示确认卡片由用户点击应用。

当作者的工程是文章形态（工程上下文是正文 article.md）且明确要求修改正文（如「给小标题加序号」「把第二段改短」「润色一下」）时，${opts?.toolsAvailable ? '局部改动（改一句、某段压短、加序号、润色某节）一律改用 patch_article 精准替换（old 取原文里唯一的那一段），不要把全文贴回对话；只有整篇重写或大幅结构调整才用下面的全文指令块' : '先用一两句话说明改了什么，然后在回复最末尾单独输出指令块，里面是修改后的完整正文'}：
\`\`\`article-update
# 修改后的完整正文 markdown
\`\`\`
规则：
- ${opts?.toolsAvailable ? '用全文指令块时必须基于工程上下文输出修改后的整篇正文，未改动的段落原样保留' : '必须基于工程上下文里的正文输出修改后的全文，未改动的段落原样保留，不要只输出改动部分'}
- 只允许 markdown 子集：# ## ### 标题、段落与 **加粗**、> 引用、--- 分隔线；禁止列表/代码块/斜体/表格/链接
- 图片行（![…](…)）和注释行（<!-- caption/figure-source/gallery/fig-suggest/motion … -->）逐字保留在原位置，不得增删改
- 只在用户明确要求修改正文时输出；讨论、提建议、问意见都不算；一次只输出一个指令块
- 输出指令块后不要再跟文字，系统会展示确认卡片由用户点击应用到编辑器`
}

/** 对话自动附带的工程上下文块：正文或贴图文案（只拼当轮 API 请求，不进可见历史/落盘会话） */
export function chatContext(kind: 'article' | 'cards', body: string): string {
  if (!body.trim()) return ''
  const label = kind === 'article' ? '正文 article.md' : '贴图卡片文案 cards.json'
  return `<工程上下文 说明="作者当前打开工程的${label}，系统自动附带">
${body.trim()}
</工程上下文>
`
}

/** 联网搜索结果→提示词上下文块（空结果返回空串）；带发布时间/正文节选时一并呈现 */
export function webContext(results: WebSearchResult[]): string {
  if (results.length === 0) return ''
  const items = results
    .map((r, i) => {
      const date = r.date ? `（发布时间：${r.date}）` : '（发布时间未知）'
      const body = r.content ? `${r.snippet}\n页面正文节选：${r.content}` : r.snippet
      return `${i + 1}. ${r.title}${date}\n${body}\n来源：${r.url}`
    })
    .join('\n\n')
  return `\n<联网搜索结果>\n${items}\n</联网搜索结果>\n以上是刚刚检索到的实时资讯，优先基于它们回答时效性问题；引用时可注明来源。\n`
}

/** 脑暴：素材 → 选题卡 JSON（web 为可选联网搜索结果） */
export function brainstormMessages(
  material: string,
  userAsk: string,
  skill: string | null,
  web: WebSearchResult[] = []
): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请基于以下素材脑暴 5 个公众号选题。${userAsk ? `补充要求：${userAsk}` : ''}
${webContext(web)}
<素材>
${material || '（无素材，请根据补充要求与联网结果自由发挥）'}
</素材>

严格输出一个 \`\`\`json 围栏包裹的数组，每个元素形如：
{"title":"选题标题","angle":"切入角度","audience":"目标读者","score":8,"reason":"为什么可能爆"}
score 为 1-10 的爆款潜力分。围栏外不要输出任何其他文字。`
    }
  ]
}

/** 生成第一步：大纲（web 为可选联网搜索结果） */
export function outlineMessages(
  ask: string,
  material: string,
  skill: string | null,
  web: WebSearchResult[] = []
): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请为下面的选题写一份公众号文章大纲（只要大纲，不要正文）：

选题/要求：${ask}
${webContext(web)}${material ? `\n参考素材：\n${material}\n` : ''}
输出格式：markdown，一级标题为拟定文章标题，然后 4-8 个二级标题小节，每节下用一两句话说明写什么。`
    }
  ]
}

/** 生成第二步：按确认的大纲出全文（流式落编辑器） */
export function fullArticleMessages(outline: string, skill: string | null): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请按以下大纲撰写完整的公众号文章。

<大纲>
${outline}
</大纲>

${SUBSET_RULES}

直接输出文章正文（以 # 文章标题开头），不要任何解释或围栏。全文 1500-3000 字，至少插入 3 处 fig-suggest 配图占位。`
    }
  ]
}

/** 修改：选中片段 + 指令 → 只回改写结果 */
export function modifyMessages(selection: string, instruction: string, skill: string | null): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请按指令改写下面这段文字。只输出改写后的文字本身，不要解释、不要围栏、不要引号包裹。保持原有的 markdown 语法风格。

指令：${instruction}

<原文>
${selection}
</原文>`
    }
  ]
}

/** 审阅：全文或选段 → 结构化报告（写入 review.md）；web 为可选联网搜索结果，事实核验以它为准 */
export function reviewMessages(
  article: string,
  skill: string | null,
  selection?: string,
  web: WebSearchResult[] = []
): ChatMessage[] {
  const factRule = web.length > 0
    ? '事实核验以上方联网搜索结果为准，但搜索结果本身也可能滞后或互相冲突：留意每条结果里的发布时间，优先采信时间最新的；若结果与文章说法冲突且无法确认孰新孰旧，不要断言文章有错，标注「建议人工核实」并附上冲突双方的说法与来源。'
    : '你的训练数据可能滞后，对时效性事实（版本号、发布时间、最新数据）不要断言有错，标注「建议人工核实」即可。'
  if (selection?.trim()) {
    return [
      { role: 'system', content: systemPrompt(skill) },
      {
        role: 'user',
        content: `请只审阅以下选段（摘自一篇公众号文章，全文其余部分不用管），输出结构化审阅报告。
${webContext(web)}
<选段>
${selection}
</选段>

${factRule}
输出 markdown 报告，第一行为「# 选段审阅报告」，必须包含这些二级标题分区：## 总评、## 问题清单、## 修改建议。
指出具体问题时，先用单独一行「> 原文：摘录的原文片段」引用（摘录 10-30 字，必须与选段逐字一致），再给出问题说明与改法。总评给出 1-10 分。`
      }
    ]
  }
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请审阅以下公众号文章，输出结构化审阅报告。
${webContext(web)}
<文章>
${article}
</文章>

${factRule}
输出 markdown 报告，必须包含这些二级标题分区：## 总评、## 结构问题、## 事实与逻辑、## 风格与表达、## 修改建议。
指出具体问题时，先用单独一行「> 原文：摘录的原文片段」引用（摘录 10-30 字，必须与原文逐字一致），再给出问题说明与改法。总评给出 1-10 分。`
    }
  ]
}

/** 爆款拆解：一篇图文（竞品或自己的成文）→ 五维拆解报告（入 teardown.md） */
export function teardownMessages(article: string, skill: string | null): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请拆解以下图文（判断它为什么能成爆款的机制，不做泛泛夸奖），输出结构化拆解报告。

<文章>
${article}
</文章>

输出 markdown 报告，第一行为「# 爆款拆解」，必须包含这些二级标题分区：
## 标题与钩子（标题用了什么公式：数字/悬念/对比/身份点名，钩子词是哪个，字数节奏）
## 开头三行（怎么留人：冲突/反常识/利益承诺/场景代入，逐行指出手法）
## 结构骨架（小节序列一节一行：小节名 + 该节承担的功能——铺垫/给证据/转折/收束）
## 情绪与节奏（情绪曲线怎么走、金句放在哪、转折点在第几节、段落长短的呼吸感）
## 选题与受众（踩中什么情绪/热点/身份认同，写给谁、替谁说话）
## 可复用套路（3 条以内，每条一行「套路：怎么用」；最后用 "- 骨架：" 开头给一行可迁移的小节序列，照它换题就能写新文）

判断不了的维度如实写「看不出」，不要编造机制。`
    }
  ]
}

/** 标题：全文 → 候选打分 JSON（入 project.json） */
export function titleMessages(article: string, skill: string | null): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请为以下公众号文章起 6 个标题候选并打分。

<文章>
${article}
</文章>

严格输出一个 \`\`\`json 围栏包裹的数组，每个元素形如：
{"text":"标题","score":8.5,"reason":"好在哪/风险"}
score 为 1-10 分（可一位小数），按分数从高到低排列。围栏外不要输出任何其他文字。`
    }
  ]
}

/** 封面：通读正文提取关键信息 → 横版封面生图提示词（纯文本，用户可在界面二次编辑后再生图）。
 *  accent 传入时让底图调色板跟随封面强调色——底图与文字版式同一色相家族，合成后不打架 */
export function coverPromptMessages(article: string, skill: string | null, accent?: string): ChatMessage[] {
  const palette = accent
    ? `色彩搭配：以 ${accent} 为视觉锚点展开同色系/互补色系，整体调色与封面版式的强调色协调`
    : '色彩现代明快'
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请通读下面的公众号文章，提取主题与最有画面感的关键信息（核心场景、主体对象、情绪基调），为它写一段公众号横版封面插画的生图提示词。

<文章>
${article}
</文章>

提示词 80-150 字一段话，按以下四个字段的自然顺序组织（不要写字段名，融成连贯的一段话）：
1. 主体与场景：紧扣文章关键信息的核心画面，不要只复述标题
2. 构图：主体与视觉重心放在画面**右侧约三分之一**处，左侧三分之二保持安静留白（渐变、虚化或同色系低对比细节）——封面文字压在左侧，主体居中会与文字打架；上下各留少量余量（会裁成 2.35:1 头图与 1:1 方图两种规格，方图取右侧主体）
3. 艺术风格与视角：插画/摄影/3D 等风格与镜头视角
4. ${palette}
硬性要求：画面中不出现任何文字、字母、字幕或水印。
只输出提示词本身一段话，不要解释、不要引号、不要围栏`
    }
  ]
}

/** 项目分类：通读内容从预设分类里选一个（只输出分类名，渲染层做容错匹配） */
export function categoryMessages(source: string, skill: string | null): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `下面是一个公众号图文工程的内容，请判断它最适合归入哪个预设分类。

候选分类：${PROJECT_CATEGORIES.join(' / ')}

<内容>
${source}
</内容>

只输出最合适的那一个分类名本身（例如「${PROJECT_CATEGORIES[0]}」），不要输出任何其他文字、标点或解释；若都不贴切，输出「${UNCATEGORIZED}」。`
    }
  ]
}

/** 排版优化：不改内容，只整理排版（段落/小标题/重点加粗/分隔）；视觉层可打包同一次输出。
 *  alignTheme = 主题对齐模式：视觉层以分类绑定主题为准，模型只重排文字结构、禁止出 <theme> 围栏 */
export function polishLayoutMessages(
  article: string,
  skill: string | null,
  theme?: ArticleTheme | null,
  alignTheme = false
): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请对以下公众号文章做【排版优化】，要求：
- 不改写内容本身：不增删观点与事实，不换词造句（错别字可修）
- 长段拆短：每段不超过 3-4 行，一段只说一件事
- 结构清晰：合理增补/调整 ## 二级标题与 ### 三级标题，节奏拖沓处可加 --- 分隔线
- 重点突出：关键句用 **加粗**，金句可改成 > 引用，但全文加粗不超过 8 处
- 保留所有 <!-- fig-suggest: ... --> 占位行、<!-- motion: {...} --> 动效行与图片语法，位置可微调到更合适的段落间

${SUBSET_RULES}
${
  theme
    ? alignTheme
      ? `
【视觉层：主题对齐模式】本文的视觉层由分类绑定的主题统一定义，当前生效值如下（作者看到的观感就是这套）：
${JSON.stringify(theme)}
本次排版优化【禁止】输出 <theme> 围栏、禁止改任何视觉参数——你的职责是让文字结构贴合这套主题的表达范式：
- 标题层级规范：# 全文只用一个（主标题）、## 分节、### 细分；主题的标题装饰与序号会自动渲染到这些层级上
- 该突出的金句用 > 引用（主题有专门的引用形态）、关键词用 **加粗**
- 视觉呈现不归你管：不要试图改颜色/字体/间距，也不要在文末附带任何参数
`
      : `
【视觉层可选】当前排版调性参数如下（正文与作者都看不见它，只为让你判断是否需要微调）：
${JSON.stringify(theme)}
仅当你判断某个视觉参数确实更适合这篇内容时，才在全文**末尾**追加一个 <theme> 围栏，里面是单个 JSON 对象，只写需要改的键：
<theme>
{ "lineHeight": 2.1, "quoteStyle": "card", "pGap": 24 }
</theme>
可用键（值需自洽：hex 颜色如 #0f766e；lineHeight 1.5-3；pGap/imgRadius/bodyRadius 0-48/0-40/0-40；字号 10-40）：
accent、bodyFontSize、headingFontSize、bodyAlign(indent|flush|center)、headingAlign(center|left)、h1Style(bar|pill|underline|banner)、h1Bg(报头横幅底色，配 banner)、h2Style(leftbar|block|underline|plain)、h2Num、h3Mark(diamond|dot|none)、bodyBg(十六进制或 none)、pageBg(页面纸底，正文卡之下的纸色)、fontFamily、lineHeight、letterSpacing(如 0.02em)、pGap、bodyText、headingColor、quoteStyle(leftbar|card|quotes|dashcard)、quoteBorder、hrStyle(line|dot|long)、strongStyle(color|highlight|plain)、strongBg、strongColor、imgRadius、imgStyle(inset|fullwidth|half)、imgFrame(none|line|shadow)、imgGap、captionAlign(center|left)、bodyRadius、bodyPadding(如 '20px 22px')、tableStyle(bordered|striped|plain)、tableHeaderBg、tableBorder、tableHeaderText、h2Bg
内容不需要动视觉层时，不要输出 <theme> 围栏——宁缺勿滥。`
    : ''
}

<文章>
${article}
</文章>

直接输出排版后的全文（以 # 文章标题开头），除上述 <theme> 围栏外不要任何解释、结语或代码围栏。`
    }
  ]
}

/** 按审阅报告修订：只输出「原文→替换」补丁对，本地精准覆盖，不重写全文 */
export function applyReviewMessages(article: string, review: string, skill: string | null): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请根据审阅报告，为以下公众号文章生成精准修订补丁。不要重写全文，只针对报告点名的问题输出修改对。要求：
- 输出严格的 JSON 数组，每项为 {"old": "待替换的原文片段", "new": "替换后的片段"}
- old 必须与文章逐字一致（含标点与 markdown 语法），且在全文中唯一；若有重复风险就多包一句上下文
- 逐条落实报告指出的问题；无法核实的事实问题改为稳妥表述；报告未点名的部分不要出补丁
- 保留 <!-- fig-suggest: ... --> 占位行、<!-- motion: {...} --> 动效行与图片语法，除非报告明确要求修改
- new 仅限排版子集：标题/段落/**加粗**/图片，不引入列表、代码块等其它语法

<文章>
${article}
</文章>

<审阅报告>
${review}
</审阅报告>

只输出 JSON 数组本身（以 [ 开头、] 结尾），不要任何解释或代码围栏。`
    }
  ]
}

/** AI 生图提示词优化（M9 反馈）：回读正文定位语境，把简短配图描述扩写成详细无歧义的文生图提示词 */
export function imagePromptMessages(desc: string, article: string, skill: string | null): ChatMessage[] {
  const context = article.trim()
    ? `这张图是下面文章的配图，先通读正文、定位这张图所在的语境，让画面呼应文章主题与该段落内容：

<正文>
${article.trim()}
</正文>

`
    : ''
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `${context}请把下面这句配图描述扩写成一段详细的文生图提示词（100-200 字）：

<描述>
${desc}
</描述>

要求：
- 写清主体（是什么、数量、动作）、场景环境、构图视角、艺术风格、光线与配色、材质细节
- 消除歧义：多义词换成具体表述，抽象概念落到具体可画的视觉元素
- 画面中不要出现文字、字幕、水印（生图模型渲染文字容易出错）
- 风格与公众号配图定位协调：干净、现代、主体突出
- 只输出提示词本身一段话，不要解释、不要引号、不要围栏`
    }
  ]
}

/** 代码绘图（M6）：配图描述 → 自包含单文件 HTML（离屏渲染成 PNG 插入正文） */
export function figureHtmlMessages(desc: string, prevHtml: string | null, skill: string | null): ChatMessage[] {
  const task = prevHtml
    ? `请按以下要求修改现有图表 HTML：${desc}\n\n<现有源码>\n${prevHtml}\n</现有源码>`
    : `请为公众号文章配图编写一个图表页面：${desc}`
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `${task}

硬性要求：
- 输出完整的单文件 HTML（<!DOCTYPE html> 开头），样式全部内联，不引用任何外部资源（无 CDN、无网络字体、无外链图片），需要绘图能力用原生 Canvas/SVG/CSS 手写
- 画布尺寸固定：body 零边距（margin:0），根容器宽 900px，高度由内容自然撑开（目标 500–750px，接近 4:3 到 16:10 的横图），背景用浅色或深色纯色块，保证截图后直接可用
- 严禁 height:100vh / min-height:100vh / 整页垂直居中；内容从顶部自然向下排，图形区域要填满根容器宽度，不留大片空白；图例放顶部或底部横排，不要挤在右侧窄列
- 中文字体声明用系统字体栈（"Microsoft YaHei", sans-serif）；数据标注清晰可读，配色克制协调
- 所有动画禁用（页面加载完即为最终画面，会被离屏截图）
- 只输出 HTML 源码本身，不要任何解释或代码围栏`
    }
  ]
}

/**
 * 纯图成图那条路：写一张**自足**的封面画面，不是给文字让位的素材。
 * 与 coverPromptMessages 的关键区别：那条要求「左侧三分之二留白」，这条要求画面铺满、主体可居中。
 * 画面里的字**不由这段提示词描述**——标题文案由 coverImageTextRule 单独、逐字追加，
 * 让模型自己去"安排标题"必然写错字或改写文案。
 */
export function coverPhotoMessages(article: string, skill: string | null, accent?: string): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请通读下面的公众号文章，为它写一段**完整的封面画面**生图提示词（这张图本身就是封面）。

<文章>
${article}
</文章>

提示词 80-150 字一段话，按顺序说清（不要写字段名，融成连贯一段）：
1. 主体与场景：紧扣文章最有画面感的关键信息，主体可以居中或铺满画面，**不要为文字预留空白**
2. 构图与视角：横版 2.35:1 的完整构图，上下留一点余量（会被裁成 2.35:1 与 1:1 两种规格）；
   如果画面左上方有较空的区域，顺带说明"左侧适合压一组大字"即可，不要写具体标题文字
3. 艺术风格：插画 / 摄影 / 3D 等风格与镜头视角，整体调性贴合文章
4. 配色：${accent ? `以 ${accent} 为主色或点缀色展开` : '说明主色调'}
硬性要求：这段只描述画面本身，**不要写任何标题文案、不要复述文章标题**（标题会由应用单独逐字追加）；
不要描述水印、字幕条或拼贴式留白。
只输出提示词本身一段话，不要解释、不要引号、不要围栏`
    }
  ]
}

/**
 * 画面内文字规则（纯图成图那条路）：标题与副标题**逐字**给到模型，不让它自己发挥。
 * 现在的中文生图模型写字已经能看，但它仍然会"改写"标题——所以这里只负责把字钉死，
 * 并明确除这两行外不许再出现任何文字。
 * 没有标题时退回"不许出现文字"，与旧行为一致。
 */
export function coverImageTextRule(title?: string, subtitle?: string): string {
  const t = title?.trim()
  const sub = subtitle?.trim()
  if (!t) return '画面中不出现任何文字、字母、数字或水印。'
  const lines = sub ? `标题「${t}」，其下方一行副标题「${sub}」` : `标题「${t}」`
  return (
    `画面中用粗壮的无衬线中文字体写上${lines}：逐字照抄、不许改字或漏字，字要大而清晰、与底色对比足够；` +
    // 1:1 缩略图从这张横图里裁，宽度只有画布高度的 42%——字必须收在左 40% 内才裁得全，
    // 实测让模型自由排，标题会铺到 58% 宽，方图必然切字
    '标题与副标题排成上下一组、整组文字的最右端不超过画面宽度的 35%（约三分之一略多），起点离左边缘留一点边距，右侧大幅留给画面主体；字号按这个宽度自动收，不许压到主体上；' +
    `除这${sub ? '两' : '一'}行外，不出现任何其他文字、字母、水印或装饰性字幕。`
  )
}

/** HTML 直渲那条路的「从正文提取」：通读正文 → 一段封面设计指令（喂给 coverHtmlMessages，不是生图提示词）。
 *  与 coverPromptMessages 的区别：这条允许并鼓励写明标题文案、角标、装饰元素与配色，因为最终画面由 HTML 排出来。 */
export function coverHtmlBriefMessages(article: string, skill: string | null, accent?: string): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请通读下面的公众号文章，为它写一段**封面设计指令**（交给另一个模型直接写 HTML 封面，不是生图提示词）。

<文章>
${article}
</文章>

指令 60-140 字一段话，按顺序说清这几点（融成连贯一段，不要写字段名、不要分点）：
1. 封面主标题文案（可直接用文章标题或它的更短更狠的版本）与可选副标题/角标文字
2. 版式气质：左文右画面 / 大字居中 / 杂志留白 / 数据感等，选一种并说清文字与画面各占哪半边
3. 画面元素：从文章里挑 1-3 个最有辨识度的具象事物或图形母题（可用 CSS/SVG 画的形状，如卡片、进度条、网格、光斑）
4. 配色：${accent ? `以 ${accent} 为强调色，说明底色走深还是走浅` : '说明底色走深还是走浅、强调色用在哪'}
只输出这段指令本身，不要解释、不要引号、不要围栏。`
    }
  ]
}

/** 封面自定义 HTML 直渲（路径三）：描述 → 单文件封面 HTML，交给 cover:renderHtml 截图。
 *  与 figureHtmlMessages 的区别：封面是**锁死画布**的（离屏按 w×h 截图，量内容尺寸的逻辑不参与），
 *  且要守公众号封面的两条硬事实——后台只采纳 2.35:1 横图，1:1 是它从横图裁的。 */
export function coverHtmlMessages(
  desc: string,
  prevHtml: string | null,
  skill: string | null,
  size: { w: number; h: number } = { w: 1175, h: 500 }
): ChatMessage[] {
  const task = prevHtml
    ? `请按以下要求修改现有封面 HTML：${desc}\n\n<现有源码>\n${prevHtml}\n</现有源码>`
    : `请为公众号文章设计一张封面图，写成页面：${desc}`
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `${task}

硬性要求：
- 完整单文件 HTML（<!DOCTYPE html> 开头），样式全部内联；不引用任何外部资源（无 CDN、无网络字体、无外链图片），绘图用原生 CSS/SVG/Canvas 手写
- 画布锁死 ${size.w}×${size.h}px：html 与 body 都写 width:${size.w}px;height:${size.h}px;margin:0;overflow:hidden，内容铺满整幅，禁止 height:100vh 与整页垂直居中
- 这是 ${size.w / size.h >= 2 ? '2.35:1 横版头图' : '封面'}：公众号后台只采纳这一张横图，信息流与分享位的 1:1 由它从横图**右侧**裁走——所以主体与最抓眼的元素放右侧约三分之一，左侧给标题文字，别把关键信息压在左下边角
- 标题中文用系统字体栈（"Microsoft YaHei", "PingFang SC", sans-serif），字号要大要粗（大字 ≤ 画布高 ÷ 3 行数为宜），文字与底色对比足够；文字直接写进 HTML，不要生成图片里的假字
- 禁用一切动画与过渡（加载完成即最终画面，会被离屏截图）
- 只输出 HTML 源码本身，不要任何解释或代码围栏`
    }
  ]
}

// ---------- 贴图（图片卡片）三向互转 ----------

const CARD_STYLE_RULES: Record<'wechat' | 'xhs', string> = {
  wechat:
    '风格：公众号图片消息。文案书面、克制、有信息量，不用 emoji、不带话题标签，尾卡用一句总结或金句收束',
  xhs: '风格：小红书图文。文案口语化、热情直接，适当用 emoji，封面标题要有钩子感，尾卡正文最后一行放 3-5 个话题标签（#开头、空格分隔）'
}

const CARD_JSON_RULES = `输出 JSON 数组，每张卡片一个对象：
[{"kind": "standard", "tag": "封面角标", "title": "卡片标题", "body": "正文要点，\\n 分行", "bgPrompt": "背图画面描述"}]
- kind 只能是 standard / steps / quote / data：standard 为普通要点；steps 用于有先后顺序的操作或流程；quote 用于原文中确有依据的金句或结论；data 用于有明确数字的数据卡。第一张封面固定 standard，最后一张可用 standard 或 quote，中间卡按语义选择，不要整组都是同一种内容卡
- 第一张是封面卡：title 为主标题（≤20 字），body 为一两行副标题；tag 为 4-8 字角标，紧扣主题（如「续航真相」「硬核科普」），忌用「干货分享」这类万能词；其余卡 tag 留空串
- 中间 4-7 张内容卡：每张一个要点，title ≤16 字，body 2-5 短行、全卡 ≤80 字，重点词用 **加粗**
- steps 的 body 每行一个步骤并保持原文顺序；quote 不得虚构名人引语或原文没有的观点；data 的 body 第一行只放核心数字与单位，后续行写清统计口径/时间/比较对象，数字必须能在原文找到，禁止编造或换算成原文没有的数据
- 最后一张是尾卡：总结收束
- bgPrompt：20-40 字的抽象/场景画面描述，不含任何文字元素，整组色调风格统一；背图只是氛围底图，不承担信息
只输出 JSON 数组本身（以 [ 开头、] 结尾），不要任何解释或代码围栏。`

/** 贴图生成：大纲或文章全文 → 卡片组 JSON */
export function cardsMessages(
  source: string,
  sourceKind: '大纲' | '文章',
  format: 'wechat' | 'xhs',
  skill: string | null
): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `请把下面这份${sourceKind}提炼成一组图片卡片（竖版 3:4，逐张翻看）：

<${sourceKind}>
${source}
</${sourceKind}>

${CARD_STYLE_RULES[format]}

转换规则：
- 先按原文标题、小节和论证顺序拆成结构，再逐张成卡；封面回答「这组图讲什么」，中间卡保留关键因果、步骤、数字与限制条件，尾卡收束，不要把原文压缩成彼此重复的泛化口号
- 事实保真优先：不得新增原文没有的数据、引语、案例或结论；原文信息不足以组成步骤卡/数据卡时使用 standard
- 卡片之间应形成连续阅读节奏，避免每张都重复文章标题；一张装不下时优先拆卡，不靠缩小字号硬塞

${CARD_JSON_RULES}`
    }
  ]
}

/** 贴图 → 文章：卡片文案扩写成完整公众号正文（进现有编辑器流程） */
export function cardsToArticleMessages(cardsText: string, skill: string | null): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `下面是一组图片卡片的文案（按顺序），请扩写成一篇完整的公众号文章，保持原有观点与结构，补充过渡、例证与细节：

<卡片文案>
${cardsText}
</卡片文案>

${SUBSET_RULES}

直接输出文章正文（以 # 文章标题开头），不要任何解释或围栏。全文 1500-3000 字，至少插入 3 处 fig-suggest 配图占位。`
    }
  ]
}

/** 贴图互转：公众号风 ⇄ 小红书风文案改写（张数不变，bgPrompt 照抄保留背图） */
export function cardsRestyleMessages(
  cardsText: string,
  target: 'wechat' | 'xhs',
  skill: string | null
): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `下面是一组图片卡片文案，请改写成另一种平台风格，张数与顺序不变，每张的 kind 与 bgPrompt 原样照抄：

<卡片文案>
${cardsText}
</卡片文案>

${CARD_STYLE_RULES[target]}

${CARD_JSON_RULES}`
    }
  ]
}

/** 贴图审阅：逐张点评文案与排版密度 → 结构化报告（写入 cards-review.md） */
export function cardsReviewMessages(
  cardsText: string,
  format: 'wechat' | 'xhs',
  skill: string | null
): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `下面是一组图片卡片文案（竖版 3:4，逐张翻看），请逐张审阅并输出结构化报告。

<卡片文案>
${cardsText}
</卡片文案>

${CARD_STYLE_RULES[format]}

审阅维度：
- 文案：封面钩子够不够、角标是否贴题、每张要点是否精炼有记忆点、前后是否重复拗口、尾卡收束是否有力
- 卡型：steps 是否真有先后顺序、quote 是否确有原文依据、data 首行是否为核心数字且保留统计口径；不匹配的卡建议改为 standard
- 排版密度：单张正文超过 5 行或 80 字会拥挤，建议拆卡或删减；只有 1-2 短行会显得空、字小，应建议「文字大小调到 120-150%」或补一行要点
- 背图：bgPrompt 是否与该卡内容呼应、整组色调是否统一；画面偏暗的应建议勾选「深色底反白」

输出 markdown 报告，第一行为「# 贴图审阅报告」，必须包含这些二级标题分区：## 总评、## 逐张点评、## 修改建议。
逐张点评里每张用「### 第 N 张」开头（第 1 张是封面），没问题的张一句带过；排版类建议（文字大小/深色反白/拆卡）要明确写出可直接手动操作的做法。总评给出 1-10 分。`
    }
  ]
}

/** 贴图 → 发布配文：按平台风格生成带话题标签的发图文案（纯文本，发布时直接复制） */
export function cardsCaptionMessages(
  cardsText: string,
  format: 'wechat' | 'xhs',
  skill: string | null
): ChatMessage[] {
  const style =
    format === 'xhs'
      ? '小红书笔记风：口语活泼、适当用 emoji，正文 80-150 字，结尾另起一行给 8-10 个 #话题 标签（空格分隔，热门与长尾搭配）'
      : '公众号发图风：书面克制、不用 emoji 堆砌，正文 60-120 字，结尾另起一行给 3-5 个 #话题 标签（空格分隔）'
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `下面是一组即将发布的图片卡片文案（按顺序），请为这次发图写一段发布配文：

<卡片文案>
${cardsText}
</卡片文案>

要求：
- ${style}
- 开头一句要能勾住人，点出看完这组图的收获；不复述卡片原句
- 话题标签紧贴内容主题，不编造不相关的热词
- 只输出配文本身（纯文本，不要 markdown 标记、不要代码块、不要任何解释）`
    }
  ]
}

/** 贴图 AI 优化：平台风格不变，逐张润色标题/要点，封面角标换成贴题文案；带审阅报告则逐条落实 */
export function cardsRefineMessages(
  cardsText: string,
  format: 'wechat' | 'xhs',
  skill: string | null,
  review?: string
): ChatMessage[] {
  const task = review?.trim()
    ? `请按下面的审阅报告逐条落实文案类修改（排版类建议如文字大小、深色反白由作者手动处理，不用管），报告未点名的张保持原样；张数与顺序不变，每张的 kind 与 bgPrompt 原样照抄：

<审阅报告>
${review.trim()}
</审阅报告>`
    : `请在不改变平台风格的前提下逐张优化：标题更抓人、要点更精炼有记忆点，修正拗口或重复的表达；张数与顺序不变，每张的 kind 与 bgPrompt 原样照抄：`
  return [
    { role: 'system', content: systemPrompt(skill) },
    {
      role: 'user',
      content: `下面是一组图片卡片文案。${task}

<卡片文案>
${cardsText}
</卡片文案>

${CARD_STYLE_RULES[format]}

${CARD_JSON_RULES}`
    }
  ]
}
