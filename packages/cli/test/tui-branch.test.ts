import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, sessionsDirOf } from '@daluo/core'
import type { SessionEvent } from '@daluo/core/internal'
import { forkCurrent, newSessionFile, rewindCurrent } from '../src/tui/branch.ts'

/**
 * 由当前会话派生新会话（spec/tui.md 刀17c `/fork` 与刀17d `/rewind`，`tui/branch.ts`）。
 *
 * 三条判据：① 新日志的文件名**不覆盖**既有会话（同毫秒要递增避让——文件名即身份）；
 * ② 分叉是**只读源 + 忠实复制前缀**（源一个字不改，切割点的校验只有 core 一处）；
 * ③ 回退同样只动新文件，且**文件侧没动就得如实说**（不能让人以为「文件也回退了」）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-branch-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const ts = '2026-09-15T00:00:00.000Z'

/** 带工具调用的源会话：created(1) / user(2) / assistant+tool-call(3) / tool-result(4) / assistant(5)。
 *  自洽边界 = [1, 2, 4, 5]——seq 3 是「工具正在跑」，不是回合边界。 */
async function seedWithTool(dir: string): Promise<string> {
  const file = join(dir, 's-src.jsonl')
  const log = await EventLog.restore(file)
  const 事件: SessionEvent[] = [
    { sessionId: 's-src', seq: 1, ts, type: 'session/created' },
    { sessionId: 's-src', seq: 2, ts, type: 'message/user', content: '看一下文件' },
    { sessionId: 's-src', seq: 3, ts, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.ts' } }] },
    { sessionId: 's-src', seq: 4, ts, type: 'tool/result', toolCallId: 'c1', output: 'ok' },
    { sessionId: 's-src', seq: 5, ts, type: 'message/assistant', content: [{ type: 'text', text: '看完了' }] },
  ]
  for (const e of 事件) await log.append(e)
  return file
}

describe('新会话文件名（branch.ts）', () => {
  it('★ 同毫秒撞名就递增避让：不覆盖既有会话（文件名即身份，覆盖等于把别人的会话吞掉）', async () => {
    const cwd = await tempDir()
    const 毫秒 = Date.parse(ts)
    const 一 = newSessionFile(cwd, 毫秒)
    expect(basename(一)).toBe(`s-${毫秒}.jsonl`)
    await writeFile(一, '', 'utf8') // 这个名字被占了（真落盘才算占：`makeNewSessionLogFile` 只建目录）

    const 二 = newSessionFile(cwd, 毫秒)
    expect(二, '撞名要往前挪').not.toBe(一)
    expect(basename(二)).toBe(`s-${毫秒 + 1}.jsonl`)
    expect(newSessionFile(cwd, 毫秒), '它只找一个没人用的名字，反复问答案一样').toBe(二)
  })
})

describe('分叉当前会话（branch.ts）', () => {
  it('整个会话：新日志在会话目录里、身份由文件名给出、**源一个字不改**', async () => {
    const cwd = await tempDir()
    const sourceFile = await seedWithTool(cwd)
    const 源前 = await readFile(sourceFile, 'utf8')

    const { file } = await forkCurrent({ cwd, sourceFile })

    expect(file.startsWith(sessionsDirOf(cwd)), '新会话落在 .daluo/sessions 下（ls 与 /resume 才看得到）').toBe(true)
    expect(file).not.toBe(sourceFile)
    expect(await readFile(sourceFile, 'utf8'), '分叉不改源会话').toBe(源前)
    const 新 = await EventLog.restore(file)
    expect(新.snapshot().map((e) => e.seq), '前缀逐条复制（整个会话 ⇒ 到源末条）').toEqual([1, 2, 3, 4, 5])
    expect(新.snapshot()[0]?.sessionId, '★ 身份重写：日志里的 sessionId 就是新文件名（不撞源）').toBe(basename(file, '.jsonl'))
  })

  it('截至某条：前缀就到那儿（`atSeq` 是切割点）', async () => {
    const cwd = await tempDir()
    const sourceFile = await seedWithTool(cwd)
    const { file } = await forkCurrent({ cwd, sourceFile, atSeq: 4 })
    expect((await EventLog.restore(file)).snapshot().map((e) => e.seq)).toEqual([1, 2, 3, 4])
  })

  it('★ 切割点落在回合中间 ⇒ core 的报错原样上来（带两侧最近的合法锚点，用户照着改就能用）', async () => {
    const cwd = await tempDir()
    const sourceFile = await seedWithTool(cwd)
    await expect(forkCurrent({ cwd, sourceFile, atSeq: 3 })).rejects.toThrow(/回合边界/)
    await expect(forkCurrent({ cwd, sourceFile, atSeq: 3 })).rejects.toThrow(/最近的合法锚点/)
    // 失败**不留半截新会话**（校验在所有副作用之前——用户错误不该以「世界被改了一半」收场）
    expect(await readFile(sourceFile, 'utf8')).toContain('看一下文件')
  })
})

describe('回退到某一刻（branch.ts，刀17d）', () => {
  it('★ 回退 = 只读源 + 前缀新会话，**源一个字不改**；文件侧没动要如实回报', async () => {
    const cwd = await tempDir()
    const sourceFile = await seedWithTool(cwd)
    const 源前 = await readFile(sourceFile, 'utf8')

    const { file, result } = await rewindCurrent({ cwd, sourceFile, toSeq: 2 })

    expect(file).not.toBe(sourceFile)
    expect(file.startsWith(sessionsDirOf(cwd)), '新会话落在 .daluo/sessions 下').toBe(true)
    expect(await readFile(sourceFile, 'utf8'), '★ 回退不改源会话（回退错了不需要 unrevert，/resume 回源就是）').toBe(源前)
    const 新 = await EventLog.restore(file)
    expect(新.snapshot().map((e) => e.seq), '前缀就到 toSeq（之后的没跟过来）').toEqual([1, 2])
    expect(新.snapshot()[0]?.sessionId, '身份重写：新文件名就是新 sessionId').toBe(basename(file, '.jsonl'))

    // 临时目录不是 git 仓 / 没有影子快照 ⇒ 文件不动，**且必须说清为什么**（沉默会被读成「文件也回退了」）
    expect(result.toSeq).toBe(2)
    expect(result.fileRestore, '没有快照就不该有一个「恢复成功」的结果').toBeUndefined()
    expect(result.fileRestoreSkipped ?? '', '没动文件要给得出原因').not.toBe('')
    expect(result.reproposed, '文件没动 ⇒ 没有「原本要跑什么」可提').toEqual([])
  })

  it('★ 锚点落在回合中间 ⇒ 抛（报错里带两侧最近的合法锚点），且不留半截新会话', async () => {
    const cwd = await tempDir()
    const sourceFile = await seedWithTool(cwd)
    await expect(rewindCurrent({ cwd, sourceFile, toSeq: 3 })).rejects.toThrow(/回合边界/)
    await expect(rewindCurrent({ cwd, sourceFile, toSeq: 3 })).rejects.toThrow(/最近的合法锚点/)
    expect(await readFile(sourceFile, 'utf8')).toContain('看一下文件')
  })
})
