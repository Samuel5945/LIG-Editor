/**
 * 本地文件夹挂载（只读素材库）mountStore：
 * - 扫描过滤：跳过构建/依赖/隐藏目录、锁文件、超大文件、密钥类文件，只留文本源码/文档/配置
 * - 速览内容：统计 + README 摘录 + 清单摘录 + 目录文件列表，不泄漏敏感内容
 * - 工具读取：路径必须落在挂载目录内（拒绝 ..、绝对路径、符号链接逃逸、忽略/敏感文件）
 * - 搜索 / 列目录 / 卸载后的报错
 */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isSensitiveName,
  listMounts,
  mountFolder,
  mountedListDirTool,
  mountedOverviewTool,
  mountedReadFileTool,
  mountedSearchFilesTool,
  removeMount,
  resetMountsForTest
} from '../mountStore'

let base = ''
let proj = ''

function write(rel: string, content: string): void {
  const abs = join(proj, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content)
}

beforeEach(() => {
  resetMountsForTest()
  base = mkdtempSync(join(tmpdir(), 'lig-mount-'))
  proj = join(base, 'lig-mouse')
  mkdirSync(proj, { recursive: true })
  write('README.md', '# LigMouse\n\nPowerToys 鼠标指针美化插件，用 Hook 接管指针绘制。')
  write('package.json', '{"name":"lig-mouse","version":"1.0.0"}')
  write('package-lock.json', '{"lockfileVersion":3}')
  write('.env', 'API_KEY=super-secret-value')
  write('secrets.json', '{"token":"super-secret-value"}')
  write('big.txt', 'x'.repeat(600 * 1024))
  write('logo.png', 'not-really-png-binary')
  write('src/main.cs', 'class Hook {\n  void Draw() {}\n  // cursor hook\n}')
  write('src/view.xaml', '<UserControl />')
  write('docs/guide.md', '# Guide\nHow to install.\nCURSOR hook usage.')
  write('node_modules/pkg/index.js', 'module.exports = "node_modules-should-be-skipped"')
  write('bin/Debug/app.dll', 'binary')
  write('.github/workflows/ci.yml', 'name: ci')
  writeFileSync(join(base, 'outside.txt'), 'outside file content')
})

afterEach(() => {
  resetMountsForTest()
  rmSync(base, { recursive: true, force: true })
})

describe('mountFolder 扫描与速览', () => {
  it('只收文本源码/文档/配置，跳过隐藏/依赖/构建目录、锁文件、超大文件与密钥类文件', () => {
    const info = mountFolder(proj)
    expect(info.name).toBe('lig-mouse')
    // 根目录 7 个文件（README/package/package-lock/.env/secrets/big/logo）+ src 2 + docs 1
    expect(info.scannedFiles).toBe(10)
    expect(info.textFiles).toBe(5) // README.md、package.json、src/main.cs、src/view.xaml、docs/guide.md
    expect(info.skippedFiles).toBe(5) // package-lock、.env、secrets.json、big.txt、logo.png
    expect(info.overviewTruncated).toBe(false)
    expect(info.scanTruncated).toBe(false)
  })

  it('速览含 README 摘录、清单摘录与目录列表，不含敏感或忽略目录内容', () => {
    const info = mountFolder(proj)
    expect(info.overview).toContain('# 项目速览：lig-mouse')
    expect(info.overview).toContain('PowerToys 鼠标指针美化插件')
    expect(info.overview).toContain('"name":"lig-mouse"')
    expect(info.overview).toContain('src/：main.cs、view.xaml')
    expect(info.overview).toContain('docs/：guide.md')
    expect(info.overview).not.toContain('super-secret-value')
    expect(info.overview).not.toContain('node_modules-should-be-skipped')
    expect(info.overview).not.toContain('ci.yml')
  })

  it('同路径重复挂载返回同一条目；卸载后目录消失', () => {
    const a = mountFolder(proj)
    const b = mountFolder(proj)
    expect(b.id).toBe(a.id)
    expect(listMounts()).toHaveLength(1)
    removeMount(a.id)
    expect(listMounts()).toHaveLength(0)
  })

  it('敏感文件名判断覆盖 .env / 密钥扩展名 / secret|credential 命名', () => {
    expect(isSensitiveName('.env')).toBe(true)
    expect(isSensitiveName('.env.local')).toBe(true)
    expect(isSensitiveName('server.pem')).toBe(true)
    expect(isSensitiveName('app.private.key')).toBe(true)
    expect(isSensitiveName('client_secrets.json')).toBe(true)
    expect(isSensitiveName('main.cs')).toBe(false)
    expect(isSensitiveName('tokenizer.ts')).toBe(false)
  })
})

