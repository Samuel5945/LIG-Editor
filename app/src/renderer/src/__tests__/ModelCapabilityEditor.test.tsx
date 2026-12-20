// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement as h } from 'react'
import { ModelCapabilityEditor } from '../components/ModelCapabilityEditor'
import type { ProviderConfig } from '@shared/types'

afterEach(cleanup)

const provider = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: 'p',
  name: '自定义',
  baseUrl: 'https://gateway.example.com/v1',
  apiKey: 'k',
  textModel: 'future-model',
  imageModel: '',
  imageApi: 'openai-images',
  ...over
})

describe('模型能力覆盖编辑器', () => {
  it('上下文与输出按当前模型 ID 写入覆盖表', () => {
    const onPatch = vi.fn()
    render(h(ModelCapabilityEditor, { provider: provider(), onPatch }))
    fireEvent.change(screen.getByLabelText('覆盖上下文窗口'), { target: { value: '262144' } })
    expect(onPatch).toHaveBeenLastCalledWith({
      modelCapabilities: { 'future-model': { contextWindow: 262_144 } }
    })
    fireEvent.change(screen.getByLabelText('覆盖最大输出'), { target: { value: '32768' } })
    expect(onPatch).toHaveBeenLastCalledWith({
      modelCapabilities: { 'future-model': { maxOutput: 32_768 } }
    })
  })

  it('读图可开启，工具可明确切到仅文本协议', () => {
    const onPatch = vi.fn()
    render(h(ModelCapabilityEditor, { provider: provider(), onPatch }))
    fireEvent.change(screen.getByLabelText('覆盖读图能力'), { target: { value: 'on' } })
    expect(onPatch).toHaveBeenLastCalledWith({ modelCapabilities: { 'future-model': { vision: true } } })
    fireEvent.change(screen.getByLabelText('覆盖工具协议'), { target: { value: 'off' } })
    expect(onPatch).toHaveBeenLastCalledWith({ modelCapabilities: { 'future-model': { supportsTools: false } } })
  })

  it('清空唯一覆盖后移除空表，恢复自动', () => {
    const onPatch = vi.fn()
    const p = provider({ modelCapabilities: { 'future-model': { contextWindow: 262_144 } } })
    render(h(ModelCapabilityEditor, { provider: p, onPatch }))
    fireEvent.change(screen.getByLabelText('覆盖上下文窗口'), { target: { value: '' } })
    expect(onPatch).toHaveBeenCalledWith({ modelCapabilities: undefined })
  })

  it('小于 1024 的非法 token 数不下发', () => {
    const onPatch = vi.fn()
    render(h(ModelCapabilityEditor, { provider: provider(), onPatch }))
    fireEvent.change(screen.getByLabelText('覆盖最大输出'), { target: { value: '100' } })
    expect(onPatch).not.toHaveBeenCalled()
  })

  it('逐位输入时保留编辑草稿，达到合法值才写入', () => {
    const onPatch = vi.fn()
    render(h(ModelCapabilityEditor, { provider: provider(), onPatch }))
    const input = screen.getByLabelText('覆盖上下文窗口') as HTMLInputElement
    fireEvent.change(input, { target: { value: '2' } })
    expect(input.value).toBe('2')
    expect(onPatch).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '1024' } })
    expect(onPatch).toHaveBeenCalledWith({ modelCapabilities: { 'future-model': { contextWindow: 1024 } } })
  })

  it('已知模型显示目录默认值和当前生效摘要', () => {
    render(h(ModelCapabilityEditor, { provider: provider({ baseUrl: 'https://api.openai.com/v1', textModel: 'gpt-5.5' }), onPatch: vi.fn() }))
    expect((screen.getByLabelText('覆盖上下文窗口') as HTMLInputElement).placeholder).toContain('1,000,000')
    expect(screen.getByText(/当前生效：1M/)).toBeTruthy()
  })
})
