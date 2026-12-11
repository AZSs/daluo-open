/**
 * **桌面更新检查**（`spec/web-desktop-shell.md` 决策 22，`D-15` 的轻量形态）。
 *
 * 没有 Apple Developer 证书 ⇒ **不做自动替换**。这里只做：
 * 用户点「检查更新」→ 请求 GitHub Releases → 比较版本 → 返回下载链接与说明。
 * 不后台轮询、不落盘、不执行安装包。
 *
 * **只认公开 release-only 仓库里带桌面 DMG 的正式 release**：源码仓库是私有的，匿名读不到 Releases；
 * 安装包放 `AZSs/daluo-releases`，因此不能拿源码仓库的 CLI/core release 当桌面版本，
 * 不能用 `releases/latest` —— 那会把 CLI 的 tag 误当成桌面版本。版本从 **DMG 文件名**取，
 * 因而发布时资产名必须保持 `大罗-<x.y.z>-mac-<arm64|x64>.dmg`。
 */

export const 桌面仓库 = 'AZSs/daluo-releases'
export const 桌面Releases接口 = `https://api.github.com/repos/${桌面仓库}/releases?per_page=30`

export type 桌面架构 = 'arm64' | 'x64'

export interface 更新信息 {
  readonly kind: 'update'
  readonly version: string
  readonly notes: string
  readonly downloadUrl: string
  readonly releaseUrl: string
  readonly size?: number
  /** GitHub 新式 asset digest（`sha256:...`）去掉前缀后的值；旧 release 没有。 */
  readonly sha256?: string
}

export type 更新检查结果 =
  | 更新信息
  | { readonly kind: 'latest'; readonly version: string }
  | { readonly kind: 'no-release'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string }

export interface 更新检查输入 {
  readonly currentVersion: string
  readonly arch: 桌面架构
  readonly fetchImpl?: typeof fetch
  readonly releasesUrl?: string
}

interface GitHub资产 {
  readonly name: string
  readonly browser_download_url: string
  readonly size?: number
  readonly digest?: string
}

interface 桌面资产 {
  readonly version: string
  readonly url: string
  readonly size?: number
  readonly sha256?: string
}

/** 解析三段版本；预发布后缀按同一代处理（`0.7.0-beta.1` == `0.7.0`）。 */
export function 解析版本(text: string): readonly [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/u.exec(text.trim())
  if (m === null) return undefined
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** 版本比较：负数 = a 旧，0 = 同代，正数 = a 新。非法版本按 0.0.0。 */
export function 比较版本(a: string, b: string): number {
  const x = 解析版本(a) ?? [0, 0, 0]
  const y = 解析版本(b) ?? [0, 0, 0]
  for (let i = 0; i < 3; i += 1) {
    const 差 = (x[i] ?? 0) - (y[i] ?? 0)
    if (差 !== 0) return 差
  }
  return 0
}

/** 下载地址白名单：只允许本仓库 GitHub Releases 的 HTTPS 链接，**不接受 release 正文里的任意 URL**。 */
export function 是允许的GitHub下载地址(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:'
      && (u.hostname === 'github.com' || u.hostname === 'www.github.com')
      && u.pathname.startsWith(`/${桌面仓库}/releases/`)
  } catch {
    return false
  }
}

/** 从 DMG 资产名取版本与架构；名字不匹配就返回 undefined（别的平台的资产一律不认）。 */
export function 解析桌面资产名称(name: string): { readonly version: string; readonly arch: 桌面架构 | 'universal' } | undefined {
  const m = /^(?:大罗|daluo)[-_](\d+\.\d+\.\d+)[-_]mac-(arm64|x64|universal)\.dmg$/u.exec(name)
  if (m === null) return undefined
  return { version: m[1]!, arch: m[2] as 桌面架构 | 'universal' }
}

