/**
 * 随包示例工程首启铺入（demoSeed.seedDemoProject）为什么要测这些：
 * - 新装用户空工作区必须能拿到一个完整可打开的示例（正文 / 封面 / 审阅报告都在）；
 * - 只铺一次：用户删掉示例后重启不复活；
 * - 老用户工作区已有工程时绝不往里塞东西。
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppPaths } from '@shared/types'

const APP_ROOT = fileURLToPath(new URL('../../../', import.meta.url))

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => APP_ROOT },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => Buffer.from(b).toString().replace(/^enc:/, '')
  }
}))

let dir = ''
vi.mock('../paths', () => ({
  getAppPaths: (): AppPaths => ({
    root: dir,
    workspace: join(dir, 'workspace'),
    skills: join(dir, 'skills'),
    settings: join(dir, 'settings'),
    ideaInbox: join(dir, 'idea-inbox.md')
  })
}))

import { seedDemoProject } from '../demoSeed'
import { listProjects } from '../projectStore'

const DEMO_NAME = '示例工程：自媒体推广实操清单'

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lig-demo-seed-'))
  mkdirSync(join(dir, 'workspace'), { recursive: true })
  mkdirSync(join(dir, 'settings'), { recursive: true })
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('随包示例工程首启铺入', () => {
  it('空工作区：铺入完整示例（正文/封面/审阅报告），并记已铺标记', () => {
    seedDemoProject()
    const list = listProjects()
    expect(list).toHaveLength(1)
    expect(list[0].name).toBe(DEMO_NAME)
    expect(list[0].category).toBe('示例')
    const pdir = list[0].dir
    expect(readFileSync(join(pdir, 'article.md'), 'utf-8').length).toBeGreaterThan(1000)
    expect(readFileSync(join(pdir, 'review.md'), 'utf-8').length).toBeGreaterThan(100)
    expect(existsSync(join(pdir, 'assets', 'cover-235.png'))).toBe(true)
    expect(existsSync(join(pdir, 'assets', 'cover-11.png'))).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'settings', 'demoSeed.json'), 'utf-8')).seeded).toBe(DEMO_NAME)
  })

  it('用户删掉示例后再次启动：不复活', () => {
    seedDemoProject()
    const pdir = listProjects()[0].dir
    rmSync(pdir, { recursive: true, force: true })
    seedDemoProject()
    expect(listProjects()).toHaveLength(0)
  })

  it('工作区已有工程：不铺示例，只记跳过', () => {
    const mine = join(dir, 'workspace', '未分类', '我自己的工程')
    mkdirSync(mine, { recursive: true })
    const now = new Date().toISOString()
    writeFileSync(
      join(mine, 'project.json'),
      JSON.stringify({ name: '我自己的工程', status: 'drafting', category: '未分类', created_at: now, updated_at: now })
    )
    seedDemoProject()
    expect(listProjects().map((p) => p.name)).toEqual(['我自己的工程'])
    expect(JSON.parse(readFileSync(join(dir, 'settings', 'demoSeed.json'), 'utf-8')).skipped).toBe('workspace-not-empty')
  })
})