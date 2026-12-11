import { describe, expect, it } from 'vitest'

import {
  检查桌面更新,
  比较版本,
  是允许的GitHub下载地址,
  解析桌面资产名称,
  解析版本,
  type 更新检查输入,
} from '../src/update.ts'

function 响应(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function release(input: {
  tag?: string
  draft?: boolean
  prerelease?: boolean
  notes?: string
  assets: readonly { name: string; url?: string; size?: number; digest?: string }[]
}): unknown {
  return {
    tag_name: input.tag ?? 'desktop-v0.6.21',
    draft: input.draft ?? false,
    prerelease: input.prerelease ?? false,
    body: input.notes ?? '更新说明',
    html_url: `https://github.com/AZSs/daluo/releases/tag/${input.tag ?? 'desktop-v0.6.21'}`,
    assets: input.assets.map((a) => ({
      name: a.name,
      browser_download_url: a.url ?? `https://github.com/AZSs/daluo/releases/download/${input.tag ?? 'desktop-v0.6.21'}/${encodeURIComponent(a.name)}`,
      ...(a.size !== undefined ? { size: a.size } : {}),
      ...(a.digest !== undefined ? { digest: a.digest } : {}),
    })),
  }
}

function 跑(releases: unknown, currentVersion = '0.6.20', arch: 'arm64' | 'x64' = 'arm64', status = 200): Promise<Awaited<ReturnType<typeof 检查桌面更新>>> {
  const fetchImpl = (async () => 响应(releases, status)) as unknown as typeof fetch
  const input: 更新检查输入 = { currentVersion, arch, fetchImpl }
  return 检查桌面更新(input)
}

describe('桌面更新检查（GitHub Releases，轻量提示）', () => {
  it('★ 版本：三段比较，预发布后缀归同一代；非法版本不参与比较', () => {
    expect(解析版本('v0.7.0')).toEqual([0, 7, 0])
    expect(解析版本('0.7.0-beta.1')).toEqual([0, 7, 0])
    expect(解析版本('0.7')).toBeUndefined()
    expect(比较版本('0.7.0', '0.6.20')).toBeGreaterThan(0)
    expect(比较版本('0.6.20', '0.6.20-beta.1')).toBe(0)
    expect(比较版本('bad', '0.0.0')).toBe(0)
  })

  it('★ 只认本仓库 GitHub Releases 的 HTTPS 下载地址', () => {
    expect(是允许的GitHub下载地址('https://github.com/AZSs/daluo/releases/download/desktop-v0.6.21/a.dmg')).toBe(true)
    expect(是允许的GitHub下载地址('http://github.com/AZSs/daluo/releases/download/x/a.dmg')).toBe(false)
    expect(是允许的GitHub下载地址('https://evil.example/AZSs/daluo/releases/download/x/a.dmg')).toBe(false)
    expect(是允许的GitHub下载地址('https://github.com/other/repo/releases/download/x/a.dmg')).toBe(false)
  })

  it('★ DMG 资产名必须带桌面版本与平台（发布命名就是协议）', () => {
    expect(解析桌面资产名称('大罗-0.6.21-mac-arm64.dmg')).toEqual({ version: '0.6.21', arch: 'arm64' })
    expect(解析桌面资产名称('daluo-0.6.21-mac-x64.dmg')).toEqual({ version: '0.6.21', arch: 'x64' })
    expect(解析桌面资产名称('大罗-0.6.21-mac-universal.dmg')).toEqual({ version: '0.6.21', arch: 'universal' })
    expect(解析桌面资产名称('daluo-cli-0.7.0.tgz')).toBeUndefined()
    expect(解析桌面资产名称('大罗-0.6.21-win-x64.exe')).toBeUndefined()
  })

  it('★ 从多个 release 里选最高桌面版：CLI-only / draft / prerelease 全忽略', async () => {
    const r = await 跑([
      release({ tag: 'v0.9.0', assets: [{ name: 'daluo-cli-0.9.0.tgz' }] }),
      release({ tag: 'desktop-v0.6.21', assets: [{ name: '大罗-0.6.21-mac-arm64.dmg', size: 123, digest: 'sha256:abc' }] }),
      release({ tag: 'desktop-v0.6.22', draft: true, assets: [{ name: '大罗-0.6.22-mac-arm64.dmg' }] }),
      release({ tag: 'desktop-v0.6.23', prerelease: true, assets: [{ name: '大罗-0.6.23-mac-arm64.dmg' }] }),
      release({ tag: 'desktop-v0.6.24', assets: [{ name: '大罗-0.6.24-mac-x64.dmg' }] }),
    ])
    expect(r.kind).toBe('update')
    if (r.kind !== 'update') return
    expect(r.version).toBe('0.6.21')
    expect(r.notes).toBe('更新说明')
    expect(r.size).toBe(123)
    expect(r.sha256).toBe('abc')
    expect(r.downloadUrl).toContain('/desktop-v0.6.21/')
  })

  it('★ 同版本 ⇒ latest；没有带 DMG 的 release ⇒ no-release', async () => {
    const 已最新 = await 跑([release({ tag: 'desktop-v0.6.20', assets: [{ name: '大罗-0.6.20-mac-arm64.dmg' }] })])
    expect(已最新).toEqual({ kind: 'latest', version: '0.6.20' })
    const 无 = await 跑([release({ tag: 'v0.9.0', assets: [{ name: 'daluo-cli-0.9.0.tgz' }] })])
    expect(无.kind).toBe('no-release')
  })

  it('★ 恶意资产地址即使名字对也不下载（跳过它）', async () => {
    const r = await 跑([release({
      tag: 'desktop-v0.6.21',
      assets: [{ name: '大罗-0.6.21-mac-arm64.dmg', url: 'https://evil.example/a.dmg' }],
    })])
    expect(r.kind).toBe('no-release')
  })

  it('★ 网络/HTTP/JSON 失败都返回 error，不抛给菜单', async () => {
    const fetch抛 = (async () => { throw new Error('offline') }) as unknown as typeof fetch
    expect((await 检查桌面更新({ currentVersion: '0.6.20', arch: 'arm64', fetchImpl: fetch抛 })).kind).toBe('error')
    const 限流 = await 跑([], '0.6.20', 'arm64', 403)
    expect(限流.kind).toBe('error')
    if (限流.kind === 'error') expect(限流.message).toContain('限流')
    const 坏JSON = await 检查桌面更新({
      currentVersion: '0.6.20',
      arch: 'arm64',
      fetchImpl: (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch,
    })
    expect(坏JSON.kind).toBe('error')
  })
})
