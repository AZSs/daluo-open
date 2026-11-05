import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { MAX_RESULTS } from '../src/refs.ts'
import { createDaluoServer } from '../src/server.ts'

/**
 * 建软链需要特权（Windows 普通用户没有 SeCreateSymbolicLinkPrivilege）。没有就跳过：
 * 判据是「软链不跟随」，不是「这台机器有没有权限建软链」。
 */
const 有软链权限 = ((): boolean => {
  const d = mkdtempSync(join(tmpdir(), 'daluo-symlink-probe-'))
  try {
    symlinkSync(d, join(d, 'probe'))
    return true
  } catch {
    return false
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})()

/**
 * `@` 引用候选发现（spec/file-reference.md，M2-2）。判据重心是上游那套**筛选纪律**：
 * 排除表、隐藏规则、打分档位、以及「候选只是辅助、越界与成环不许发生」。
 * 上游证据：dsh `packages/context/file-reference-local/src/search.ts`。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-refs-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

interface Candidate { path: string; kind: string }
async function refs(h: { base: string; cookie: string }, query: string): Promise<{ status: number; body: { candidates?: Candidate[]; truncated?: boolean } }> {
  const res = await fetch(`${h.base}/refs?query=${encodeURIComponent(query)}`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as { candidates?: Candidate[]; truncated?: boolean } }
}
const paths = (r: { body: { candidates?: Candidate[] } }): string[] => (r.body.candidates ?? []).map((c) => c.path)

describe('`@` 引用候选（spec/file-reference.md）', () => {
  it('★ 判据 1：排除表与隐藏规则——依赖/产物/版本控制目录不给，点文件要显式打点', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'src', 'nested'), { recursive: true })
    await mkdir(join(dir, 'node_modules'), { recursive: true })
    await mkdir(join(dir, 'dist'), { recursive: true })
    await mkdir(join(dir, '.git'), { recursive: true })
    await mkdir(join(dir, '.hidden'), { recursive: true })
    await mkdir(join(dir, 'lib'), { recursive: true })
    await writeFile(join(dir, 'README.md'), 'x')
    await writeFile(join(dir, 'src', 'a.ts'), 'x')
    await writeFile(join(dir, 'node_modules', 'junk.js'), 'x')
    await writeFile(join(dir, 'dist', 'out.js'), 'x')
    await writeFile(join(dir, '.git', 'config'), 'x')
    await writeFile(join(dir, '.hidden', 'secret.txt'), 'x')
    await writeFile(join(dir, 'lib', 'real.rb'), 'x') // 上游那条判断：lib 里可能是源码，**特意不排除**
    const h = await startServer(dir)
    try {
      const all = await refs(h, '')
      const got = paths(all)
      expect(got).toContain('src')
      expect(got).toContain('lib') // 不排除 lib（Ruby gem / 大量 npm 包把源码放这儿）
      expect(got).toContain('README.md')
      expect(got).not.toContain('node_modules')
      expect(got).not.toContain('dist')
      expect(got).not.toContain('.git')
      expect(got.some((p) => p.startsWith('.hidden')), '点目录要显式打点才给').toBe(false)
      // 显式打点之后才出现（一条一条地钉：隐藏规则不是「一律不给」）
      expect(paths(await refs(h, '.hidden'))).toContain('.hidden')
      // 响应里不得有绝对路径
      expect(JSON.stringify(all.body)).not.toContain(dir)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 2：打分档位——名字精确 > 前缀 > 包含 > 路径包含 > 子序列；目录有奖励', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'deep', 'deeper'), { recursive: true })
    await writeFile(join(dir, 'a.ts'), 'x') // 名字前缀命中
    await writeFile(join(dir, 'name-a.ts'), 'x') // 名字包含
    await writeFile(join(dir, 'deep', 'inside-a.ts'), 'x') // 路径包含
    await writeFile(join(dir, 'deep', 'deeper', 'z-a-very-far-k.ts'), 'x') // 只能子序列
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'a'), 'x') // 名字精确命中
    const h = await startServer(dir)
    try {
      const got = paths(await refs(h, 'a'))
      expect(got[0]).toBe('src/a') // 名字精确
      expect(got[1]).toBe('a.ts') // 名字前缀
      const insideIdx = got.indexOf('deep/inside-a.ts')
      const containIdx = got.indexOf('name-a.ts')
      expect(insideIdx).toBeGreaterThan(containIdx) // 「名字包含」优先于「路径包含」
      // 目录前缀查询：`deep/` 只在该目录内找（遍历起点被 query 的目录部分收窄）
      const inDeep = paths(await refs(h, 'deep/'))
      expect(inDeep).toContain('deep/deeper')
      expect(inDeep).toContain('deep/inside-a.ts')
      expect(inDeep).not.toContain('a.ts')
    } finally {
      await h.close()
    }
  })

  it.skipIf(!有软链权限)('★ 判据 3：越界与成环——软链不跟随（自引用软链不许把磁盘走穿），`..` 前缀回空', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'sub'), { recursive: true })
    await writeFile(join(dir, 'sub', 'real.txt'), 'x')
    await symlink(dir, join(dir, 'loop')) // 自引用：跟随就是无限循环
    await symlink('/etc', join(dir, 'escape')) // 越界
    await symlink('/etc/hosts', join(dir, 'hosts-link'))
    const h = await startServer(dir)
    try {
      const all = await refs(h, '')
      const got = paths(all)
      expect(got).not.toContain('loop')
      expect(got).not.toContain('escape')
      expect(got).not.toContain('hosts-link') // 软链一律不给（给了也点不开：/file 那道门会拒）
      expect(got).toContain('sub')
      expect(got).toContain('sub/real.txt')
      // 越界前缀：门在 refs 里被复用（起点也要过门，不只是子项）
      expect(paths(await refs(h, '../'))).toEqual([])
      expect(paths(await refs(h, 'sub/../..'))).toEqual([])
      expect(paths(await refs(h, 'escape/'))).toEqual([])
      expect(paths(await refs(h, '/etc'))).toEqual([]) // 绝对路径前缀：当作 fragment，不当地址
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 4：上限与认证——候选最多 20 条，无 cookie 401', async () => {
    const dir = await tempDir()
    const names = Array.from({ length: MAX_RESULTS + 6 }, (_, i) => `f${String(i).padStart(3, '0')}.txt`)
    await Promise.all(names.map((n) => writeFile(join(dir, n), '')))
    const h = await startServer(dir)
    try {
      const got = paths(await refs(h, 'f'))
      expect(got.length).toBe(MAX_RESULTS)
      expect(paths(await refs(h, ''))).not.toContain('f000.txt'.slice(0, 0)) // 空 query 也不炸
      expect((await fetch(`${h.base}/refs?query=x`)).status).toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 5：候选只带路径与类型（不回内容、不回绝对路径、不回大小）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'note.md'), 'secret-content-marker')
    const h = await startServer(dir)
    try {
      const res = await refs(h, 'note')
      expect(res.body.candidates).toEqual([{ path: 'note.md', kind: 'file' }])
      expect(JSON.stringify(res.body)).not.toContain('secret-content-marker')
    } finally {
      await h.close()
    }
  })
})
