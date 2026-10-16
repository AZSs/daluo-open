import { existsSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, repairLedgerPathOf } from '@daluo/core'
import { readSession } from '../src/tui/resume.ts'

/**
 * `/resume` 采纳时读那份日志的路（spec/tui.md 刀17b，`tui/resume.ts`）。
 *
 * 两条判据：① 三样东西**都不新造**（身份/标题取日志里的事实、历史只留正文）；
 * ② **只读**——末行残行只报不修，文件与修复账本都不因为「看了一眼」而变（这是它与
 * `EventLog.restore` 的关键分野，`spec/session-replay.md` 决策 3）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-resume-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一份会话日志：created + 一轮问答（+ 可选改名），返回文件名。 */
async function seed(dir: string, opts: { title?: string } = {}): Promise<string> {
  const file = join(dir, 's-1.jsonl')
  const log = await EventLog.restore(file)
  const ts = new Date(Date.UTC(2026, 9, 16, 11, 39)).toISOString()
  await log.append({ sessionId: 't-7', seq: 1, ts, type: 'session/created' })
  await log.append({ sessionId: 't-7', seq: 2, ts, type: 'message/user', content: '第一句' })
  await log.append({ sessionId: 't-7', seq: 3, ts, type: 'message/assistant', content: [{ type: 'text', text: '答完了' }] })
  if (opts.title !== undefined) await log.append({ sessionId: 't-7', seq: 4, ts, type: 'session/renamed', title: opts.title })
  return file
}

describe('读一份历史会话（resume.ts，spec/tui.md 刀17b）', () => {
  it('身份与标题取**日志里那条**；历史只留用户与助手的正文', async () => {
    const dir = await tempDir()
    const file = await seed(dir, { title: '缓存' })
    const r = await readSession(file)
    expect(r.sessionId).toBe('t-7')
    expect(r.title).toBe('缓存')
    expect(r.entries).toEqual([
      { role: 'user', text: '第一句' },
      { role: 'assistant', text: '答完了' },
    ])
    expect(r.省略).toBe(0)
    expect(r.tornTail).toBe(false)
  })

  it('还没起名的会话：`title` 是空串（不编一个「未命名」出来——那条规矩在壳那边）', async () => {
    const dir = await tempDir()
    expect((await readSession(await seed(dir))).title).toBe('')
  })

  it('★ 只读：末行残行**只报不修**——文件原文一字不动，修复账本也不写', async () => {
    const dir = await tempDir()
    const file = await seed(dir)
    // 物理残行 = 末行 JSON 解析不了（进程被强杀/断电写一半）。补在完整日志之后才是残行，不是脏数据。
    await appendFile(file, '{"sessionId":"t-7","seq":9,"ts":"2026-10-16T11:40:0', 'utf8')
    const 前 = await readFile(file, 'utf8')

    const r = await readSession(file)

    expect(r.tornTail, '末行是断的⇒如实报（壳在换会话的回执里说出来）').toBe(true)
    expect(r.entries, '断的只是尾巴，完整事件照常回放').toHaveLength(2)
    expect(await readFile(file, 'utf8'), '只读重放不改被看的那份日志').toBe(前)
    expect(existsSync(repairLedgerPathOf(file)), '没修就没什么可记账的').toBe(false)
  })
})
