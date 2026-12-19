import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'fs'
import { basename, extname, isAbsolute, resolve, sep } from 'path'
import type { MountedFolder } from '@shared/types'

/**
 * 本地文件夹挂载（只读素材库）：
 * - 用户在对话里选一个本机文件夹（如某个开源项目目录），主进程只读扫描、过滤噪声与密钥类文件，
 *   生成几千字符的「项目速览」（仓库地图：README 摘录 + 清单文件 + 目录文件列表）
 * - 对话工具（mounted_overview / mounted_read_file / mounted_search_files / mounted_list_dir）
 *   按需读取具体文件；路径一律校验在已挂载目录内（拒绝 ..、绝对路径、符号链接逃逸、隐藏/忽略/敏感文件）
 * - 目录内容只存在内存里；卸载（或重启应用）即失效，不落盘、不改动被挂载目录的任何文件
 */

const MAX_ENTRIES = 20000
const MAX_DEPTH = 12
/** 单个文件可读上限：超过视为大文件跳过（速览 / 搜索 / 读取统一口径） */
const MAX_FILE_BYTES = 512 * 1024
const OVERVIEW_MAX_CHARS = 8000
/** mounted_search_files 一次最多扫描的可读文本文件数（防超大仓库卡死） */
const SEARCH_SCAN_FILES_MAX = 4000
const LIST_DIR_MAX = 150

/** 构建产物 / 依赖 / 缓存目录：扫描时整棵跳过（另外所有以 . 开头的隐藏目录也跳过） */
const SKIP_DIRS = new Set([
  'node_modules',
  'bin',
  'obj',
  'dist',
  'build',
  'out',
  'output',
  'coverage',
  'target',
  'vendor',
  'pods',
  '__pycache__',
  'venv',
  'packages' // 旧式 NuGet / 打包缓存目录（源码 monorepo 的 packages 若需读可单独挂）
])

/** 可读文本扩展名白名单（源码 / 文档 / 配置） */
const TEXT_EXTS = new Set([
  'md',
  'markdown',
  'mdx',
  'txt',
  'rst',
  'json',
  'jsonc',
  'json5',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'xml',
  'xaml',
  'axaml',
  'csproj',
  'vbproj',
  'fsproj',
  'sln',
  'slnx',
  'props',
  'targets',
  'nuspec',
  'cs',
  'vb',
  'fs',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'swift',
  'm',
  'mm',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'hxx',
  'cshtml',
  'razor',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'vue',
  'svelte',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'psm1',
  'psd1',
  'bat',
  'cmd',
  'sql',
  'graphql',
  'gql',
  'proto',
  'lua',
  'dart',
  'rb',
  'php',
  'pl'
])

/** 无扩展名或非常规扩展名但常含项目信息的文件名（小写比对） */
const EXTRA_NAMES = new Set(['readme', 'license', 'licence', 'makefile', 'dockerfile', 'changelog', 'authors', 'notice'])

const LOCK_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'packages.lock.json',
  'poetry.lock',
  'composer.lock',
  'gemfile.lock',
  'flake.lock',
  'uv.lock'
])

/** 清单 / 配置文件（速览优先摘录） */
const MANIFEST_RE = /(^|\/)(package\.json|pyproject\.toml|cargo\.toml|go\.mod|cmakelists\.txt|makefile|dockerfile|plugin\.json|directory\.build\.props|directory\.packages\.props|tsconfig\.json|global\.json)$/i
const MANIFEST_EXT_RE = /\.(csproj|vbproj|fsproj|sln|slnx)$/i

interface ScannedFile {
  /** 相对挂载根的正斜杠路径 */
  rel: string
  size: number
}

interface MountEntry {
  info: MountedFolder
  /** resolve 后的挂载根 */
  root: string
  /** realpath 后的挂载根（防符号链接逃逸比对用） */
  realRoot: string
  /** 入选可读文本的文件（BFS 顺序，浅层在前） */
  files: ScannedFile[]
}

const registry = new Map<string, MountEntry>()
let seq = 0

