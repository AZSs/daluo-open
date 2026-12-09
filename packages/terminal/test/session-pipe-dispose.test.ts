import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/**
 * 管道档（没有 node-pty）的 dispose 必须真的收掉进程。
 * 单独一个文件把 `loadPty` 钉成 null：装没装 node-pty 的机器都走同一条被测路径，
 * 不然 PTY 档会把管道档的早退回归完全掩盖（GitHub #139 复审抓到过）。
 */
vi.mock('../src/pty.ts', () => ({
  PTY_TERM_NAME: 'xterm-256color',
  loadPty: () => null,
  ptyShellArgs: () => [],
}))

const { TerminalSession } = await import('../src/session.ts')

describe('终端管道档 dispose（强制 loadPty=null）', () => {
  it('★ #139 宽限内真的杀掉子进程，不留孤儿', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-pipe-dispose-'))
    const childFile = join(dir, 'child.pid')
    // 后台子进程忽略 TERM：只杀 shell/只靠 EOF 都会留下它；dispose 必须快照后代并补 SIGKILL。
    const t = await TerminalSession.create({
      id: 'pipe-dispose',
      shell: '/bin/bash',
      shellArgs: ['-c', `(trap '' TERM; exec sleep 60) & echo $! > ${JSON.stringify(childFile)}; wait`],
      idleSilenceMs: 200,
      timeoutMs: 300,
      disposeGraceMs: 500,
    })
    const pid = t.pid()
    expect(pid, '真子进程要有 pid').toBeTypeOf('number')
    let childPid: number | undefined
    try {
      childPid = Number(readFileSync(childFile, 'utf8'))
      expect(childPid, '后台子进程要有 pid').toBeTypeOf('number')
      await t.dispose()
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(() => process.kill(pid!, 0), 'dispose 之后 shell 必须已经不在了').toThrow()
      expect(() => process.kill(childPid!, 0), 'dispose 之后后台子进程也必须不在了').toThrow()
      expect(t.status().kind, 'close 事件应把状态转成 exited').toBe('exited')
    } finally {
      for (const p of [pid, childPid]) {
        if (typeof p === 'number') {
          try { process.kill(p, 'SIGKILL') } catch { /* 已死 */ }
        }
      }
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  }, 20_000)
})
