import { describe, it, expect } from 'vitest'
import {
  CARD_H,
  CARD_W,
  autoFontScale,
  buildAiCardPrompt,
  buildCardBgPrompt,
  cardHtml,
  cardsPlainText,
  hexToRgba,
  isHexColor,
  normalizeDeck,
  parseAccentDirective,
  parseCardItems,
  type CardDeck,
  type CardItem
} from '../cards'

const card = (patch: Partial<CardItem> = {}): CardItem => ({
  title: '标题',
  body: '第一行\n第二行',
  bgPrompt: '',
  bgImage: '',
  png: '',
  ...patch
})

describe('parseCardItems', () => {
  it('围栏包裹的 JSON 数组能解析，产物字段补空', () => {
    const text = '```json\n[{"tag":"续航真相","title":"封面","body":"副标题","bgPrompt":"暖色渐变"}]\n```'
    const cards = parseCardItems(text)
    expect(cards).toHaveLength(1)
    expect(cards![0]).toEqual({ tag: '续航真相', title: '封面', body: '副标题', bgPrompt: '暖色渐变', bgImage: '', png: '' })
  })

  it('缺字段/非字符串字段兜底为空串', () => {
    const cards = parseCardItems('[{"title":"只有标题","bgPrompt":123}]')
    expect(cards![0].tag).toBe('')
    expect(cards![0].body).toBe('')
    expect(cards![0].bgPrompt).toBe('')
  })

  it('过滤 title 和 body 都为空的卡片；全空返回 null', () => {
    expect(parseCardItems('[{"title":"","body":""},{"title":"有效"}]')).toHaveLength(1)
    expect(parseCardItems('[{"bgPrompt":"只有背图描述"}]')).toBeNull()
  })

  it('非 JSON 输出返回 null', () => {
    expect(parseCardItems('抱歉，我无法生成')).toBeNull()
  })

  it('合法卡型透传，standard 与非法卡型回退为缺省要点卡', () => {
    const cards = parseCardItems('[{"title":"步骤","body":"一\\n二","kind":"steps"},{"title":"普通","kind":"standard"},{"title":"未知","kind":"poster"}]')
    expect(cards?.[0].kind).toBe('steps')
    expect(cards?.[1].kind).toBeUndefined()
    expect(cards?.[2].kind).toBeUndefined()
  })
})

describe('cardsPlainText', () => {
  it('只留文案字段，本地产物路径不外传，tag 缺省补空串', () => {
    const text = cardsPlainText([card({ bgImage: 'assets/b.png', png: 'cards/wechat/card-1.png' })])
    const parsed = JSON.parse(text) as Record<string, string>[]
    expect(parsed[0]).toEqual({ tag: '', kind: 'standard', title: '标题', body: '第一行\n第二行', bgPrompt: '' })
    expect(text).not.toContain('card-1.png')
  })
})

