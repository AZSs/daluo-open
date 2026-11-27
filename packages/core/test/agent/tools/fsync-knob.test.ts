import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { setFsync探针, 原子写文件 } from '../../../src/agent/tools/atomic-write.ts'
import { 写后要fsync } from '../../../src/agent/tools/fsync-knob.ts'

const 清: string[] = []
const 目录 = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'daluo-fsync-'))
  清.push(d)
  return d
}
afterEach(() => {
  setFsync探针(undefined)
  delete process.env.DALUO_FSYNC
  for (const d of 清.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('[AC-52] DALUO_FSYNC 开关（U-31）', () => {
  it('★ 只有 1/true/on 算开；其余（含拼错的值）一律关 —— 拼错不该静默改变行为', () => {
    for (const v of ['1', 'true', 'on', ' ON ', 'True']) expect(写后要fsync({ DALUO_FSYNC: v }), v).toBe(true)
    for (const v of ['0', 'false', 'off', '', 'abc', undefined]) expect(写后要fsync({ DALUO_FSYNC: v }), String(v)).toBe(false)
  })

  it('★ 这个决定**真的传到了写路径**（关掉 fsync 内容照样对 —— 只验内容钉不住它）', async () => {
    const d = 目录()
    const 见过: boolean[] = []
    setFsync探针((要) => 见过.push(要))
    await 原子写文件(join(d, 'off.txt'), 'x\n')
    process.env.DALUO_FSYNC = '1'
    await 原子写文件(join(d, 'on.txt'), 'y\n')
    expect(见过, '★ 一次都没调到钩子 ⇒ 开关没接到写路径').toEqual([false, true])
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
