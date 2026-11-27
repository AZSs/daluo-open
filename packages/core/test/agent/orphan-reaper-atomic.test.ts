import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 孤儿账本路径, 记录子进程, 收孤儿 } from '../../src/agent/orphan-reaper.ts'

let 空读次数 = 0
const 清: string[] = []
const 目录 = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'daluo-reaper-'))
  清.push(d)
  return d
}
afterEach(() => {
  for (const d of 清.splice(0)) rmSync(d, { recursive: true, force: true })
})

/**
 * **[AC-54] 清账必须是原子写（U-31）**。
 *
 * 这一条是**今天三次提交被拦里两次的直接成因**：收尸器原来用 `writeFile`（就地截断再写），
 * 并发读会撞上「文件是空的」那几毫秒 —— `serve.test.ts` 的「活着的不许动」读到空串而变红，
 * 单跑恒绿只因恰好没撞上。**判据必须直接钉住「读者永远看不到空账本」**，
 * 而不是靠「测试跑得快就没问题」。
 */
describe('[AC-54] 孤儿账本清账的原子性（U-31）', () => {
  it('★ 一边清账一边读，读者**永远看不到空账本**', async () => {
    const d = 目录()
    const 文件 = 孤儿账本路径(d)
    // 一个「死」条目（pid 用一个必然不存在的值）+ 一条活的（当前进程，必须被保留）
    const 死 = await 记录子进程(d, { pid: 999_999_999, command: 'node dead', cwd: d, startedAt: new Date().toISOString(), taskId: 'dead' }).then(() => true)
    void 死
    await 记录子进程(d, { pid: process.pid, command: 'node live', cwd: d, startedAt: new Date().toISOString(), taskId: 'live' })

    空读次数 = 0
    let 读次 = 0
    let 停 = false
    const 读者 = (async (): Promise<void> => {
      while (!停) {
        try {
          const 文 = readFileSync(文件, 'utf8')
          读次 += 1
          if (文.trim() === '') 空读次数 += 1
        } catch {
          // 文件暂时不在也算「没读到」——但**不许**因此把断言的意图放宽（见下）
          读次 += 1
          空读次数 += 1
        }
        await new Promise<void>((r) => setTimeout(r, 0))
      }
    })()
    // 反复清账（每次都只保留活的那条）——旧实现会在这期间反复「截断 → 写」
    for (let i = 0; i < 40; i += 1) await 收孤儿(d)
    停 = true
    await 读者

    expect(读次, '读者至少得真的读过（否则这条判据是空测）').toBeGreaterThan(10)
    expect(空读次数, `★ ${String(读次)} 次读里有 ${String(空读次数)} 次读到空/缺 —— 清账不是原子的`).toBe(0)
    // 清完账后活的那条必须还在（原子写不该把账本写丢）
    expect(readFileSync(文件, 'utf8')).toContain(`"pid":${process.pid}`)
  })
})
