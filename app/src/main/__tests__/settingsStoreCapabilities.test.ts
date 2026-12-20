import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const state = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ safeStorage: { isAvailable: () => false, isEncryptionAvailable: () => false } }))
vi.mock('../paths', () => ({ getAppPaths: () => ({ settings: state.dir }) }))

import { getLlmSettings, setLlmSettings } from '../settingsStore'
import type { LlmSettings, ProviderConfig } from '@shared/types'

const provider: ProviderConfig = {
  id: 'custom',
  name: '自定义',
  baseUrl: 'https://gateway.example.com/v1',
  apiKey: 'secret',
  textModel: 'future-model',
  imageModel: '',
  imageApi: 'openai-images',
  modelCapabilities: {
    'future-model': { contextWindow: 262_144, maxOutput: 32_768, vision: true, supportsTools: false }
  }
}

beforeEach(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'lig-model-capabilities-'))
})
afterEach(() => rmSync(state.dir, { recursive: true, force: true }))

describe('模型能力覆盖持久化', () => {
  it('llm.json 写入与读取都保留逐模型覆盖，其他供应商字段不受影响', () => {
    setLlmSettings({
      providers: [provider],
      textProviderId: 'custom',
      imageProviderId: 'custom',
      search: { provider: 'none', apiKey: '' },
      keyStorage: 'plain'
    } as LlmSettings)
    const disk = JSON.parse(readFileSync(join(state.dir, 'llm.json'), 'utf-8')) as {
      providers: { id: string; modelCapabilities?: ProviderConfig['modelCapabilities']; apiKey?: string }[]
    }
    expect(disk.providers.find((p) => p.id === 'custom')?.modelCapabilities).toEqual(provider.modelCapabilities)
    expect(disk.providers.find((p) => p.id === 'custom')?.apiKey).toBe('secret')
    const loaded = getLlmSettings().providers.find((p) => p.id === 'custom')
    expect(loaded?.modelCapabilities).toEqual(provider.modelCapabilities)
    expect(loaded?.textModel).toBe('future-model')
  })
})
