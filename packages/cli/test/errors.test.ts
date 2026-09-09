import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, loadLlmConfig } from '@daluo/core'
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

  it('timeout：AbortError → kind timeout exit 1 hint 含重试', () => {
    const err = new Error('This operation was aborted')
    err.name = 'AbortError'
    const c = classifyCliError(err)
    expect(c.kind).toBe('timeout')
    expect(c.exitCode).toBe(1)
    expect(c.hint).toContain('重试')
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
