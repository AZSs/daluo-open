import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 删目录并核实 } from '../../src/workspace/delete.ts'
import { cleanupShellLaunch } from '../../src/terminal/rc.ts'

/**
 * 删完要核实（`G2-43`，spec/project-paths.md 演进节）。
 *
 * 判据钉的是**「静默」不可能发生**：删成功 ⇒ true；删了还在（上游那类「rmSync 返回了、目录还在」）⇒ false，
 * 调用方据此出声/记 failed，而不是把「还在」说成「已删」。平台根因（Node 在 Windows/中文路径上的行为）不在
 * 本模块射程 —— 所以判据用**注入的删除器**模拟那种形状，而不是假装能在这台机器上重现它。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-del-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

describe('递归删除的核实（G2-43）', () => {
  it('★ 真删掉 ⇒ true；连带子目录一起没了', async () => {
    const 根 = tempDir()
    const 目标 = join(根, '要删的目录')
    mkdirSync(join(目标, '子'), { recursive: true })
    writeFileSync(join(目标, '子', 'a.txt'), 'x', 'utf8')
    expect(await 删目录并核实(目标)).toBe(true)
    expect(rmSync, '（用 rmSync 只是为了让本文件也走一次真删除路径）').toBeTypeOf('function')
  })

  it('★ **删了还在**（模拟上游那类静默失败）⇒ false（不许当成功）', async () => {
    const 根 = tempDir()
    const 目标 = join(根, '中文路径的目录')
    mkdirSync(目标, { recursive: true })
    const 假删除 = async (): Promise<void> => {
      /* 什么都不做：正是「返回了、目录还在」那个形状 */
    }
    expect(await 删目录并核实(目标, { 删除: 假删除 })).toBe(false)
  })

  it('★ 删除器抛错 ⇒ 也算「没删掉」（false），不吞不抛', async () => {
    const 根 = tempDir()
    const 目标 = join(根, 'x')
    mkdirSync(目标, { recursive: true })
    const 抛错 = async (): Promise<void> => {
      throw new Error('EACCES')
    }
    expect(await 删目录并核实(目标, { 删除: 抛错 })).toBe(false)
  })
})

describe('接线的两处（G2-43）：删不掉要**说出来**，不许静默', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    '★ 终端 rc 目录删不掉（父目录只读）⇒ stderr 出声（临时目录可忽略，但「以为删了其实还在」不行）',
    async () => {
      const 根 = tempDir()
      const 父 = join(根, '锁住的父目录')
      const rcDir = join(父, 'shell-rc')
      mkdirSync(rcDir, { recursive: true })
      writeFileSync(join(rcDir, 'rc'), 'x', 'utf8')
      chmodSync(父, 0o500) // 只读父目录 ⇒ 删不掉里面的东西
      const 原写 = process.stderr.write.bind(process.stderr)
      const 行s: string[] = []
      process.stderr.write = ((chunk: string) => {
        行s.push(String(chunk))
        return true
      }) as typeof process.stderr.write
      try {
        await cleanupShellLaunch({ rcDir })
      } finally {
        process.stderr.write = 原写
        chmodSync(父, 0o700)
      }
      expect(行s.join('')).toContain('临时 shell rc 目录没删掉')
    },
  )
})