describe('cardHtml', () => {
  it('固定画布尺寸与页面骨架', () => {
    const html = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(html).toContain(`width: ${CARD_W}px`)
    expect(html).toContain(`height: ${CARD_H}px`)
    expect(html.startsWith('<!doctype html>')).toBe(true)
  })

  it('步骤卡自动编号，金句卡与数据卡使用独立版式，封面不套用内容卡型', () => {
    const opts = { format: 'wechat' as const, index: 1, total: 4, bgSrc: '' }
    const steps = cardHtml(card({ kind: 'steps' }), opts)
    const quote = cardHtml(card({ kind: 'quote', body: '真正重要的是结论' }), opts)
    const data = cardHtml(card({ kind: 'data', body: '68%\n2026 年样本统计' }), opts)
    const cover = cardHtml(card({ kind: 'data' }), { ...opts, index: 0 })
    expect(steps).toContain('data-kind="steps"')
    expect(steps).toContain('01</span>')
    expect(quote).toContain('data-kind="quote"')
    expect(quote).toContain('>“</div>')
    expect(data).toContain('data-kind="data"')
    expect(data).toContain('KEY DATA')
    expect(data).toContain('68%')
    expect(cover).toContain('data-kind="cover"')
    expect(cover).not.toContain('KEY DATA')
  })

  it('标题转义、正文分行且 **加粗** 还原为 <b>', () => {
    const html = cardHtml(card({ title: 'a<b>&c', body: '重点 **词** 强调\n\n第二行' }), {
      format: 'wechat',
      index: 1,
      total: 3,
      bgSrc: ''
    })
    expect(html).toContain('a&lt;b&gt;&amp;c')
    expect(html).toContain('重点 <b>词</b> 强调')
    expect(html).toContain('第二行')
  })

  it('公众号风：0 号封面版式无页码，内容卡带页码', () => {
    const coverHtml = cardHtml(card(), { format: 'wechat', index: 0, total: 7, bgSrc: '' })
    const bodyHtml = cardHtml(card(), { format: 'wechat', index: 1, total: 7, bgSrc: '' })
    expect(coverHtml).not.toContain('01 / 07')
    expect(bodyHtml).toContain('02 / 07')
  })

  it('小红书风：不再输出底部页码圆点（排序交给平台）', () => {
    const html = cardHtml(card(), { format: 'xhs', index: 2, total: 5, bgSrc: '' })
    expect(html).not.toContain('border-radius: 8px')
  })

  it('背图透出强度反算遮罩浓度，缺省 15', () => {
    const strong = cardHtml(card({ bgOpacity: 40 }), { format: 'wechat', index: 1, total: 3, bgSrc: '../assets/b.png' })
    expect(strong).toContain('rgba(246, 242, 234, 0.60)')
    const fallback = cardHtml(card(), { format: 'xhs', index: 1, total: 3, bgSrc: '../assets/b.png' })
    expect(fallback).toContain('rgba(255, 255, 255, 0.85)')
  })

  it('封面角标：有 tag 用自定义文案，留空兜底平台默认', () => {
    const custom = cardHtml(card({ tag: '续航真相' }), { format: 'xhs', index: 0, total: 3, bgSrc: '' })
    expect(custom).toContain('✦ 续航真相 ✦')
    const fallbackXhs = cardHtml(card(), { format: 'xhs', index: 0, total: 3, bgSrc: '' })
    expect(fallbackXhs).toContain('✦ 干货分享 ✦')
    const fallbackWechat = cardHtml(card(), { format: 'wechat', index: 0, total: 3, bgSrc: '' })
    expect(fallbackWechat).toContain('图 文 卡 片')
  })

  it('深色底反白：底色变深、文字切浅色配色板', () => {
    const wcDark = cardHtml(card({ dark: true }), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(wcDark).toContain('#221f1a')
    expect(wcDark).toContain('#f4efe4')
    const xhsDark = cardHtml(card({ dark: true }), { format: 'xhs', index: 1, total: 3, bgSrc: '' })
    expect(xhsDark).toContain('rgba(30, 27, 34, 0.88)')
    // 遮罩也切深色：不再用浅色 rgba 基底
    const wcDarkBg = cardHtml(card({ dark: true }), { format: 'wechat', index: 1, total: 3, bgSrc: '../assets/b.png' })
    expect(wcDarkBg).toContain('rgba(24, 21, 17, 0.85)')
  })

  it('文字大小：fontScale 手动值优先，未设按内容量自适应，超界夹取到 80-150', () => {
    // 默认卡内容少（2 行 8 字）→ 自适应 120，h2 60×1.2=72
    const base = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(base).toContain('font-size: 72px')
    const big = cardHtml(card({ fontScale: 150 }), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(big).toContain('font-size: 90px')
    // 200 超上限按 150 算，50 低于下限按 80 算
    const over = cardHtml(card({ fontScale: 200 }), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(over).toContain('font-size: 90px')
    const under = cardHtml(card({ fontScale: 50 }), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(under).toContain('font-size: 48px')
  })

  it('内容卡整块垂直居中，不再堆在左上角', () => {
    const wc = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(wc).toContain('justify-content: center')
    const xhs = cardHtml(card(), { format: 'xhs', index: 1, total: 3, bgSrc: '' })
    expect(xhs).toContain('justify-content: center')
  })

  it('bgSrc 非空时插入背图与遮罩，空则不插', () => {
    const withBg = cardHtml(card(), { format: 'xhs', index: 0, total: 3, bgSrc: '../assets/card-bg-1.png' })
    const noBg = cardHtml(card(), { format: 'xhs', index: 0, total: 3, bgSrc: '' })
    expect(withBg).toContain('<img class="bg" src="../assets/card-bg-1.png"')
    expect(withBg).toContain('class="veil"')
    expect(noBg).not.toContain('class="bg"')
    expect(noBg).not.toContain('class="veil"')
  })

  it('背图按透出强度反向虚化：默认柔焦，拉满则原样透出', () => {
    const soft = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '../assets/b.png' })
    expect(soft).toContain('filter: blur(5.1px) saturate(0.94)')
    const clear = cardHtml(card({ bgOpacity: 100 }), { format: 'wechat', index: 1, total: 3, bgSrc: '../assets/b.png' })
    expect(clear).not.toContain('filter: blur')
  })

  it('公众号风角标框线：四角 L 形页角，非整圈边框', () => {
    const html = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(html).toContain('border-left: 3px solid')
    expect(html).not.toContain('border: 3px solid')
  })

  it('强调色覆盖：公众号页码/色条、小红书角标/色条/划线跟随，非法值回默认', () => {
    const wc = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '', accent: '#16a085' })
    expect(wc).toContain('color: #16a085')
    expect(wc).not.toContain('#b0803c')
    const xhs = cardHtml(card(), { format: 'xhs', index: 1, total: 3, bgSrc: '', accent: '#16a085' })
    expect(xhs).toContain('background: #16a085')
    // 标题荧光笔划线用半透明衍生色
    expect(xhs).toContain('rgba(22, 160, 133, 0.3)')
    const bad = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '', accent: 'red' })
    expect(bad).toContain('#b0803c')
  })

  it('加粗词上强调色：b 选择器用覆盖色，缺省用平台默认色', () => {
    const custom = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '', accent: '#ff6b35' })
    expect(custom).toContain('b { color: #ff6b35; }')
    const wcDefault = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(wcDefault).toContain('b { color: #b0803c; }')
    const xhsDark = cardHtml(card({ dark: true }), { format: 'xhs', index: 1, total: 3, bgSrc: '' })
    expect(xhsDark).toContain('b { color: #ff5c85; }')
  })

  it('要点序号：内容卡每行前加 01/02 编号，封面卡不生效', () => {
    const body = cardHtml(card({ numbered: true }), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(body).toContain('>01</span>第一行')
    expect(body).toContain('>02</span>第二行')
    const cover = cardHtml(card({ numbered: true }), { format: 'xhs', index: 0, total: 3, bgSrc: '' })
    expect(cover).not.toContain('>01</span>')
  })

  it('溢出保护：页内自带缩字脚本，最终系数写到 __cardZoom 供主进程回读', () => {
    const html = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(html).toContain('scrollHeight > box.clientHeight')
    expect(html).toContain('style.zoom')
    expect(html).toContain('window.__cardZoom = z')
  })

  it('衬线点缀：公众号眉标用宋体系栈、页码用衬线数字栈，小红书不引入（口语气质用无衬线）', () => {
    const cover = cardHtml(card(), { format: 'wechat', index: 0, total: 3, bgSrc: '' })
    expect(cover).toContain('Noto Serif SC')
    const body = cardHtml(card(), { format: 'wechat', index: 1, total: 3, bgSrc: '' })
    expect(body).toContain('Georgia')
    const xhs = cardHtml(card(), { format: 'xhs', index: 0, total: 3, bgSrc: '' })
    expect(xhs).not.toContain('Noto Serif SC')
    expect(xhs).not.toContain('Georgia')
  })
})