/** 敏感文件（密钥 / 凭据类）：默认跳过，既不进速览也不允许工具读取 */
export function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.startsWith('.env')) return true
  if (/\.(pem|key|p12|pfx|jks|keystore|kdbx)$/.test(lower)) return true
  return /(^|[._-])(secret|secrets|credential|credentials|private[_-]?key)([._-]|$)/.test(lower)
}

/** 是否属于可读文本（白名单扩展名 / 特殊文件名；排除压缩产物与锁文件） */
export function isTextCandidate(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.includes('.min.')) return false
  if (lower.endsWith('.map') || lower.endsWith('.d.ts')) return false
  if (LOCK_FILES.has(lower)) return false
  const ext = extname(lower).replace(/^\./, '')
  if (ext) return TEXT_EXTS.has(ext)
  return EXTRA_NAMES.has(lower)
}

/** 路径 p 是否等于 base 或在 base 目录内（Windows 大小写不敏感） */
function inside(base: string, p: string): boolean {
  const norm = (s: string): string => (process.platform === 'win32' ? s.toLowerCase() : s)
  const b = norm(base.endsWith(sep) ? base.slice(0, -1) : base)
  const q = norm(p)
  return q === b || q.startsWith(b + sep)
}

/** 读取文本（带字节上限，失败返回 null） */
function readSafe(abs: string, maxBytes: number): string | null {
  try {
    const st = statSync(abs)
    if (!st.isFile() || st.size > maxBytes) return null
    return readFileSync(abs, 'utf8')
  } catch {
    return null
  }
}

function clip(text: string, max: number): string {
  const t = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (t.length <= max) return t
  return t.slice(0, max).trimEnd() + '\n…（已截断）'
}

/** 生成项目速览：统计 + README 摘录 + 清单文件摘录 + 目录与文件列表（限长） */
function buildOverview(
  name: string,
  root: string,
  relRoot: string,
  files: ScannedFile[],
  stats: { scannedFiles: number; skippedFiles: number; scanTruncated: boolean }
): { overview: string; truncated: boolean } {
  const parts: string[] = []
  parts.push(`# 项目速览：${name}`)
  parts.push(
    `目录：${relRoot}\n共扫描 ${stats.scannedFiles} 个文件，其中可读文本 ${files.length} 个` +
      `（已跳过构建/依赖目录（node_modules、bin、obj、dist、build、target、packages 等）、隐藏目录、二进制、锁文件、超大文件、密钥/凭据类文件共 ${stats.skippedFiles} 个）` +
      (stats.scanTruncated ? '；目录过大，扫描已提前停止，速览只含部分文件' : '')
  )

  // README 摘录：根目录优先，其次任意浅层 README
  const readmes = files
    .filter((f) => /(^|\/)readme(\.(md|markdown|txt|rst))?$/i.test(f.rel))
    .sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || a.rel.length - b.rel.length)
  if (readmes.length) {
    const text = readSafe(resolve(root, readmes[0].rel), MAX_FILE_BYTES)
    if (text && text.trim()) parts.push(`## README（${readmes[0].rel} 摘录）\n${clip(text, 1600)}`)
  }

  // 清单文件摘录（最多 2 个，各 700 字符）
  const manifests = files
    .filter((f) => f.rel.split('/').length <= 2 && (MANIFEST_RE.test(f.rel) || MANIFEST_EXT_RE.test(f.rel)))
    .sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || a.rel.localeCompare(b.rel))
    .slice(0, 2)
  for (const m of manifests) {
    const text = readSafe(resolve(root, m.rel), MAX_FILE_BYTES)
    if (text && text.trim()) parts.push(`## 清单（${m.rel} 摘录）\n${clip(text, 700)}`)
  }

  // 目录与文件列表：按目录聚合
  const byDir = new Map<string, string[]>()
  for (const f of files) {
    const idx = f.rel.lastIndexOf('/')
    const dir = idx < 0 ? '.' : f.rel.slice(0, idx)
    const list = byDir.get(dir) ?? []
    list.push(idx < 0 ? f.rel : f.rel.slice(idx + 1))
    byDir.set(dir, list)
  }
  const dirs = [...byDir.keys()].sort((a, b) => {
    if (a === '.') return -1
    if (b === '.') return 1
    return a.split('/').length - b.split('/').length || a.localeCompare(b)
  })
  const treeLines: string[] = ['## 目录与文件']
  let truncated = false
  let listedFiles = 0
  for (const dir of dirs) {
    const names = byDir.get(dir) ?? []
    const shown = names.slice(0, 18)
    const more = names.length > shown.length ? `…等 ${names.length} 个` : ''
    const line = `- ${dir === '.' ? '（根目录）' : `${dir}/`}：${shown.join('、')}${more}`
    const current = parts.reduce((n, p) => n + p.length, 0) + treeLines.reduce((n, l) => n + l.length, 0) + line.length
    if (current > OVERVIEW_MAX_CHARS - 220) {
      truncated = true
      break
    }
    treeLines.push(line)
    listedFiles += Math.min(shown.length, names.length)
  }
  if (truncated) {
    treeLines.push(`- …另外 ${Math.max(files.length - listedFiles, 0)} 个文件未列出（用 mounted_list_dir / mounted_search_files 查看）`)
  }
  parts.push(treeLines.join('\n'))

  let overview = parts.join('\n\n')
  if (overview.length > OVERVIEW_MAX_CHARS) {
    overview = overview.slice(0, OVERVIEW_MAX_CHARS).trimEnd() + '\n…（速览已截断）'
    truncated = true
  }
  return { overview, truncated }
}

