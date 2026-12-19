import { describe, expect, it } from 'vitest'
import {
  cardsCaptionMessages,
  categoryMessages,
  coverImageTextRule,
  coverPhotoMessages,
  chatContext,
  coverHtmlBriefMessages,
  coverHtmlMessages,
  coverPromptMessages,
  freeChatSystemPrompt,
  teardownMessages,
  titleMessages
} from '../prompts'

describe('chatContext', () => {
  it('空内容返回空串（不注入空块）', () => {
    expect(chatContext('article', '')).toBe('')
    expect(chatContext('cards', '  \n ')).toBe('')
  })

  it('正文/贴图各带对应标注，内容去首尾空白', () => {
    const a = chatContext('article', '\n# 标题\n正文段落\n')
    expect(a).toContain('正文 article.md')
    expect(a).toContain('<工程上下文')
    expect(a).toContain('# 标题\n正文段落')
    expect(a.endsWith('</工程上下文>\n')).toBe(true)

    const c = chatContext('cards', '格式：公众号贴图')
    expect(c).toContain('贴图卡片文案 cards.json')
  })
})

describe('coverHtmlMessages（路径三：AI 写封面 HTML）', () => {
  const text = coverHtmlMessages('深色科技风，一台老电脑开机', null, null).map((m) => m.content).join('\n')

  it('画布按传入尺寸锁死，并禁掉整页高度写法', () => {
    expect(text).toContain('width:1175px;height:500px;margin:0;overflow:hidden')
    expect(text).toContain('禁止 height:100vh')
  })

  it('写清后台只采纳横图、1:1 从右侧裁走（否则模型会把关键信息放左下）', () => {
    expect(text).toContain('只采纳这一张横图')
    expect(text).toContain('从横图**右侧**裁走')
  })

  it('改一版时把上一版源码带进上下文', () => {
    const edit = coverHtmlMessages('标题再大一点', '<html>旧版</html>', null).map((m) => m.content).join('\n')
    expect(edit).toContain('<现有源码>')
    expect(edit).toContain('<html>旧版</html>')
  })
})

describe('coverPhotoMessages（纯图成图那条路的「从正文提取」）', () => {
  const text = coverPhotoMessages('# 标题\n\n正文', null, '#0d9488').map((m) => m.content).join('\n')

  it('要一张自足的封面画面：不留白给字、横版 2.35:1、不自己编标题', () => {
    expect(text).toContain('本身就是封面')
    expect(text).toContain('不要为文字预留空白')
    expect(text).toContain('2.35:1')
    expect(text).toContain('不要写任何标题文案')
  })

  it('与模板那条分工不串：模板提示词要求左侧留白，这条明确不许留白', () => {
    const forTemplate = coverPromptMessages('# 标题\n\n正文', null).map((m) => m.content).join('\n')
    expect(forTemplate).toContain('左侧三分之二保持安静留白')
    expect(text).toContain('不要为文字预留空白')
  })
})

describe('coverImageTextRule（画面内文字逐字钉死）', () => {
  it('有标题时逐字给到模型，并限定只许这两行', () => {
    const rule = coverImageTextRule('28天科学早睡计划', '入睡每3天提前15分钟')
    expect(rule).toContain('「28天科学早睡计划」')
    expect(rule).toContain('「入睡每3天提前15分钟」')
    expect(rule).toContain('逐字照抄')
    expect(rule).toContain('不出现任何其他文字')
  })

  it('没有标题时退回纯图：画面里一个字母都不许有', () => {
    expect(coverImageTextRule()).toContain('不出现任何文字')
    expect(coverImageTextRule('   ')).toContain('不出现任何文字')
  })
})

describe('coverHtmlBriefMessages（HTML 直渲那条路的「从正文提取」）', () => {
  const text = coverHtmlBriefMessages('# 标题\n\n正文', null, '#0d9488').map((m) => m.content).join('\n')

  it('出的是设计指令：要标题文案与配色，且明确不是生图提示词', () => {
    expect(text).toContain('封面设计指令')
    expect(text).toContain('不是生图提示词')
    expect(text).toContain('主标题文案')
    expect(text).toContain('#0d9488')
  })

  it('与生图那条分工不串：生图提示词禁止画面出现文字，设计指令反而要求写标题', () => {
    const gen = coverPromptMessages('# 标题\n\n正文', null).map((m) => m.content).join('\n')
    expect(gen).toContain('不出现任何文字')
    expect(text).not.toContain('不出现任何文字')
  })
})

describe('freeChatSystemPrompt', () => {
  it('声明了工程上下文由系统自动附带，避免模型说没看到内容', () => {
    const p = freeChatSystemPrompt(null)
    expect(p).toContain('<工程上下文>')
    expect(p).toContain('不要说「没看到内容」')
  })
})

describe('cardsCaptionMessages', () => {
  it('携带卡片文案，要求话题标签且只输出纯文本', () => {
    const msgs = cardsCaptionMessages('[卡片JSON]', 'xhs', null)
    const user = msgs[1].content
    expect(user).toContain('[卡片JSON]')
    expect(user).toContain('#话题')
    expect(user).toContain('纯文本')
  })

  it('公众号/小红书标签数量与风格不同', () => {
    const xhs = cardsCaptionMessages('x', 'xhs', null)[1].content
    const wechat = cardsCaptionMessages('x', 'wechat', null)[1].content
    expect(xhs).toContain('8-10 个')
    expect(wechat).toContain('3-5 个')
  })
})

describe('teardownMessages（爆款拆解）', () => {
  const msgs = teardownMessages('# 三万块买什么车\n\n正文……', '拆解风格 Skill 全文')

  it('文章进 user 消息、Skill 进 system；报告分区与骨架行约定齐全', () => {
    expect(msgs[0].role).toBe('system')
    expect(msgs[0].content).toContain('拆解风格 Skill 全文')
    expect(msgs[1].content).toContain('# 三万块买什么车')
    for (const section of ['标题与钩子', '开头三行', '结构骨架', '情绪与节奏', '选题与受众', '可复用套路'])
      expect(msgs[1].content).toContain(section)
    // 骨架行是 save_outline 转换闭环的锚点，写法必须稳定
    expect(msgs[1].content).toContain('- 骨架：')
  })

  it('防幻觉口径在：判断不了的维度如实写「看不出」', () => {
    expect(msgs[1].content).toContain('看不出')
  })

  it('超长文章全文传入，固定截断交给主进程按模型窗口压缩', () => {
    const long = teardownMessages('x'.repeat(20000), null)
    expect(long[1].content).toContain('x'.repeat(20000))
  })
})

describe('长文输入预算', () => {
  it('标题、三类封面与分类都能读到旧截断点之后的尾部信息', () => {
    const article = '正文'.repeat(4000) + '\n尾部独特结论：不可忽视'
    for (const messages of [
      titleMessages(article, null),
      coverPromptMessages(article, null),
      coverPhotoMessages(article, null),
      coverHtmlBriefMessages(article, null),
      categoryMessages(article, null)
    ]) {
      expect(messages[1].content).toContain('尾部独特结论：不可忽视')
    }
  })
})