describe('buildCardBgPrompt', () => {
  it('bgPrompt 原文入词，补 3:4 竖版、留白构图与禁文字约束', () => {
    const p = buildCardBgPrompt({ bgPrompt: '清晨窗台上的咖啡与笔记本', dark: false }, 'wechat')
    expect(p).toContain('竖版 3:4')
    expect(p).toContain('画面：清晨窗台上的咖啡与笔记本')
    expect(p).toContain('负空间')
    expect(p).toContain('不得出现任何文字')
    expect(p).toContain('水印')
  })

  it('bgPrompt 有值时不注入平台色相词——色相交给画面描述，只补色相无关的品质词', () => {
    const wcLight = buildCardBgPrompt({ bgPrompt: '深海蓝色海底世界，光束穿透水面', dark: false }, 'wechat')
    expect(wcLight).not.toContain('米白暖纸调')
    expect(wcLight).not.toContain('色调：')
    expect(wcLight).toContain('低饱和')
    expect(wcLight).toContain('低对比')
    // 深色卡不压低对比（夜色氛围需要光比），改带明度提示
    const wcDark = buildCardBgPrompt({ bgPrompt: '夜色书桌', dark: true }, 'wechat')
    expect(wcDark).not.toContain('深棕暗调')
    expect(wcDark).not.toContain('低对比')
    expect(wcDark).toContain('明度压暗')
  })

  it('bgPrompt 留空时才兜底平台调性词（含色相），浅色深色各归其位', () => {
    const wcLight = buildCardBgPrompt({ bgPrompt: '', dark: false }, 'wechat')
    expect(wcLight).toContain('米白暖纸调')
    const wcDark = buildCardBgPrompt({ bgPrompt: '   ', dark: true }, 'wechat')
    expect(wcDark).toContain('深棕暗调')
    const xhsLight = buildCardBgPrompt({ bgPrompt: '', dark: false }, 'xhs')
    expect(xhsLight).toContain('柔粉奶油调')
    const xhsDark = buildCardBgPrompt({ bgPrompt: '', dark: true }, 'xhs')
    expect(xhsDark).toContain('深紫夜调')
    // 兜底路径同样带禁文字与留白约束，永不出空 prompt
    expect(xhsDark).toContain('负空间')
    expect(xhsDark).toContain('水印')
  })
})