/** 扫描并挂载目录（同路径重复挂载返回已有条目） */
export function mountFolder(dir: string): MountedFolder {
  const root = resolve(dir)
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`目录不存在或不是文件夹：${dir}`)
  const realRoot = realpathSync(root)
  const dup = [...registry.values()].find((e) => e.root.toLowerCase() === root.toLowerCase())
  if (dup) return dup.info

  const id = `m${++seq}`
  let name = basename(root) || root
  if ([...registry.values()].some((e) => e.info.name.toLowerCase() === name.toLowerCase())) name = `${name} (${id})`

  const files: ScannedFile[] = []
  let scannedFiles = 0
  let skippedFiles = 0
  let totalBytes = 0
  let scanTruncated = false
  const queue: { abs: string; rel: string; depth: number }[] = [{ abs: root, rel: '', depth: 0 }]
  outer: while (queue.length) {
    const cur = queue.shift()!
    let entries
    try {
      entries = readdirSync(cur.abs, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const d of entries) {
      if (scannedFiles >= MAX_ENTRIES) {
        scanTruncated = true
        break outer
      }
      const rel = cur.rel ? `${cur.rel}/${d.name}` : d.name
      if (d.isSymbolicLink()) {
        skippedFiles++
        continue
      }
      if (d.isDirectory()) {
        if (d.name.startsWith('.') || SKIP_DIRS.has(d.name.toLowerCase())) continue
        if (cur.depth + 1 > MAX_DEPTH) {
          scanTruncated = true
          continue
        }
        queue.push({ abs: resolve(cur.abs, d.name), rel, depth: cur.depth + 1 })
        continue
      }
      if (!d.isFile()) continue
      scannedFiles++
      if (isSensitiveName(d.name) || !isTextCandidate(d.name)) {
        skippedFiles++
        continue
      }
      let size = 0
      try {
        size = statSync(resolve(cur.abs, d.name)).size
      } catch {
        skippedFiles++
        continue
      }
      if (size === 0 || size > MAX_FILE_BYTES) {
        skippedFiles++
        continue
      }
      files.push({ rel, size })
      totalBytes += size
    }
  }

  const { overview, truncated } = buildOverview(name, root, root, files, { scannedFiles, skippedFiles, scanTruncated })
  const info: MountedFolder = {
    id,
    name,
    path: root,
    scannedFiles,
    textFiles: files.length,
    skippedFiles,
    totalBytes,
    overview,
    overviewTruncated: truncated,
    scanTruncated
  }
  registry.set(id, { info, root, realRoot, files })
  return info
}

