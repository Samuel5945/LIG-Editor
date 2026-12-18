/**
 * 模型配置体检与 HTTP 错误文案（apiUa.ts）为什么要测这些：
 * - 新用户空 Key / 空模型时，提示必须是「能照着做的中文步骤」，而不是原始 401 JSON；
 * - 本机/局域网网关（Ollama、9router 等）允许空 Key 直连，不能被误拦；
 * - 401/403/404 给配置指引，429 保留限流说明，其余状态保留原文。
 */
import { describe, expect, it, vi } from 'vitest'
import type { ProviderConfig } from '@shared/types'

vi.mock('electron', () => ({ app: { getVersion: () => '1.0.0' } }))

import { friendlyHttpError, isLocalGateway, missingTextConfigReason } from '../apiUa'

const base: ProviderConfig = {
  id: 'p1',
  name: 'Agnes AI',
  baseUrl: 'https://api.agnes-ai.cn/v1',
  apiKey: 'sk-test',
  textModel: 'agnes-2.5-flash',
  imageModel: 'agnes-image-2.1-flash',
  imageApi: 'agnes-images'
}

describe('missingTextConfigReason', () => {
  it('配置齐全返回 null', () => {
    expect(missingTextConfigReason(base)).toBeNull()
  })

  it('没有供应商：提示去模型接入', () => {
    expect(missingTextConfigReason(null)).toContain('模型接入')
  })

  it('公网供应商空 Key：提示填 Key 并测试连接（不再发请求吃 401）', () => {
    const msg = missingTextConfigReason({ ...base, apiKey: '' })
    expect(msg).toContain('Agnes AI')
    expect(msg).toContain('API Key')
    expect(msg).toContain('测试连接')
  })

  it('有 Key 但文本模型为空：提示刷新模型列表后选一个（基元律动种子场景）', () => {
    const msg = missingTextConfigReason({ ...base, name: '基元律动', baseUrl: 'https://tokenrhythm.studio/v1', textModel: '' })
    expect(msg).toContain('基元律动')
    expect(msg).toContain('刷新模型列表')
  })

  it('本地/局域网网关空 Key 不拦（允许免鉴权直连）', () => {
    expect(missingTextConfigReason({ ...base, baseUrl: 'http://localhost:11434/v1', apiKey: '' })).toBeNull()
    expect(missingTextConfigReason({ ...base, baseUrl: 'http://192.168.1.8:8080/v1', apiKey: '' })).toBeNull()
  })
})

describe('isLocalGateway', () => {
  it('识别本机与局域网地址', () => {
    expect(isLocalGateway('http://localhost:11434/v1')).toBe(true)
    expect(isLocalGateway('http://127.0.0.1:8080/v1')).toBe(true)
    expect(isLocalGateway('http://[::1]:8080/v1')).toBe(true)
    expect(isLocalGateway('http://172.20.0.3/v1')).toBe(true)
    expect(isLocalGateway('http://10.0.0.5/v1')).toBe(true)
  })

  it('公网地址与非法 URL 不算本地网关', () => {
    expect(isLocalGateway('https://api.agnes-ai.cn/v1')).toBe(false)
    expect(isLocalGateway('https://tokenrhythm.studio/v1')).toBe(false)
    expect(isLocalGateway('not a url')).toBe(false)
  })
})

describe('friendlyHttpError', () => {
  it('401/403 给出检查 Key 的可读提示，不带原始 JSON', () => {
    for (const status of [401, 403]) {
      const msg = friendlyHttpError(status, '{"error":{"message":"invalid api key"}}')
      expect(msg).toContain('鉴权失败')
      expect(msg).toContain('模型接入')
      expect(msg).not.toContain('{"error"')
    }
  })

  it('404 指向 Base URL / 模型名核对', () => {
    const msg = friendlyHttpError(404, 'not found')
    expect(msg).toContain('404')
    expect(msg).toContain('Base URL')
  })

  it('429 保留限流说明，其它状态保留原文', () => {
    expect(friendlyHttpError(429, '')).toContain('限流')
    expect(friendlyHttpError(500, 'boom')).toBe('HTTP 500：boom')
  })
})