describe('buildAiCardPrompt', () => {
  it('标题与要点逐级入词，交代字号层级与禁乱码约束', () => {
    const p = buildAiCardPrompt({ title: '存钱第一步', body: '先存再花\n别信月底剩多少', bgPrompt: '' }, 'xhs')
    expect(p).toContain('竖版 3:4')
    expect(p).toContain('标题「存钱第一步」')
    expect(p).toContain('要点「先存再花；别信月底剩多少」')
    expect(p).toContain('字号明显小于标题')
    expect(p).toContain('无乱码')
  })

  it('bgPrompt 有值作风格，留空兜底平台调性', () => {
    const styled = buildAiCardPrompt({ title: 'T', body: 'a', bgPrompt: '莫兰迪色静物' }, 'wechat')
    expect(styled).toContain('莫兰迪色静物')
    const fallback = buildAiCardPrompt({ title: 'T', body: 'a', bgPrompt: '' }, 'wechat')
    expect(fallback).toContain('米白暖纸调')
    const xhs = buildAiCardPrompt({ title: 'T', body: '', bgPrompt: '' }, 'xhs')
    expect(xhs).toContain('柔粉奶油调')
    // 无要点时不输出「要点」段
    expect(xhs).not.toContain('要点「')
  })
})

describe('normalizeDeck', () => {
  // 构造带白名单外字段的原始 JSON（模拟手写/旧版本/损坏数据的容错路径）
  const rawCard = (extra: Record<string, unknown> = {}): unknown => ({
    tag: '角标',
    kind: 'quote',
    title: '标题',
    body: '正文',
    bgPrompt: '画面',
    bgImage: 'assets/a.png',
    bgOpacity: 30,
    dark: true,
    fontScale: 110,
    numbered: true,
    mode: 'ai',
    aiImage: 'assets/b.png',
    designHtml: '<div>设计稿</div>',
    renderedZoom: 0.85,
    png: 'cards/xhs/card-1.png',
    hackerField: 'x',
    fontScaleTypo: '110',
    ...extra
  })

  it('白名单字段逐项透传，白名单外字段与类型不符字段丢弃', () => {
    const deck = normalizeDeck({ format: 'xhs', accent: '#16a085', caption: '配文', cards: [rawCard()] as CardItem[] })
    expect(deck).toEqual({
      format: 'xhs',
      accent: '#16a085',
      caption: '配文',
      cards: [
        {
          tag: '角标',
          kind: 'quote',
          title: '标题',
          body: '正文',
          bgPrompt: '画面',
          bgImage: 'assets/a.png',
          bgOpacity: 30,
          dark: true,
          fontScale: 110,
          numbered: true,
          mode: 'ai',
          aiImage: 'assets/b.png',
          designHtml: '<div>设计稿</div>',
          renderedZoom: 0.85,
          png: 'cards/xhs/card-1.png'
        }
      ]
    })
  })

  it('类型不符的数值/布尔/枚举字段兜底丢弃，字符串字段补空串', () => {
    const deck = normalizeDeck({
      cards: [
        {
          tag: 123,
          kind: 'poster',
          title: '标题',
          bgOpacity: '30',
          dark: 'yes',
          fontScale: null,
          numbered: 0,
          mode: 'layout-typo',
          renderedZoom: '0.8'
        }
      ] as unknown as CardItem[]
    })
    expect(deck!.cards[0]).toEqual({
      tag: '',
      kind: undefined,
      title: '标题',
      body: '',
      bgPrompt: '',
      bgImage: '',
      bgOpacity: undefined,
      dark: undefined,
      fontScale: undefined,
      numbered: undefined,
      mode: undefined,
      aiImage: '',
      designHtml: '',
      renderedZoom: undefined,
      png: ''
    })
  })

  it('format 非法回 wechat；accent/caption 空串归 undefined；cards 非数组返回 null', () => {
    expect(normalizeDeck({ format: 'red' as CardDeck['format'], cards: [] })!.format).toBe('wechat')
    expect(normalizeDeck({ accent: '', cards: [] })!.accent).toBeUndefined()
    expect(normalizeDeck({ caption: '', cards: [] })!.caption).toBeUndefined()
    expect(normalizeDeck({ cards: 'oops' as unknown as CardItem[] })).toBeNull()
    expect(normalizeDeck({})).toBeNull()
    // 设计态枚举透传：mode=design + designHtml 白名单重建后原样保留（设计卡可只有 HTML 稿，
    // 其余字段落盘即空串——字面量补齐 CardItem 必填字段，运行时 normalize 原样透传）
    expect(
      normalizeDeck({
        cards: [{ mode: 'design', designHtml: '<b>x</b>', title: '', body: '', bgPrompt: '', bgImage: '', png: '' }]
      })!.cards[0]
    ).toMatchObject({
      mode: 'design',
      designHtml: '<b>x</b>'
    })
  })
})

