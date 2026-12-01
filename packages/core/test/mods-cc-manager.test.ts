import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createModManager } from '../src/mods/manager.ts'

/**
 * **CC 桥接到 manager**（spec/mods-cc.md，接线段）：`hooks.json modules` 由 CC 运行时加载，
 * session.start/turn.complete 驱动 band，tool.call 的 deny 进现有决策面。
 */
const 临时: string[] = []
afterEach(async () => {
  await Promise.all(临时.map((d) => rm(d, { recursive: true, force: true })))
  临时.length = 0
})

async function 夹具(名: string): Promise<string> {
  const 根 = await mkdtemp(join(tmpdir(), `daluo-cc-${名}-`))
  临时.push(根)
  await cp(new URL(`./fixtures/cc-plugins/${名}`, import.meta.url), 根, { recursive: true })
  return 根
}

describe('CC mods 接 manager（AC-4）', () => {
  it('[AC-4] ★ hooks.json modules → CC 运行时；事件驱动 band 发布到状态带', async () => {
    const dir = await 夹具('token-weather')
    const m = createModManager({
      dir,
      workspace: dir,
      ccFacts: {
        sessionId: 's1',
        cwd: dir,
        usage: async () => ({ context: { tokens: 40_000, window: 200_000, percent: 20 } }),
      },
    })
    try {
      await m.cc就绪
      expect(m.装上).toContain('token-weather.mjs')
      await m.钩子('session.start', {})
      await m.钩子('turn.complete', {})
      const tree = m.树s().get('token-weather.mjs')
      expect(tree).toBeTruthy()
      const 文本 = JSON.stringify(tree)
      expect(文本).toContain('Clear')
      expect(文本).toContain('20% of context')
    } finally {
      m.关闭()
    }
  }, 15_000)

  it('[AC-4] ★ tool.call 的 CC {deny} 出现在钩子结果里；安全命令不拦', async () => {
    const dir = await 夹具('cc-guard')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      const 危险 = await m.钩子('tool.call', { toolName: 'bash', toolCallId: 't1', sessionId: 's1', input: { command: 'rm -rf /tmp/x' } }) as readonly { id: string; 结果s: readonly unknown[] }[]
      expect(JSON.stringify(危险)).toContain('guard: rm -rf blocked')
      const 安全 = await m.钩子('tool.call', { toolName: 'bash', toolCallId: 't2', sessionId: 's1', input: { command: 'ls' } }) as readonly { id: string; 结果s: readonly unknown[] }[]
      expect(JSON.stringify(安全)).not.toContain('deny')
    } finally {
      m.关闭()
    }
  }, 15_000)

  it('[AC-6] ★ ui.open 真放置：Pane 渲染进面板，Raster/Button 映射', async () => {
    const dir = await 夹具('cc-pane')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      expect(m.打开s().some((o) => o.id === 'pane.mjs')).toBe(true)
      const tree = m.面板s().get('pane.mjs')
      expect(tree).toBeTruthy()
      const 文本 = JSON.stringify(tree)
      expect(文本).toContain('PANE-OK')
      expect(文本).toContain('"type":"Raster"')
      expect(文本).toContain('"key":"go"')
    } finally {
      m.关闭()
    }
  }, 15_000)

  it('[AC-7] ★ CC command.register + command.run：/mods 可执行并回执 {text}', async () => {
    const dir = await 夹具('cc-pane')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      const 组 = m.命令s().find((c) => c.id === 'pane.mjs')
      expect(组?.commands.go).toBeTruthy()
      const r = await m.运行命令('pane.mjs', 'go') as { 文本?: string; 错误?: string }
      expect(r.错误).toBeUndefined()
      expect(r.文本).toBe('RAN')
    } finally {
      m.关闭()
    }
  })

  it('[AC-8] ★ 社区 TSX（@jsx h）+ 无扩展名相对 import：编译后能加载并渲染', async () => {
    // 运行时生成：.tsx 不进仓库（否则 tsc 会按无 jsx 选项扫到它）
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cc-tsx-'))
    临时.push(dir)
    await mkdir(join(dir, 'hooks'), { recursive: true })
    await writeFile(join(dir, 'plugin.json'), JSON.stringify({ name: 'cc-tsx' }), 'utf8')
    await writeFile(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./main.tsx'] }), 'utf8')
    await writeFile(join(dir, 'hooks', 'lib.ts'), "export const msg = 'TSX-OK'\n", 'utf8')
    await writeFile(join(dir, 'hooks', 'main.tsx'), `/* @jsx h */
import { msg } from './lib'
export function register(on) {
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    return <Box flexDirection="column"><Text>{msg}</Text></Box>
  })
}
`, 'utf8')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      expect(m.装上).toContain('main.tsx')
      await m.钩子('session.start', {})
      expect(JSON.stringify(m.树s().get('main.tsx'))).toContain('TSX-OK')
    } finally {
      m.关闭()
    }
  }, 15_000)

  it('[AC-10] ★ 真实视口：manager 的 ccViewport 传进 e.props（列数/行数）', async () => {
    const dir = await 夹具('cc-pane')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir }, ccViewport: () => ({ columns: 200, rows: 40 }) })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      expect(m.状态行s()).toContain('cols:200')
    } finally {
      m.关闭()
    }
  })

  it('[AC-12] ★ ui.blit 覆盖 Pane 里的 Raster（cells 2×1）', async () => {
    const dir = await 夹具('cc-pane')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      const 面板 = m.面板s().get('pane.mjs') as unknown as { children?: { type?: string; key?: string; cells?: string }[] }
      const 矩阵s = 面板?.children?.filter((c) => c.type === 'Raster') ?? []
      expect(矩阵s.find((c) => c.key === 'map')?.cells).toBe('ZZ')
      expect(矩阵s.find((c) => c.key === 'other')?.cells).toBe('xy')
    } finally {
      m.关闭()
    }
  })

  it('[AC-13] ★ $.process 白名单：node 可跑、rm 被拒', async () => {
    const dir = await 夹具('cc-process')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      const 行 = m.状态行s().join(' ')
      expect(行).toContain('out:P1')
      expect(行).toContain('白名单')
    } finally {
      m.关闭()
    }
  }, 20_000)

  it('[AC-12] ★ 重载后 blit 仍生效（cc请求重绘/ccFacts 不丢）', async () => {
    const dir = await 夹具('cc-pane')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      m.重载()
      await m.cc就绪
      await m.钩子('session.start', {})
      const 面板 = m.面板s().get('pane.mjs') as unknown as { children?: { type?: string; key?: string; cells?: string }[] }
      expect((面板?.children ?? []).find((c) => c.type === 'Raster' && c.key === 'map')?.cells).toBe('ZZ')
    } finally {
      m.关闭()
    }
  }, 20_000)

  it('[AC-14] ★ classic shell hooks：SessionStart 落盘、PreToolUse 输出 deny', async () => {
    const dir = await 夹具('cc-shell')
    const ws = await mkdtemp(join(tmpdir(), 'daluo-cc-shell-ws-'))
    临时.push(ws)
    const m = createModManager({ dir, workspace: ws, ccFacts: { sessionId: 's1', cwd: ws } })
    try {
      await m.cc就绪
      await m.钩子('session.start', { session: 's1', cwd: ws })
      await new Promise((r) => setTimeout(r, 100))
      const { readFile } = await import('node:fs/promises')
      expect(await readFile(join(ws, 'shell-ran.txt'), 'utf8')).toBe('ran')
      const 结果 = await m.钩子('tool.call', { toolName: 'bash', toolCallId: 't', sessionId: 's1', input: { command: 'ls' } }) as readonly { 结果s?: readonly unknown[] }[]
      const 文本 = JSON.stringify(结果)
      expect(文本).toContain('shell says no')
      expect(文本).toContain('exit-two-blocked')
      // prompt.submit 的字段归一：server 传 prompt、CLI 传 text，shell 都要收到 prompt
      await m.钩子('prompt.submit', { prompt: 'P-FROM-SERVER' })
      const 见 = await readFile(join(ws, 'prompt-seen.json'), 'utf8')
      expect(见).toContain('P-FROM-SERVER')
    } finally {
      m.关闭()
    }
  }, 20_000)

  it('[AC-15] ★ $.env / $.noun.event / $.tool.call 可用', async () => {
    const dir = await 夹具('cc-extra')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      const 行 = m.状态行s().join(' ')
      expect(行).toContain('env:V')
      expect(行).toContain('tool-no')
    } finally {
      m.关闭()
    }
  }, 15_000)

  it('[AC-15] ★ $.http.fetch 走真实 HTTP（本地 server）', async () => {
    const { createServer } = await import('node:http')
    const 服务器 = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('HTTP-OK') })
    await new Promise<void>((r) => 服务器.listen(0, '127.0.0.1', r))
    const 地址 = 服务器.address()
    const 端口 = typeof 地址 === 'object' && 地址 !== null ? 地址.port : 0
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cc-http-'))
    临时.push(dir)
    await mkdir(join(dir, 'hooks'), { recursive: true })
    await writeFile(join(dir, 'plugin.json'), JSON.stringify({ name: 'cc-http' }), 'utf8')
    await writeFile(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./h.mjs'] }), 'utf8')
    await writeFile(join(dir, 'hooks', 'h.mjs'), `export function register(on) {
  on('session.start', async ($) => {
    const r = await $.http.fetch('http://127.0.0.1:${端口}/x')
    await $.ui.status('http:' + String(r.status) + ':' + r.text)
  })
}
`, 'utf8')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      expect(m.状态行s().join(' ')).toContain('http:200:HTTP-OK')
    } finally {
      m.关闭()
      await new Promise<void>((r) => 服务器.close(() => r()))
    }
  }, 20_000)

  it('[AC-16] ★ 多 Pane（复合 id）+ 按钮回调回传', async () => {
    const dir = await 夹具('cc-multi')
    const m = createModManager({ dir, workspace: dir, ccFacts: { sessionId: 's1', cwd: dir } })
    try {
      await m.cc就绪
      await m.钩子('session.start', {})
      const keys = [...m.面板s().keys()].filter((k) => k.startsWith('multi.mjs#'))
      expect(keys.sort()).toEqual(['multi.mjs#a', 'multi.mjs#b'])
      expect(m.打开s().filter((o) => o.id.startsWith('multi.mjs#')).length).toBe(2)
      await m.事件('multi.mjs#a', 'press', 'goA')
      await new Promise((r) => setTimeout(r, 50))
      expect(m.状态行s()).toContain('pressed-A')
    } finally {
      m.关闭()
    }
  }, 15_000)

  it('[AC-18] ★ $.fs 接受工作区内的绝对路径（CC rootedAt 语义）', async () => {
    const dir = await 夹具('cc-fs')
    const ws = await mkdtemp(join(tmpdir(), 'daluo-cc-fs-ws-'))
    临时.push(ws)
    await writeFile(join(ws, 'data.txt'), 'ABS-OK', 'utf8')
    const m = createModManager({ dir, workspace: ws, ccFacts: { sessionId: 's1', cwd: ws } })
    try {
      await m.cc就绪
      await m.钩子('session.start', { cwd: ws })
      expect(m.状态行s()).toContain('abs:ABS-OK|list:file:6|stat:file')
    } finally {
      m.关闭()
    }
  })
})