/** 当前已挂载目录列表（浅拷贝，防调用方改内部状态） */
export function listMounts(): MountedFolder[] {
  return [...registry.values()].map((e) => ({ ...e.info }))
}

/** 卸载目录：释放只读访问权限 */
export function removeMount(id: string): void {
  registry.delete(id)
}

/** 仅测试用：清空挂载表与序号 */
export function resetMountsForTest(): void {
  registry.clear()
  seq = 0
}

/** 按 mount 参数找挂载条目：空参且只挂了一个 → 默认它；多个 → 要求指明 */
function entryFor(arg: unknown): MountEntry {
  const list = [...registry.values()]
  if (!list.length) {
    throw new Error('尚未挂载本地文件夹：请让用户先在对话输入区点「挂载目录」选择本机文件夹，再读取其中内容')
  }
  const raw = typeof arg === 'string' ? arg.trim() : ''
  if (!raw) {
    if (list.length === 1) return list[0]
    throw new Error(
      `当前挂载了多个目录（${list.map((e) => `${e.info.name}(${e.info.id})`).join('、')}），请在参数 mount 里指明用哪个（传目录名或 id）`
    )
  }
  const low = raw.toLowerCase()
  const hit = list.find(
    (e) => e.info.id === raw || e.info.name.toLowerCase() === low || e.root.toLowerCase() === resolve(raw).toLowerCase()
  )
  if (!hit) {
    throw new Error(`没找到挂载目录「${raw}」，当前已挂载：${list.map((e) => `${e.info.name}(${e.info.id})`).join('、')}`)
  }
  return hit
}

/** 校验相对路径并解析为绝对路径：拒绝绝对路径、..、隐藏目录、忽略目录、敏感文件、符号链接逃逸 */
function resolveAllowed(entry: MountEntry, rawArg: string): { abs: string; rel: string } {
  const raw = rawArg.trim().replace(/\\/g, '/')
  if (!raw) return { abs: entry.root, rel: '' }
  if (raw.includes('\0')) throw new Error('路径非法')
  if (isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) {
    throw new Error('请传相对路径（相对挂载目录根，例如 src/main.ts），不要传绝对路径')
  }
  const segs = raw.split('/').filter((s) => s && s !== '.')
  if (segs.some((s) => s === '..')) throw new Error('路径越界：不允许用 .. 访问挂载目录以外的位置')
  if (segs.some((s) => s.startsWith('.'))) {
    throw new Error('隐藏文件/目录（以 . 开头，如 .git、.env、.github）已跳过，不提供读取')
  }
  if (segs.some((s) => SKIP_DIRS.has(s.toLowerCase()))) {
    throw new Error(`构建/依赖目录（${segs.join('/')}）已被忽略，不提供读取`)
  }
  if (segs.length && isSensitiveName(segs[segs.length - 1])) {
    throw new Error('密钥/凭据类文件已跳过，不提供读取')
  }
  const rel = segs.join('/')
  const abs = resolve(entry.root, rel)
  if (!inside(entry.root, abs)) throw new Error('路径越界：不允许访问挂载目录以外的位置')
  if (!existsSync(abs)) throw new Error(`文件不存在：${rel}`)
  let real: string
  try {
    real = realpathSync(abs)
  } catch {
    throw new Error(`无法访问：${rel}`)
  }
  if (!inside(entry.realRoot, real)) throw new Error('路径越界：符号链接指向挂载目录以外')
  return { abs, rel }
}