describe('只读工具', () => {
  it('mounted_overview 返回速览与提示', () => {
    mountFolder(proj)
    const out = mountedOverviewTool({})
    expect(out).toContain('# 项目速览：lig-mouse')
    expect(out).toContain('mounted_read_file')
    expect(out).not.toContain('super-secret-value')
  })

  it('mounted_list_dir 列出根目录与子目录，忽略项不出现', () => {
    mountFolder(proj)
    const root = mountedListDirTool({})
    expect(root).toContain('src/')
    expect(root).toContain('docs/')
    expect(root).toContain('README.md')
    expect(root).not.toContain('node_modules')
    expect(root).not.toContain('.env')
    expect(root).not.toContain('secrets.json')
    expect(root).not.toContain('package-lock.json')
    const sub = mountedListDirTool({ path: 'src' })
    expect(sub).toContain('main.cs')
    expect(sub).toContain('view.xaml')
  })

  it('mounted_read_file 返回带行号区间，支持续读提示', () => {
    mountFolder(proj)
    const all = mountedReadFileTool({ path: 'src/main.cs' })
    expect(all).toContain('1: class Hook {')
    expect(all).toContain('2:   void Draw() {}')
    expect(all).toContain('3:   // cursor hook')
    const part = mountedReadFileTool({ path: 'src/main.cs', start_line: 2, end_line: 2 })
    expect(part).toContain('第 2-2 行 / 共 4 行')
    expect(part).toContain('2:   void Draw() {}')
    expect(part).not.toContain('1: class Hook')
    expect(part).toContain('start_line=3')
  })

  it('路径越界与敏感/忽略文件一律拒绝', () => {
    mountFolder(proj)
    expect(() => mountedReadFileTool({ path: '../outside.txt' })).toThrow(/越界/)
    expect(() => mountedReadFileTool({ path: join(base, 'outside.txt') })).toThrow(/相对路径/)
    expect(() => mountedReadFileTool({ path: '.env' })).toThrow(/隐藏/)
    expect(() => mountedReadFileTool({ path: '.github/workflows/ci.yml' })).toThrow(/隐藏/)
    expect(() => mountedReadFileTool({ path: 'secrets.json' })).toThrow(/密钥|凭据/)
    expect(() => mountedReadFileTool({ path: 'node_modules/pkg/index.js' })).toThrow(/忽略/)
    expect(() => mountedReadFileTool({ path: 'big.txt' })).toThrow(/过大/)
    expect(() => mountedReadFileTool({ path: 'logo.png' })).toThrow(/不支持/)
    expect(() => mountedReadFileTool({ path: 'src' })).toThrow(/目录/)
    expect(() => mountedReadFileTool({ path: 'nope.ts' })).toThrow(/不存在/)
  })

  it('符号链接指向目录外时拒绝读取', () => {
    try {
      symlinkSync(join(base, 'outside.txt'), join(proj, 'link.txt'))
    } catch {
      return // Windows 无符号链接权限时跳过
    }
    mountFolder(proj)
    expect(() => mountedReadFileTool({ path: 'link.txt' })).toThrow(/越界/)
  })

  it('mounted_search_files 不区分大小写检索、支持 path 限定与无结果提示', () => {
    mountFolder(proj)
    const out = mountedSearchFilesTool({ query: 'hook' })
    expect(out).toContain('src/main.cs:3: // cursor hook')
    expect(out).toContain('docs/guide.md:3: CURSOR hook usage.')
    expect(out).toContain('README.md:3:')
    expect(out).not.toContain('super-secret-value')
    const scoped = mountedSearchFilesTool({ query: 'hook', path: 'src' })
    expect(scoped).toContain('src/main.cs')
    expect(scoped).not.toContain('docs/guide.md')
    const cs = mountedSearchFilesTool({ query: 'Hook', case_sensitive: true })
    expect(cs).toContain('src/main.cs:1: class Hook')
    const none = mountedSearchFilesTool({ query: 'zzz-not-found' })
    expect(none).toContain('没有找到')
    const capped = mountedSearchFilesTool({ query: 'o', max_results: 1 })
    expect(capped).toMatch(/达到上限|只检索/)
  })

  it('未挂载或卸载后调用工具给出明确提示；多挂载需指明 mount', () => {
    expect(() => mountedListDirTool({})).toThrow(/尚未挂载/)
    const a = mountFolder(proj)
    const other = join(base, 'other-proj')
    mkdirSync(other)
    writeFileSync(join(other, 'a.md'), 'hello')
    mountFolder(other)
    expect(() => mountedReadFileTool({ path: 'README.md' })).toThrow(/多个目录/)
    expect(mountedReadFileTool({ path: 'README.md', mount: 'lig-mouse' })).toContain('LigMouse')
    expect(mountedReadFileTool({ path: 'a.md', mount: 'm2' })).toContain('hello')
    removeMount(a.id)
    expect(() => mountedOverviewTool({ mount: 'lig-mouse' })).toThrow(/没找到挂载目录/)
    removeMount(listMounts()[0].id)
    expect(() => mountedOverviewTool({})).toThrow(/尚未挂载/)
  })
})