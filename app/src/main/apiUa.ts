import { app } from 'electron'
import type { ProviderConfig } from '@shared/types'

/**
 * API 请求统一 UA（纯 ASCII）。
 * Electron 默认 UA 携带中文应用名「立格编辑器」，Chromium 网络栈不校验头值直接发出；
 * 商汤等 gRPC-gateway 网关会把 User-Agent 转发为 grpcgateway-user-agent，
 * 非 ASCII 值直接 500（实测：中文 UA → 500 internal_server_error，ASCII UA → 200）。
 * 因此所有打向模型供应商的请求都要覆盖这个头，禁止使用默认 UA。
 */
export function apiUserAgent(): string {
  return `LIG-Editor/${app.getVersion()}`
}

/** 判断 Base URL 是否指向本机/局域网网关（Ollama、9router 这类免鉴权网关）：
 *  这类地址允许空 Key 直连；公网供应商空 Key 必 401，调用前就拦截并给可照做的提示 */
export function isLocalGateway(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host === 'host.docker.internal' ||
      host.endsWith('.local') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    )
  } catch {
    return false
  }
}

/** 文本调用前的配置体检：缺供应商 / 缺 Key / 缺文本模型时返回用户能照做的提示，齐全返回 null。
 *  不体检的后果：空 Key 请求打到供应商 → 用户第一句就吃原始 401 JSON（首启最大流失点）。
 *  本地/局域网网关（isLocalGateway）允许空 Key，不拦 */
export function missingTextConfigReason(provider: ProviderConfig | null): string | null {
  if (!provider) {
    return '还没有接入模型供应商：点击右上角「模型接入」选择供应商并填入 API Key 后再试'
  }
  if (!provider.apiKey?.trim() && !isLocalGateway(provider.baseUrl)) {
    return `还没有填写「${provider.name}」的 API Key：点击右上角「模型接入」→ 选中该供应商 → 粘贴 Key 并点「测试连接」，通过后就能开始使用`
  }
  if (!provider.textModel?.trim()) {
    return `「${provider.name}」还没选文本模型：点击右上角「模型接入」→ 该供应商 →「刷新模型列表」，从下拉里选一个文本模型后再试`
  }
  return null
}

/** HTTP 错误的用户可读提示（服务端原文多为生硬 JSON） */
export function friendlyHttpError(status: number, text: string): string {
  // 401/403 绝大多数情况是 Key 没填 / 填错 / 没有该模型权限：给出下一步动作，不把原始 JSON 甩给用户
  if (status === 401 || status === 403) {
    return `鉴权失败（HTTP ${status}）：API Key 未填写、无效，或没有当前模型的权限。请到右上角「模型接入」检查 Key 与 Base URL 后重试`
  }
  if (status === 404) {
    return `接口地址或模型不存在（HTTP 404）：请到右上角「模型接入」核对 Base URL 与模型名是否正确`
  }
  if (status !== 429) return `HTTP ${status}：${text}`
  return (
    '已触发供应商限流（TPM/RPM 超额：每分钟 token/请求数到顶）。' +
    '通常 1 分钟内自动恢复；思考模型每轮消耗较大，可关闭「思考」或换轻量模型降低消耗，' +
    '也可以在对话胶囊里直接换别的供应商/模型。'
  )
}