function 该架构的资产(资产s: readonly GitHub资产[], arch: 桌面架构): 桌面资产 | undefined {
  let 最好: 桌面资产 | undefined
  for (const 资产 of 资产s) {
    if (!是允许的GitHub下载地址(资产.browser_download_url)) continue
    const 解析 = 解析桌面资产名称(资产.name)
    if (解析 === undefined) continue
    if (解析.arch !== 'universal' && 解析.arch !== arch) continue
    if (最好 === undefined || 比较版本(解析.version, 最好.version) > 0) {
      最好 = {
        version: 解析.version,
        url: 资产.browser_download_url,
        ...(typeof 资产.size === 'number' ? { size: 资产.size } : {}),
        ...(typeof 资产.digest === 'string' && 资产.digest.startsWith('sha256:')
          ? { sha256: 资产.digest.slice('sha256:'.length) }
          : {}),
      }
    }
  }
  return 最好
}

function 读资产(值: unknown): GitHub资产 | undefined {
  if (typeof 值 !== 'object' || 值 === null) return undefined
  const o = 值 as Record<string, unknown>
  if (typeof o.name !== 'string' || typeof o.browser_download_url !== 'string') return undefined
  return {
    name: o.name,
    browser_download_url: o.browser_download_url,
    ...(typeof o.size === 'number' ? { size: o.size } : {}),
    ...(typeof o.digest === 'string' ? { digest: o.digest } : {}),
  }
}

/**
 * 检查 GitHub Releases 里最新桌面版。失败一律返回 `kind:'error'`，**不抛**给菜单层：
 * 更新检查失败不该打断用户手里的活。
 */
export async function 检查桌面更新(input: 更新检查输入): Promise<更新检查结果> {
  if (解析版本(input.currentVersion) === undefined) {
    return { kind: 'error', message: `当前版本不是三段 semver：${input.currentVersion}` }
  }
  const 请求 = input.fetchImpl ?? fetch
  let 响应: Response
  try {
    响应 = await 请求(input.releasesUrl ?? 桌面Releases接口, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'daluo-desktop-update-check',
      },
    })
  } catch (error) {
    return { kind: 'error', message: `连不上 GitHub Releases：${error instanceof Error ? error.message : String(error)}` }
  }
  if (!响应.ok) {
    const 限流 = 响应.status === 403 || 响应.status === 429 ? '（可能触发 GitHub API 限流，稍后再试）' : ''
    return { kind: 'error', message: `GitHub Releases 返回 HTTP ${String(响应.status)}${限流}` }
  }
  let 原始: unknown
  try {
    原始 = await 响应.json()
  } catch (error) {
    return { kind: 'error', message: `GitHub Releases 返回的不是 JSON：${error instanceof Error ? error.message : String(error)}` }
  }
  if (!Array.isArray(原始)) return { kind: 'error', message: 'GitHub Releases 返回形状不对（应为数组）' }

  let 最好: 更新信息 | undefined
  for (const 项 of 原始) {
    if (typeof 项 !== 'object' || 项 === null) continue
    const r = 项 as Record<string, unknown>
    if (r.draft === true || r.prerelease === true) continue
    if (!Array.isArray(r.assets)) continue
    const 资产 = 该架构的资产(r.assets.map(读资产).filter((x): x is GitHub资产 => x !== undefined), input.arch)
    if (资产 === undefined) continue
    const 页面 = typeof r.html_url === 'string' && 是允许的GitHub下载地址(r.html_url) ? r.html_url : 资产.url
    if (最好 === undefined || 比较版本(资产.version, 最好.version) > 0) {
      最好 = {
        kind: 'update',
        version: 资产.version,
        notes: typeof r.body === 'string' ? r.body.trim().slice(0, 4000) : '',
        downloadUrl: 资产.url,
        releaseUrl: 页面,
        ...(资产.size !== undefined ? { size: 资产.size } : {}),
        ...(资产.sha256 !== undefined ? { sha256: 资产.sha256 } : {}),
      }
    }
  }
  if (最好 === undefined) {
    return { kind: 'no-release', message: 'GitHub Releases 里还没有带 macOS DMG 的桌面版发布' }
  }
  return 比较版本(最好.version, input.currentVersion) > 0
    ? 最好
    : { kind: 'latest', version: 最好.version }
}
