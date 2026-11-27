import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { set写盘探针, 原子写文件, type 写阶段 } from '../../../src/agent/tools/atomic-write.ts'
import { 写后要fsync } from '../../../src/agent/tools/fsync-knob.ts'

const 清: string[] = []
const 目录 = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'daluo-fsync-'))
  清.push(d)
  return d
}
afterEach(() => {
  set写盘探针(undefined)
  delete process.env.DALUO_FSYNC
  for (const d of 清.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('[AC-52] DALUO_FSYNC 开关（U-31）', () => {
  it('★ 只有 1/true/on 算开；其余（含拼错的值）一律关 —— 拼错不该静默改变行为', () => {
    for (const v of ['1', 'true', 'on', ' ON ', 'True']) expect(写后要fsync({ DALUO_FSYNC: v }), v).toBe(true)
    for (const v of ['0', 'false', 'off', '', 'abc', undefined]) expect(写后要fsync({ DALUO_FSYNC: v }), String(v)).toBe(false)
  })

  it('★ 关着时**不许**出现 sync 阶段（探针只该看到「决定/rename」）', async () => {
    const d = 目录()
    const 阶段们: 写阶段[] = []
    set写盘探针((阶段) => 阶段们.push(阶段))
    await 原子写文件(join(d, 'off.txt'), 'x\n')
    expect(阶段们).toEqual(['决定', 'rename-前', 'rename-后'])
    expect(阶段们.some((s) => s.startsWith('sync')), '关着还 sync 了').toBe(false)
  })

  it('★ 开着时：**sync 真的发生，且在 rename 之前**（只记「决定了要」钉不住它）', async () => {
    const d = 目录()
    const 阶段们: 写阶段[] = []
    set写盘探针((阶段) => 阶段们.push(阶段))
    process.env.DALUO_FSYNC = '1'
    await 原子写文件(join(d, 'on.txt'), 'y\n')
    /**
     * **这条判据的来历**（`U-31` 第二轮对抗审查实测）：把 `fh.sync()` 整段删掉、或把它挪到
     * `rename` 之后，上一版判据（只看「决定传没传到」）**都是绿的**。
     * 现在断言**完整顺序**，删掉/挪序都会红。
     */
    expect(阶段们, '★ 顺序必须是 决定 → sync 前后 → rename 前后').toEqual([
      '决定', 'sync-前', 'sync-后', 'rename-前', 'rename-后',
    ])
  })

  it('★ 开着时权限位仍被保住（`chmod` 在 `sync` 之前，两条路径都对）', async () => {
    const d = 目录()
    const f = join(d, 'm.sh')
    writeFileSync(f, 'x')
    chmodSync(f, 0o755)
    process.env.DALUO_FSYNC = '1'
    await 原子写文件(f, 'y')
    expect(statSync(f).mode & 0o777, '★ fsync 分支把 chmod 漏了').toBe(0o755)
  })

  it('★ 开着也能正常落盘（fsync 那条路径不是死路），且内容逐字节正确', async () => {
    const d = 目录()
    const f = join(d, 'a.txt')
    process.env.DALUO_FSYNC = '1'
    try {
      await 原子写文件(f, 'hello\n')
    } finally {
      delete process.env.DALUO_FSYNC
    }
    expect(readFileSync(f, 'utf8')).toBe('hello\n')
  })

  it('★ 关着时同样逐字节正确（默认路径不受影响）', async () => {
    const d = 目录()
    const f = join(d, 'b.txt')
    await 原子写文件(f, 'plain\n')
    expect(readFileSync(f, 'utf8')).toBe('plain\n')
  })
})
