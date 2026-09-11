import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MemoryLog } from '@daluo/core'
import type { Tool } from '@daluo/core'
import { assembleTools, sessionIndexFileOf, resolveSessionIndex } from '../src/cli-shared.ts'

/**
 * 会话检索索引装配（spec/derived-index.md 第一实例）：DALUO_SEARCH_INDEX=off 关闭、缺省开启；
 * 未开/不可用时 session_search 仍以扫描路径正常工作（fail-soft 零降级）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-idxasm-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const HEADER = '{"$daluoFormat":1}\n'
const line = (seq: number, ev: Record<string, unknown>) =>
  JSON.stringify({ sessionId: 's1', seq, ts: `2026-09-10T0${seq}:00:00.000Z`, ...ev }) + '\n'

/** 造一个含一条可检索会话的 cwd。 */
async function seedCwd(): Promise<string> {
  const cwd = await tempDir()
  const sessions = join(cwd, '.daluo', 'sessions')
  await mkdir(sessions, { recursive: true })
  await writeFile(
    join(sessions, 'a.jsonl'),
    HEADER + line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: '部署方案讨论' }),
    'utf8',
  )
  return cwd
}

/** 造 memory stores（每测试独立文件，避免串用）。 */
async function memStores(cwd: string, name = 'm.jsonl') {
  return { projects: await MemoryLog.restore(join(cwd, name)) }
}

function findSearch(tools: readonly Tool[]): Tool {
  const t = tools.find((x) => x.name === 'session_search')
  expect(t).toBeDefined()
  return t as Tool
}

describe('resolveSessionIndex（env 开关，fail-soft）', () => {
  it('缺省开启', async () => {
    expect(resolveSessionIndex(await tempDir(), {})).toBeDefined()
  })

  it.each(['off', 'OFF', '0', 'false', 'disabled'])('关闭值「%s」→ 不建索引', async (v) => {
    expect(resolveSessionIndex(await tempDir(), { DALUO_SEARCH_INDEX: v })).toBeUndefined()
  })

  it.each(['on', '1', 'true', ''])('开启值「%s」→ 建索引', async (v) => {
    const idx = resolveSessionIndex(await tempDir(), { DALUO_SEARCH_INDEX: v })
    expect(idx).toBeDefined()
    idx?.close()
  })

  it('无法识别的值 → 按开启处理 + warn（配了才提示）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const idx = resolveSessionIndex(await tempDir(), { DALUO_SEARCH_INDEX: 'maybe' })
      expect(idx).toBeDefined()
      expect(warn).toHaveBeenCalled()
      idx?.close()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('assembleTools 装配（三件套）', () => {
  it('未配 env（缺省开启）→ session_search 在，且首次检索后生成索引文件', async () => {
    const cwd = await seedCwd()
    const asm = await assembleTools({ cwd, env: {}, memory: await memStores(cwd) })
    try {
      const out = (await findSearch(asm.tools).run({ query: '部署' })) as { kind: string; output?: string }
      expect(out.kind).toBe('success')
      expect(String(out.output)).toContain('部署')
      const head = await readFile(sessionIndexFileOf(cwd)) // 索引文件已建立
      expect(head.subarray(0, 15).toString('utf8')).toBe('SQLite format 3')
    } finally {
      await asm.close()
    }
  })

  it('DALUO_SEARCH_INDEX=off → 工具仍在且检索正常，但不生成索引文件', async () => {
    const cwd = await seedCwd()
    const asm = await assembleTools({ cwd, env: { DALUO_SEARCH_INDEX: 'off' }, memory: await memStores(cwd) })
    try {
      const out = (await findSearch(asm.tools).run({ query: '部署' })) as { kind: string; output?: string }
      expect(out.kind).toBe('success')
      expect(String(out.output)).toContain('部署')
      await expect(readFile(sessionIndexFileOf(cwd))).rejects.toThrow() // 未建
    } finally {
      await asm.close()
    }
  })

  it('索引不可用（.daluo/index 被文件占住）→ 检索仍正确（回落扫描，fail-soft）', async () => {
    const cwd = await seedCwd()
    await mkdir(join(cwd, '.daluo'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'index'), 'blocker', 'utf8') // 占住 index 路径 → 无法建库

    const asm = await assembleTools({ cwd, env: {}, memory: await memStores(cwd) })
    try {
      const out = (await findSearch(asm.tools).run({ query: '部署' })) as { kind: string; output?: string }
      expect(out.kind).toBe('success')
      expect(String(out.output)).toContain('部署') // 仍命中（扫描回落）
    } finally {
      await asm.close()
    }
  })

  it('close 幂等（含索引关闭）', async () => {
    const cwd = await seedCwd()
    const asm = await assembleTools({ cwd, env: {}, memory: await memStores(cwd) })
    await findSearch(asm.tools).run({ query: '部署' })
    await asm.close()
    await asm.close()
  })

  it('走索引与走扫描的检索输出一致（用户可见零差异）', async () => {
    const cwd = await seedCwd()
    const withIdx = await assembleTools({ cwd, env: {}, memory: await memStores(cwd, 'm1.jsonl') })
    const withoutIdx = await assembleTools({
      cwd,
      env: { DALUO_SEARCH_INDEX: 'off' },
      memory: await memStores(cwd, 'm2.jsonl'),
    })
    try {
      const a = await findSearch(withIdx.tools).run({ query: '部署' })
      const b = await findSearch(withoutIdx.tools).run({ query: '部署' })
      expect(a).toEqual(b)
    } finally {
      await withIdx.close()
      await withoutIdx.close()
    }
  })
})