describe('autoFontScale', () => {
  it('内容越少字号初值越大，内容多保持 100', () => {
    expect(autoFontScale({ title: '短', body: '一行' })).toBe(120)
    expect(autoFontScale({ title: '标题', body: '第一行要点内容\n第二行要点内容\n第三行要点内容' })).toBe(110)
    expect(autoFontScale({ title: '标题', body: '要点\n'.repeat(6) })).toBe(100)
    expect(autoFontScale({ title: '标题', body: '很长的要点内容一直写'.repeat(12) })).toBe(100)
  })
})

describe('颜色工具', () => {
  it('isHexColor 校验 #rgb/#rrggbb，拒绝其它', () => {
    expect(isHexColor('#ff6b35')).toBe(true)
    expect(isHexColor('#f63')).toBe(true)
    expect(isHexColor('red')).toBe(false)
    expect(isHexColor('#ff6b3')).toBe(false)
    expect(isHexColor('')).toBe(false)
  })

  it('hexToRgba 转换与非法入参容错', () => {
    expect(hexToRgba('#ff2e63', 0.38)).toBe('rgba(255, 46, 99, 0.38)')
    expect(hexToRgba('#f63', 1)).toBe('rgba(255, 102, 51, 1)')
    expect(hexToRgba('oops', 0.5)).toBeNull()
  })
})

describe('parseAccentDirective', () => {
  it('解析指令块并从可见文本剥离', () => {
    const text = '橙色更有活力。\n```cards-accent\n{"accent":"#ff6b35"}\n```'
    const { cleaned, accent } = parseAccentDirective(text)
    expect(accent).toBe('#ff6b35')
    expect(cleaned).toBe('橙色更有活力。')
  })

  it('default 表示恢复平台默认（accent 为 null）', () => {
    const { accent } = parseAccentDirective('好的。\n```cards-accent\n{"accent":"default"}\n```')
    expect(accent).toBeNull()
  })

  it('无指令/非法色值/JSON 损坏都静默容错（accent 为 undefined）', () => {
    expect(parseAccentDirective('普通回复').accent).toBeUndefined()
    expect(parseAccentDirective('```cards-accent\n{"accent":"红色"}\n```').accent).toBeUndefined()
    expect(parseAccentDirective('```cards-accent\n{oops\n```').accent).toBeUndefined()
    // 剥离仍生效，坏指令不污染可见文本
    expect(parseAccentDirective('回复\n```cards-accent\n{oops\n```').cleaned).toBe('回复')
  })
})