function intArg(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseInt(v, 10) : NaN
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

// ---------------- 对话工具实现（返回给模型的纯文本） ----------------

/** mounted_overview：返回挂载目录的项目速览（目录名 / 统计 / README / 清单 / 文件列表） */
export function mountedOverviewTool(args: Record<string, unknown>): string {
  const entry = entryFor(args.mount)
  const i = entry.info
  return (
    `${i.overview}\n\n` +
    `（${i.name}｜${i.path}｜可读文本 ${i.textFiles} 个${i.overviewTruncated || i.scanTruncated ? '，速览有截断' : ''}）\n` +
    '以上是项目速览；需要具体代码/文档细节时，用 mounted_list_dir 看目录、mounted_search_files 搜关键词、mounted_read_file 读文件片段（path 用相对目录根的正斜杠路径）。'
  )
}

/** mounted_list_dir：列挂载目录（或其中子目录）下的文件与子目录 */
export function mountedListDirTool(args: Record<string, unknown>): string {
  const entry = entryFor(args.mount)
  const pathArg = typeof args.path === 'string' ? args.path : ''
  const { abs, rel } = resolveAllowed(entry, pathArg)
  if (!statSync(abs).isDirectory()) throw new Error(`${rel || '.'} 是文件不是目录，请用 mounted_read_file 读取`)
  let entries
  try {
    entries = readdirSync(abs, { withFileTypes: true })
  } catch (err) {
    throw new Error(`无法列出目录 ${rel || '.'}：${err instanceof Error ? err.message : String(err)}`)
  }
  const dirs: string[] = []
  const files: string[] = []
  let ignored = 0
  for (const d of entries) {
    if (d.name.startsWith('.')) {
      ignored++
      continue
    }
    if (d.isSymbolicLink()) {
      ignored++
      continue
    }
    if (d.isDirectory()) {
      if (SKIP_DIRS.has(d.name.toLowerCase())) {
        ignored++
        continue
      }
      dirs.push(`${d.name}/`)
    } else if (d.isFile()) {
      if (isSensitiveName(d.name) || !isTextCandidate(d.name)) {
        ignored++
        continue
      }
      let size = 0
      try {
        size = statSync(resolve(abs, d.name)).size
      } catch {
        /* ignore */
      }
      if (size === 0 || size > MAX_FILE_BYTES) {
        ignored++
        continue
      }
      files.push(`${d.name}（${size >= 1024 ? `${Math.round(size / 1024)}KB` : `${size}B`}）`)
    }
  }
  dirs.sort((a, b) => a.localeCompare(b))
  files.sort((a, b) => a.localeCompare(b))
  const all = [...dirs, ...files]
  const shown = all.slice(0, LIST_DIR_MAX)
  const head = `【${entry.info.name}/${rel ? `${rel}/` : ''}】共 ${all.length} 项${all.length > shown.length ? `（仅列前 ${LIST_DIR_MAX} 项）` : ''}${ignored ? `，另有 ${ignored} 个隐藏/忽略/敏感项未列出` : ''}`
  if (!all.length) return `${head}\n（空目录）`
  const firstFile = files[0]?.replace(/（.*$/, '')
  const fileHint = firstFile ? `（path 如 ${rel ? `${rel}/` : ''}${firstFile}）` : ''
  return `${head}\n${shown.join('\n')}\n\n读文件用 mounted_read_file${fileHint}；搜内容用 mounted_search_files。`
}

/** mounted_read_file：按行区间读取挂载目录里的文本文件 */
export function mountedReadFileTool(args: Record<string, unknown>): string {
  const entry = entryFor(args.mount)
  const pathArg = typeof args.path === 'string' ? args.path.trim() : ''
  if (!pathArg) throw new Error('缺少参数 path：相对挂载目录根的文件路径，例如 src/main.ts')
  const { abs, rel } = resolveAllowed(entry, pathArg)
  const st = statSync(abs)
  if (st.isDirectory()) throw new Error(`${rel} 是目录，请用 mounted_list_dir 查看`)
  if (!isTextCandidate(basename(rel))) {
    throw new Error(`不支持读取该文件类型（仅源码 / 文档 / 配置等文本）：${rel}`)
  }
  if (st.size > MAX_FILE_BYTES) throw new Error(`文件过大（${Math.round(st.size / 1024)}KB，上限 512KB）：${rel}`)
  let content: string
  try {
    content = readFileSync(abs, 'utf8')
  } catch (err) {
    throw new Error(`读取失败：${rel}（${err instanceof Error ? err.message : String(err)}）`)
  }
  const lines = content.split(/\r?\n/)
  const total = lines.length
  let start = intArg(args.start_line, 1)
  if (start < 1) start = 1
  if (start > total) throw new Error(`起始行 ${start} 超过文件总行数（共 ${total} 行）`)
  const wantEnd = intArg(args.end_line, 0)
  let end = wantEnd > 0 ? wantEnd : start + 199
  end = Math.min(end, total, start + 399)
  if (end < start) end = start
  const body = lines
    .slice(start - 1, end)
    .map((l, i) => `${start + i}: ${l.length > 400 ? `${l.slice(0, 400)}…` : l}`)
    .join('\n')
  let out = `【${rel}】第 ${start}-${end} 行 / 共 ${total} 行\n${body}`
  if (end < total) out += `\n…还有 ${total - end} 行未读，可传 start_line=${end + 1} 继续读`
  return out
}

/** mounted_search_files：在挂载目录的可读文本文件里做字面量搜索（默认不区分大小写） */
export function mountedSearchFilesTool(args: Record<string, unknown>): string {
  const entry = entryFor(args.mount)
  const query = typeof args.query === 'string' ? args.query : ''
  if (!query.trim()) throw new Error('缺少参数 query：要搜索的关键词（字面量，不是正则）')
  const needleRaw = query.slice(0, 100)
  const caseSensitive = args.case_sensitive === true
  const needle = caseSensitive ? needleRaw : needleRaw.toLowerCase()
  const maxResults = Math.min(Math.max(intArg(args.max_results, 40), 1), 100)

  // 可选 path：限定在某个子目录/文件内搜索
  let baseRel = ''
  if (typeof args.path === 'string' && args.path.trim()) {
    baseRel = resolveAllowed(entry, args.path).rel
  }
  const candidates = baseRel
    ? entry.files.filter((f) => f.rel === baseRel || f.rel.startsWith(`${baseRel}/`))
    : entry.files

  const hits: string[] = []
  let filesScanned = 0
  let filesWithHits = 0
  let capped = false
  for (const f of candidates) {
    if (filesScanned >= SEARCH_SCAN_FILES_MAX) {
      capped = true
      break
    }
    const text = readSafe(resolve(entry.root, f.rel), MAX_FILE_BYTES)
    if (text === null) continue
    filesScanned++
    const hay = caseSensitive ? text : text.toLowerCase()
    if (!hay.includes(needle)) continue
    let hitThisFile = false
    const lines = text.split(/\r?\n/)
    // 大小写不敏感时逐行用小写查（避免整文偏移和行号对不上）
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const ok = caseSensitive ? line.includes(needle) : line.toLowerCase().includes(needle)
      if (!ok) continue
      hitThisFile = true
      const trimmed = line.trim()
      hits.push(`${f.rel}:${i + 1}: ${trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed}`)
      if (hits.length >= maxResults) {
        capped = true
        break
      }
    }
    if (hitThisFile) filesWithHits++
    if (capped && hits.length >= maxResults) break
  }

  const scope = baseRel ? `${entry.info.name}/${baseRel}` : entry.info.name
  if (!hits.length) {
    const note = capped || filesScanned < candidates.length ? `（已检索 ${filesScanned}/${candidates.length} 个文件）` : `（检索了 ${filesScanned} 个可读文本文件）`
    return `在 ${scope} 中没有找到「${needleRaw}」${note}。可换更短或不同的关键词；也可以先用 mounted_list_dir 看目录结构。`
  }
  const head =
    `在 ${scope} 中找到 ${hits.length} 处匹配「${needleRaw}」` +
    `（命中 ${filesWithHits} 个文件${capped ? `；已达上限或只检索了 ${filesScanned} 个文件，缩小 path 或换更具体的关键词` : ''}）：`
  return `${head}\n${hits.join('\n')}`
}