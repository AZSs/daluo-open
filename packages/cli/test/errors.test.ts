import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, loadLlmConfig } from '@daluo/core'
// 按**源码路径**引那个类（不在 core 策展导出面上，改导出面要动 api-surface 快照——不值得为一个判据动：
// 跨包按源码路径引在测试里是本仓既有手法，server 侧多条判据也这么引 core）
import { LlmTimeoutError } from '../../core/src/llm/retry.ts'
import { classifyCliError } from '../src/errors.ts'

/** CLI 错误分类（spec/b1-cli.md）：config/corrupt/network/timeout/unknown → kind + 稳定 exit code + hint。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-err-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('classifyCliError', () => {
  it('config：真实 loadLlmConfig 缺 DALUO_LLM_*（zod env parse throw）→ kind config exit 3 hint 指引 .env', () => {
    let err: unknown
    try {
      loadLlmConfig({}) // 缺三个 DALUO_LLM_*
    } catch (e) {
      err = e
    }
    const c = classifyCliError(err)
    expect(c.kind).toBe('config')
    expect(c.exitCode).toBe(3)
    expect(c.hint).toContain('DALUO_LLM_')
  })

  it('corrupt：EventLog.restore 读到损坏日志 → kind corrupt exit 4 hint 含 [corrupt]', async () => {
    const dir = await tempDir()
    const file = join(dir, 'bad.jsonl')
    await writeFile(file, 'garbage-not-json\n{{{', 'utf8')
    let err: unknown
    try {
      await EventLog.restore(file)
    } catch (e) {
      err = e
    }
    const c = classifyCliError(err)
    expect(c.kind).toBe('corrupt')
    expect(c.exitCode).toBe(4)
    expect(c.hint).toContain('[corrupt]')
  })

  it('network：fetch failed 顶层 + cause ECONNREFUSED → kind network exit 1', () => {
    const cause = new Error('connect ECONNREFUSED 1.2.3.4:443')
    const err = new Error('fetch failed', { cause })
    const c = classifyCliError(err)
    expect(c.kind).toBe('network')
    expect(c.exitCode).toBe(1)
    expect(c.hint).toContain('DALUO_LLM_BASE_URL')
  })

  // 原断言「AbortError → timeout」是错的（daluo 自审发现 #4）：Ctrl-C 中断也 abort 出 AbortError，
  // 归 timeout 会让「用户主动中断」被打成「请重试」。现在单独归 interrupted（exit 130）。
  it('interrupted：AbortError（用户中断）→ kind interrupted exit 130，不提示重试', () => {
    const err = new Error('This operation was aborted')
    err.name = 'AbortError'
    const c = classifyCliError(err)
    expect(c.kind).toBe('interrupted')
    expect(c.exitCode).toBe(130)
    expect(c.hint ?? '').not.toContain('重试')
  })

  it('timeout：TimeoutError → kind timeout exit 1 hint 含重试', () => {
    const err = new Error('request timed out')
    err.name = 'TimeoutError'
    const c = classifyCliError(err)
    expect(c.kind).toBe('timeout')
    expect(c.exitCode).toBe(1)
    expect(c.hint).toContain('重试')
  })

  it('timeout：**LlmTimeoutError 按类名认**（不靠文案）——流式 watchdog 那条不含 timeout 字样', () => {
    // 现场（2026-09-21 查 2026-09-14 那条 TODO 时发现）：超时是 **`LlmTimeoutError`**（`retry.ts:34`，
    // name 就是它），而这里原先只认 `TimeoutError` + 文案里的 "timeout"。两条超时路径里，
    // 首字节超时的文案恰好含 "timeout"（于是碰巧分类对），而**流式 idle watchdog** 的文案是
    // `LLM streaming: idle 超过 90000ms 无数据（watchdog）`——一个 timeout 字样都没有 ⇒
    // 落到 `unknown`：退出码仍是 1（不致误报成功），但 kind 与 hint 全错，用户看不到「可重试」。
    const err = new LlmTimeoutError('LLM streaming: idle 超过 90000ms 无数据（watchdog）')
    const c = classifyCliError(err)
    expect(c.kind, '按类名认，别靠文案').toBe('timeout')
    expect(c.exitCode).toBe(1)
    expect(c.hint, '超时要给出可操作的提示').toContain('重试')
  })

  it('unknown：其他错误 → kind unknown exit 1', () => {
    const c = classifyCliError(new Error('something unexpected'))
    expect(c.kind).toBe('unknown')
    expect(c.exitCode).toBe(1)
  })

  it('非 Error（字符串抛）也兜底 unknown 不崩', () => {
    const c = classifyCliError('plain string')
    expect(c.kind).toBe('unknown')
  })
})

describe('配置缺失的用户可读提示（spec：首次体验，对齐 claudecode 的错误文案常量思路）', () => {
  function missingConfigError(env: Record<string, string>): unknown {
    try {
      loadLlmConfig(env)
      return undefined
    } catch (e) {
      return e
    }
  }

  it('缺全部 DALUO_LLM_* → message 是人话，不含 zod 内部 JSON', () => {
    const c = classifyCliError(missingConfigError({}))
    expect(c.message).toBeDefined()
    expect(c.message).not.toContain('invalid_type') // zod 内部码不外泄
    expect(c.message).not.toContain('"expected"')
    expect(c.message).not.toContain('received undefined')
    expect(c.message).toContain('未配置') // 人话
  })

  it('缺哪几项就列哪几项（可操作）', () => {
    const c = classifyCliError(missingConfigError({ DALUO_LLM_API_KEY: 'k' }))
    expect(c.message).toContain('DALUO_LLM_BASE_URL')
    expect(c.message).toContain('DALUO_LLM_MODEL')
    expect(c.message).not.toContain('DALUO_LLM_API_KEY') // 已提供的不用列
  })

  it('base_url 非法（非 url）→ 指出该项与原因', () => {
    const c = classifyCliError(
      missingConfigError({ DALUO_LLM_BASE_URL: 'not-a-url', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }),
    )
    expect(c.message).toContain('DALUO_LLM_BASE_URL')
  })

  it('hint 指向配置方式（含配置文件与 README）', () => {
    const c = classifyCliError(missingConfigError({}))
    expect(c.hint).toContain('DALUO_LLM_')
  })

  it('非 config 类错误的 message 不被改动（回归）', () => {
    const c = classifyCliError(new Error('fetch failed'))
    expect(c.message).toBeUndefined() // 非 config 不设自定义 message，走原 error.message
  })
})
