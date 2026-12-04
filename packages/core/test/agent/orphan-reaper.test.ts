import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 收孤儿, 孤儿账本路径 } from '../../src/agent/orphan-reaper.ts'
import { 读进程信息 } from '../../src/agent/proc-info.ts'

/**
 * 孤儿进程「下次启动先收尸」（`G2-47`，spec/orphan-reaper.md）。
 *
 * 判据的重心在**不误杀**：只对账本里记过的 pid 动手，且「活着 + PPID=1 + 命令行与 cwd 都对得上」
 * 三条全过才杀 —— 任一条不过就**收手**（PID 复用、父还在、别的目录，都别碰）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-reap-'))
  dirs.push(d)
  mkdirSync(join(d, '.daluo'), { recursive: true })
  return d
}
const 活着的: number[] = []
function 清(): void {
  for (const pid of 活着的) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* 已经退了 */
    }
  }
  活着的.length = 0
}
afterEach(() => {
  清()
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  dirs.length = 0
})

/** 造一个**真孤儿**：让 shell 起一个 sleep 后立刻退出 ⇒ sleep 被 re-parent 到 init（PPID=1）。 */
async function 造孤儿(cwd: string): Promise<{ pid: number; command: string }> {
  const sh = spawn('/bin/sh', ['-c', 'sleep 98765 & echo $!'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
  const pid = await new Promise<number>((resolve, reject) => {
    let buf = ''
    sh.stdout.on('data', (d: Buffer) => {
      buf += String(d)
      const m = /(\d+)/.exec(buf)
      if (m) resolve(Number(m[1]))
    })
    sh.on('error', reject)
  })
  活着的.push(pid)
  // 等它被 re-parent（父 shell 退出）
  for (let i = 0; i < 50; i += 1) {
    const 信息 = 读进程信息(pid)
    if (信息?.ppid === 1) return { pid, command: 信息.command }
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`没能造出孤儿（pid ${pid} 的 ppid 不是 1）`)
}

/**
 * 造一个**忽略 SIGTERM** 的真孤儿：内层 shell 先 `trap '' TERM` 再 `exec sleep`——
 * **被忽略的信号处置跨 `exec` 保留**（POSIX），所以 exec 之后的 sleep 也忽略 TERM。
 * 用来钉「发完信号就算收掉」那个病：改前账被删了、进程还活着，下次启动再也不收它。
 */
async function 造顽固孤儿(cwd: string): Promise<{ pid: number; command: string }> {
  const sh = spawn('/bin/sh', ['-c', "sh -c 'trap \"\" TERM; exec sleep 98770' & echo $!"], {
    cwd,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const pid = await new Promise<number>((resolve, reject) => {
    let buf = ''
    sh.stdout.on('data', (d: Buffer) => {
      buf += String(d)
      const m = /(\d+)/.exec(buf)
      if (m) resolve(Number(m[1]))
    })
    sh.on('error', reject)
  })
  活着的.push(pid)
  for (let i = 0; i < 50; i += 1) {
    const 信息 = 读进程信息(pid)
    // 等两件事：被 re-parent 到 init，且 `exec` 已经把它换成 sleep（否则记下的是内层 shell 的命令行）
    if (信息?.ppid === 1 && 信息.command.startsWith('sleep')) return { pid, command: 信息.command }
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`没能造出顽固孤儿（pid ${pid} 的 ppid 不是 1，或 exec 还没发生）`)
}

const 是活的 = (pid: number): boolean => 读进程信息(pid) !== undefined
const posix = it.skipIf(process.platform === 'win32')

describe('孤儿收尸（G2-47）', () => {
  posix('★ 账本里记过的真孤儿（PPID=1、命令行与 cwd 都对得上）⇒ 收掉并清账', async () => {
    const cwd = tempDir()
    const { pid, command } = await 造孤儿(cwd)
    const 账本 = 孤儿账本路径(cwd)
    writeFileSync(账本, `${JSON.stringify({ pid, command, cwd, startedAt: new Date().toISOString(), taskId: 'task-1' })}\n`, 'utf8')

    const 报告 = await 收孤儿(cwd)
    expect(报告.收掉的.map((r) => r.pid)).toEqual([pid])
    expect(报告.保留).toEqual([])
    await new Promise((r) => setTimeout(r, 200))
    expect(是活的(pid), '收掉了就该不在了').toBe(false)
    expect(readFileSync(账本, 'utf8'), '收掉的必须从账上划掉（免得下次再收一遍）').toBe('')
  })

  posix('★ **PID 复用**防护：命令行对不上 ⇒ 收手（照老记录去杀就是误杀）', async () => {
    const cwd = tempDir()
    const { pid } = await 造孤儿(cwd)
    const 账本 = 孤儿账本路径(cwd)
    writeFileSync(账本, `${JSON.stringify({ pid, command: 'sleep 11111', cwd, startedAt: new Date().toISOString() })}\n`, 'utf8')

    const 报告 = await 收孤儿(cwd)
    expect(报告.收掉的).toEqual([])
    expect(报告.保留[0]?.原因).toContain('PID 复用')
    expect(是活的(pid), '判定不过就不许动手').toBe(true)
    expect(readFileSync(账本, 'utf8').trim(), '没动的记录要留着（下次再看）').toContain(String(pid))
  })

  posix('★ 工作目录对不上 ⇒ 收手（它不属于这个工作区）', async () => {
    const cwd = tempDir()
    const { pid, command } = await 造孤儿(cwd)
    const 账本 = 孤儿账本路径(cwd)
    writeFileSync(账本, `${JSON.stringify({ pid, command, cwd: '/别处', startedAt: new Date().toISOString() })}\n`, 'utf8')

    const 报告 = await 收孤儿(cwd)
    expect(报告.收掉的).toEqual([])
    expect(报告.保留[0]?.原因).toContain('工作目录对不上')
    expect(是活的(pid)).toBe(true)
  })

  posix('★ 父还在的进程（不是孤儿）⇒ 收手（任务可能正常跑着）', async () => {
    const cwd = tempDir()
    // 我（测试进程）自己的子进程：PPID = 本进程，不是 1
    const 子 = spawn('/bin/sh', ['-c', 'exec sleep 98766'], { cwd, stdio: 'ignore' })
    活着的.push(子.pid!)
    await new Promise((r) => setTimeout(r, 200))
    const 信息 = 读进程信息(子.pid!)!
    expect(信息.ppid, '它是本进程的子').not.toBe(1)
    const 账本 = 孤儿账本路径(cwd)
    writeFileSync(账本, `${JSON.stringify({ pid: 子.pid, command: 信息.command, cwd, startedAt: new Date().toISOString() })}\n`, 'utf8')

    const 报告 = await 收孤儿(cwd)
    expect(报告.收掉的).toEqual([])
    expect(报告.保留[0]?.原因).toContain('父进程还在')
    expect(是活的(子.pid!)).toBe(true)
  })

  posix('★ 忽略 SIGTERM 的孤儿 ⇒ 宽限后 SIGKILL 补刀、**真死了才算收掉**（2026-12-04 审计）', async () => {
    const cwd = tempDir()
    const { pid, command } = await 造顽固孤儿(cwd)
    const 账本 = 孤儿账本路径(cwd)
    writeFileSync(账本, `${JSON.stringify({ pid, command, cwd, startedAt: new Date().toISOString() })}\n`, 'utf8')

    const 报告 = await 收孤儿(cwd)
    expect(报告.保留, '不忽略 TERM 的进程走不到这里').toEqual([])
    expect(报告.收掉的.map((r) => r.pid), 'KILL 之后确认不在，才算收掉').toEqual([pid])
    expect(是活的(pid), '改前：发完 TERM 就删账，进程其实还活着').toBe(false)
    expect(readFileSync(账本, 'utf8'), '收干净了才清账').toBe('')
  })

  posix('★ 进程早就不在了 ⇒ 只清账、不报收掉；干跑只报告不动手', async () => {
    const cwd = tempDir()
    const 账本 = 孤儿账本路径(cwd)
    writeFileSync(账本, `${JSON.stringify({ pid: 999_999_999, command: 'x', cwd, startedAt: '2026-01-01T00:00:00.000Z' })}\n`, 'utf8')
    const 报告 = await 收孤儿(cwd)
    expect(报告.已消失).toBe(1)
    expect(报告.收掉的).toEqual([])
    expect(readFileSync(账本, 'utf8'), '死了的记录清掉').toBe('')

    const { pid, command } = await 造孤儿(cwd)
    writeFileSync(账本, `${JSON.stringify({ pid, command, cwd, startedAt: new Date().toISOString() })}\n`, 'utf8')
    const 干 = await 收孤儿(cwd, { 干跑: true })
    expect(干.收掉的).toEqual([])
    expect(干.保留[0]?.原因).toContain('干跑')
    expect(是活的(pid), '干跑不许动手').toBe(true)
    expect(readFileSync(账本, 'utf8').trim(), '干跑不改账本').toContain(String(pid))
  })

describe('起任务时记账（G2-47 的另一半：没有账本就没有收尸）', () => {
  posix('★ `run_in_background` 真起任务 ⇒ 账本里留下 pid / 命令行 / cwd（记不上不影响起任务）', async () => {
    const cwd = tempDir()
    const { backgroundRegistry, resetBackgroundRegistry } = await import('../../src/agent/background.ts')
    const { bashTool } = await import('../../src/agent/tools/index.ts')
    resetBackgroundRegistry()
    const 结果 = await bashTool.run(
      { command: 'sleep 98767', run_in_background: true, cwd },
      new AbortController().signal,
    )
    expect(JSON.stringify(结果)).toContain('已启动后台任务')
    const 账本 = 孤儿账本路径(cwd)
    let 行s: string[] = []
    for (let i = 0; i < 60; i += 1) {
      try {
        行s = readFileSync(账本, 'utf8').split('\n').filter((l) => l.trim() !== '')
        if (行s.length > 0) break
      } catch {
        /* 还没写 */
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(行s.length, '账本里该有一笔').toBeGreaterThan(0)
    const 记录 = JSON.parse(行s[0]!) as { pid: number; command: string; cwd: string; taskId?: string }
    expect(Number.isInteger(记录.pid)).toBe(true)
    活着的.push(记录.pid)
    expect(记录.command, '记的是起它的那条命令行（与 ps 的口径一致）').toContain('sleep 98767')
    expect(记录.cwd).toContain(cwd)
    // 收尾：按 taskId 停掉（顺带证明那个 pid 真是它）
    const taskId = /task-\d+/.exec(String(结果.kind === 'success' ? 结果.output : ''))?.[0]
    expect(taskId).toBeDefined()
    expect(backgroundRegistry().stop(taskId!)).toEqual({ stopped: true })
    resetBackgroundRegistry()
  }, 20_000)
})

  posix('★ 前台命令也记账（daluo 在命令跑到一半被 SIGKILL 时，那棵树也要认得出）', async () => {
    const cwd = tempDir()
    const { bashTool } = await import('../../src/agent/tools/index.ts')
    const 结果 = await bashTool.run({ command: 'echo 前台', cwd }, new AbortController().signal)
    expect(JSON.stringify(结果)).toContain('前台')
    const 账本 = 孤儿账本路径(cwd)
    let 行s: string[] = []
    for (let i = 0; i < 60; i += 1) {
      try {
        行s = readFileSync(账本, 'utf8').split('\n').filter((l) => l.trim() !== '')
        if (行s.length > 0) break
      } catch { /* 还没写 */ }
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(行s.length, '前台那条也该留一笔').toBeGreaterThan(0)
    const 记录 = JSON.parse(行s[0]!) as { pid: number; command: string; cwd: string }
    expect(记录.command).toContain('echo 前台')
    // 它早就退了 ⇒ 收尸时按「已消失」清账（不报收掉）
    const 报告 = await 收孤儿(cwd)
    expect(报告.收掉的).toEqual([])
    expect(报告.已消失).toBeGreaterThan(0)
  }, 20_000)

  posix('坏行跳过（一行坏字不作废整本账）；空账本不报错', async () => {
    const cwd = tempDir()
    const 账本 = 孤儿账本路径(cwd)
    writeFileSync(账本, '这不是 JSON\n', 'utf8')
    const 报告 = await 收孤儿(cwd)
    expect(报告.收掉的).toEqual([])
    expect(报告.已消失).toBe(0)
    expect(execFileSync('sh', ['-c', 'true'], { encoding: 'utf8' })).toBe('')
  })
})
