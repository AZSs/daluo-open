import { createServer, type Server } from 'node:http'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { backgroundRegistry, EventLog, resetBackgroundRegistry } from '@daluo/core/internal'
import { tuiOnce } from '../src/tui/tui.ts'
import { 有可用POSIX壳 } from '../../core/test/helpers/posix-shell.ts'

/**
 * **TUI 的真闭环**（`TODO.md` 的 `G10-22`：关键域不能只有 mock 单测）。
 *
 * `tui.test.ts` 之前只测**纯渲染函数**（submitUser / pushTool / renderLines）——
 * 那一条路答的是「面板怎么画」；另一条路是「真会话跑起来时它到底画出了什么」，此前**没有判据**。
 *
 * 本片跑 `tuiOnce`（headless 一次性）：**真装配**（`setupSession`：policy + guardian + 工具 + 技能 + 记忆）
 * + **真 `AgentRunner`** + **真工具**，LLM 走**本进程内的 mock**（离线、不要 key）。判据：
 * 输出含会话头 / 工具行（`⚙`）/ 模型回复，且**会话日志真的落了盘**。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tui-once-'))
  dirs.push(dir)
  return dir
}

/** 本进程内的 mock LLM：第一轮要 read_file，第二轮收尾（**不连网、不要 key**）。 */
async function startMockLlm(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  let 轮 = 0
  const server: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      轮 += 1
      // 先工具、后收尾（`read_file` 是只读工具，不需要权限确认）
      const message = 轮 === 1
        ? {
            role: 'assistant', content: null, reasoning_content: '先看一眼',
            tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: process.env['TUI_ONCE_TARGET'] }) } }],
          }
        : { role: 'assistant', content: '看完了：内容没问题。' }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: 轮 === 1 ? 'tool_calls' : 'stop', message }], usage: { prompt_tokens: 5, completion_tokens: 5 } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

const 相关env = ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL', 'HOME', 'XDG_CONFIG_HOME', 'TUI_ONCE_TARGET'] as const
let 备份: Record<string, string | undefined> = {}

afterEach(async () => {
  resetBackgroundRegistry() // 后台任务是进程级单例：用例之间不许串（issue #48 的判据会 spawn 真任务）
  for (const k of 相关env) {
    if (备份[k] === undefined) delete process.env[k]
    else process.env[k] = 备份[k]
  }
  备份 = {}
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

describe('TUI 真闭环（G10-22：tuiOnce 真会话 → 真输出）', () => {
  it('★ 真跑一轮：输出含会话头 / 工具行 / 回复，且会话日志真的落了盘', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const target = join(cwd, 'a.txt')
    await writeFile(target, 'v1\n', 'utf8')
    const mock = await startMockLlm()
    try {
      // 装配要用到的环境：LLM 指向本机 mock；HOME / XDG 指到临时目录（**绝不碰用户真实配置**）
      备份 = Object.fromEntries(相关env.map((k) => [k, process.env[k]]))
      process.env['DALUO_LLM_BASE_URL'] = mock.baseUrl
      process.env['DALUO_LLM_API_KEY'] = 'k'
      process.env['DALUO_LLM_MODEL'] = 'm'
      process.env['HOME'] = home
      process.env['XDG_CONFIG_HOME'] = join(home, '.config')
      process.env['TUI_ONCE_TARGET'] = target

      const { reply, output } = await tuiOnce('看看 a.txt 写了什么', cwd)

      expect(reply).toBe('看完了：内容没问题。')
      expect(output).toContain('daluo TUI · model m') // 会话头（真装配给的模型名）
      expect(output).toContain('✓ read_file') // ★ 工具行（刀3：成功色点 ✓ + 名称）：headless 这条路此前不画（本片补上）
      expect(output).toContain('看完了：内容没问题。') // 模型回复
      // ★ 会话日志真的落了盘（不是只在内存里跑）
      const 文件 = (await readdir(join(cwd, '.daluo', 'sessions'))).filter((f) => f.endsWith('.jsonl'))
      expect(文件.length).toBe(1)
      const log = await EventLog.restore(join(cwd, '.daluo', 'sessions', 文件[0]!))
      expect(log.snapshot().some((e) => e.type === 'tool/result')).toBe(true)
    } finally {
      await mock.close()
    }
  }, 60_000)

  /**
   * **一次性入口也要收掉进程内后台任务**（GitHub issue #48，`spec/bash-background.md` 决策 8）。
   *
   * `daluo tui "<prompt>"` 与 `daluo run` 是同一形态（跑完就 `return`，进程靠事件循环自然退出）——
   * 后台任务不在收尾时终止，那条命令的 timeout 就会决定进程寿命。这里只钉**接线**（registry 里
   * 不再有 running）；「进程不被吊住」那一半由 `background-exit-e2e.test.ts` 量墙钟。
   */
  it.skipIf(!有可用POSIX壳())('★ 一次性入口收尾：运行中的后台任务被终止', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const target = join(cwd, 'a.txt')
    await writeFile(target, 'v1\n', 'utf8')
    const mock = await startMockLlm()
    try {
      备份 = Object.fromEntries(相关env.map((k) => [k, process.env[k]]))
      process.env['DALUO_LLM_BASE_URL'] = mock.baseUrl
      process.env['DALUO_LLM_API_KEY'] = 'k'
      process.env['DALUO_LLM_MODEL'] = 'm'
      process.env['HOME'] = home
      process.env['XDG_CONFIG_HOME'] = join(home, '.config')
      process.env['TUI_ONCE_TARGET'] = target
      const { taskId } = backgroundRegistry().spawn('sleep 30', { cwd })
      expect(backgroundRegistry().get(taskId)!.status).toBe('running')

      await tuiOnce('看看 a.txt 写了什么', cwd)

      // issue #57：shutdown 只请求停止；等状态落定（进程退出/宽限后 KILL）再断言。
      for (let i = 0; i < 300 && backgroundRegistry().get(taskId)!.status === 'running'; i += 1) {
        await new Promise((r) => setTimeout(r, 10))
      }
      expect(backgroundRegistry().get(taskId)!.status, '一次性入口跑完 = 会话结束，不该还挂着后台任务').not.toBe('running')
    } finally {
      await mock.close()
    }
  }, 60_000)
})
