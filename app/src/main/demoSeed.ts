import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getAppPaths } from './paths'
import { listProjects } from './projectStore'

/** 递归拷贝目录（不用 fs.cpSync：Windows 上 cpSync 复制到含非 ASCII 名字的目录会 EIO Access denied，实测必现） */
function copyDir(from: string, to: string): void {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name)
    const dst = join(to, entry.name)
    if (entry.isDirectory()) copyDir(src, dst)
    else if (entry.isFile()) copyFileSync(src, dst)
  }
}

/**
 * 随包示例工程首启铺入：
 * - 随包资源：extraResources → resources/demo-project（一整个真实工程：正文 / 封面 / 审阅报告 / 封面模板）
 * - 只在新装用户第一次启动、工作区里一个工程都没有时铺进 workspace/<分类>/<工程名>/，
 *   给新用户一个点开就能看全流程与成品效果的工程，而不是面对空工作树
 * - 只执行一次：结果记在 settings/demoSeed.json，用户删掉示例后不复活；
 *   老用户工作区已有工程时直接跳过并记账，不往别人的工作区里塞东西
 */
export function seedDemoProject(): void {
  const { settings, workspace } = getAppPaths()
  const flagFile = join(settings, 'demoSeed.json')
  if (existsSync(flagFile)) return
  try {
    if (listProjects().length > 0) {
      writeFileSync(flagFile, JSON.stringify({ skipped: 'workspace-not-empty', at: new Date().toISOString() }, null, 2) + '\n', 'utf-8')
      return
    }
    const source = app.isPackaged
      ? join(process.resourcesPath, 'demo-project')
      : join(app.getAppPath(), 'resources', 'demo-project')
    const sourceMeta = join(source, 'project.json')
    if (!existsSync(sourceMeta)) return
    const meta = JSON.parse(readFileSync(sourceMeta, 'utf-8')) as { name?: string; category?: string }
    const name = meta.name?.trim()
    const category = meta.category?.trim() || '示例'
    if (!name) return
    const target = join(workspace, category, name)
    if (!existsSync(target)) {
      copyDir(source, target)
      // 刷新 updated_at 让示例排在工作树最上面；其余元数据保持随包原样
      const diskMeta = JSON.parse(readFileSync(join(target, 'project.json'), 'utf-8')) as Record<string, unknown>
      diskMeta.updated_at = new Date().toISOString()
      writeFileSync(join(target, 'project.json'), JSON.stringify(diskMeta, null, 2) + '\n', 'utf-8')
    }
    writeFileSync(flagFile, JSON.stringify({ seeded: name, at: new Date().toISOString() }, null, 2) + '\n', 'utf-8')
  } catch (err) {
    // 示例铺入失败不阻塞启动：只是少了个示例，不写记账，下次启动可再试
    console.warn('[demoSeed] 示例工程铺入失败:', err)
  }
}