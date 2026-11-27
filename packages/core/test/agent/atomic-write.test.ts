import { chmodSync, closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有POSIX权限位, 有软链权限 } from '../helpers/posix-shell.ts'

import { editTool } from '../../src/agent/tools/edit.ts'
import { 串行写, 原子写文件, 残留tmp最老毫秒, 规范性路径 } from '../../src/agent/tools/atomic-write.ts'
import { writeFileTool } from '../../src/agent/tools/write-file.ts'

/**
 * 用户文件的原子写 + 同路径串行（`G2-37/38/39`，spec/file-write.md）。
 *
 * 三条判据各自钉一句承诺：**不留半截文件 / 不留垃圾 / 不丢对方的改动**。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-aw-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 目录里的残留 tmp（本模块的命名形状）。 */
function tmp们(dir: string): string[] {
  return readdirSync(dir).filter((f) => /\.[0-9a-f]{8}\.tmp$/.test(f))
}

describe('原子写（G2-38）', () => {
  it('★ 写成功后**不留 tmp**，内容是新的（走 tmp + rename）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.txt')
    writeFileSync(文件, 'v1\n', 'utf8')
    await 原子写文件(文件, 'v2\n')
    expect(readFileSync(文件, 'utf8')).toBe('v2\n')
    expect(tmp们(dir)).toEqual([])
  })

  it.skipIf(!有POSIX权限位) ('★ 目标不存在 ⇒ 建父目录并新建；**权限位沿用目标原有的**（不把用户的位改掉）', async () => {
    const dir = tempDir()
    const 新 = join(dir, 'sub', 'deep', 'b.txt')
    await 原子写文件(新, 'x\n')
    expect(readFileSync(新, 'utf8')).toBe('x\n')
    const 有权限 = join(dir, 'c.sh')
    writeFileSync(有权限, 'old\n', 'utf8')
    chmodSync(有权限, 0o755)
    await 原子写文件(有权限, 'new\n')
    expect(statSync(有权限).mode & 0o777, '原子写不该顺手把可执行位抹掉').toBe(0o755)
    expect(tmp们(dir)).toEqual([])
  })

  it.skipIf(process.platform === 'win32') ('★ 真原子：**已经打开的读句柄**看的是旧内容（rename 换的是 inode，不是就地截断）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.txt')
    writeFileSync(文件, 'v1\n', 'utf8')
    const fd = openSync(文件, 'r')
    try {
      await 原子写文件(文件, 'v2 更长的一份内容\n')
      // 老句柄指向被 rename 掉的那个 inode ⇒ 仍读到完整旧内容。
      // 就地写（writeFile 截断 + 重写）会在同一个 inode 上改内容 ⇒ 这里就会读到新内容（判据因此能分辨）。
      expect(readFileSync(fd, 'utf8')).toBe('v1\n')
      expect(readFileSync(文件, 'utf8'), '路径上看是新内容').toBe('v2 更长的一份内容\n')
    } finally {
      closeSync(fd)
    }
  })

  it('★ 落盘失败（目标是目录 ⇒ rename 失败）⇒ 报错、**原目标未动**、**自己的 tmp 清掉**', async () => {
    const dir = tempDir()
    const 是目录 = join(dir, 'd')
    mkdirSync(是目录)
    await expect(原子写文件(是目录, 'x')).rejects.toThrow()
    expect(statSync(是目录).isDirectory(), '目录不该被 rename 覆盖成文件').toBe(true)
    expect(tmp们(dir), '失败路径必须清掉自己的 tmp（G2-37 第二半）').toEqual([])
  })

  it('★ 上次崩溃留下的老 tmp（同目标、> 1h）会被清掉；新鲜的**绝不碰**（可能别人正在写）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.txt')
    const 老 = `${文件}.deadbeef.tmp`
    const 新 = `${文件}.cafebabe.tmp`
    writeFileSync(老, 'stale', 'utf8')
    writeFileSync(新, 'fresh', 'utf8')
    const 老时间 = (Date.now() - 残留tmp最老毫秒 - 60_000) / 1000
    utimesSync(老, 老时间, 老时间)
    await 原子写文件(文件, 'v1\n')
    expect(readdirSync(dir)).toContain('a.txt.cafebabe.tmp')
    expect(readdirSync(dir)).not.toContain('a.txt.deadbeef.tmp')
  })
})

describe('同路径串行（G2-39）', () => {
  it('★ 两个 edit 并发改同一文件：两处改动**都在**（不丢对方的）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.txt')
    writeFileSync(文件, 'AAA\nBBB\n', 'utf8')
    const [一, 二] = await Promise.all([
      editTool.run({ path: 文件, old_string: 'AAA', new_string: 'AAA-1' }, new AbortController().signal),
      editTool.run({ path: 文件, old_string: 'BBB', new_string: 'BBB-2' }, new AbortController().signal),
    ])
    expect(一.kind).toBe('success')
    expect(二.kind).toBe('success')
    // 不串行的话：两边都读同一份底稿、各自整份写回 ⇒ 后写的把先写的整段丢掉
    expect(readFileSync(文件, 'utf8')).toBe('AAA-1\nBBB-2\n')
  })

  it('★ 并发整份写：终态是**最后提交**的那份（顺序确定，不互相截断）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.txt')
    const 内容s = Array.from({ length: 12 }, (_, i) => `第 ${i} 版\n`)
    await Promise.all(内容s.map((c) => writeFileTool.run({ path: 文件, content: c }, new AbortController().signal)))
    expect(readFileSync(文件, 'utf8')).toBe(内容s[11])
    expect(tmp们(dir)).toEqual([])
  })

  it.skipIf(!有软链权限()) ('★ 软链别名与真身**排同一条队**（规范性键按 realpath 算）', async () => {
    const dir = tempDir()
    const 真身 = join(dir, 'real.txt')
    writeFileSync(真身, 'x\n', 'utf8')
    const 别名 = join(dir, 'link.txt')
    symlinkSync(真身, 别名)
    expect(规范性路径(别名)).toBe(规范性路径(真身))
    expect(规范性路径(join(dir, '还不存在.txt')))
      .toBe(join(规范性路径(dir), '还不存在.txt'))
  })

  it('串行段里抛异常不污染队列（同一个键的下一笔照跑）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.txt')
    await expect(串行写(文件, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await 串行写(文件, async () => { writeFileSync(文件, 'after\n', 'utf8') })
    expect(readFileSync(文件, 'utf8')).toBe('after\n')
      })
})

/**
 * **`write_file` 对抗性测试挖出的 3 条 P1**（`U-13`，2026-11-27）。
 *
 * 它们共同的形态：`kind: 'success'` 而**磁盘上的事实与用户以为的不一样**。
 * 而 `write_file` 是「整份覆盖」的工具 —— 静默写坏一次就是一份文件没了。
 */
describe('[AC-30] 悬空软链 / 只读文件 / umask（U-13）', () => {
  it('★ 写**悬空软链** ⇒ 报错，且链接还在、目标没被凭空创建', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-wf-'))
    const 目标 = join(dir, 'nowhere.txt')
    const 链 = join(dir, 'dangling.txt')
    symlinkSync(目标, 链)
    const r = await writeFileTool.run({ path: 链, content: 'D' })
    expect(r.kind, '★ 第一版返回 success，链接被换成普通文件').toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('悬空')
    expect(lstatSync(链).isSymbolicLink(), '★ 链接不许被换掉').toBe(true)
    expect(() => statSync(目标), '★ 目标仍然不存在').toThrow()
    rmSync(dir, { recursive: true, force: true })
  })

  it('★ 写 444 **只读文件** ⇒ 报错，内容一个字节都不变', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-wf-'))
    const f = join(dir, 'ro.txt')
    writeFileSync(f, 'orig')
    chmodSync(f, 0o444)
    const r = await writeFileTool.run({ path: f, content: 'overwrite' })
    expect(r.kind, '★ rename 只要目录写权限 ⇒ 不判就会静默绕过只读').toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('只读')
    expect(readFileSync(f, 'utf8'), '★ 内容不许变').toBe('orig')
    chmodSync(f, 0o644)
    rmSync(dir, { recursive: true, force: true })
  })

  it('★ 覆盖已有文件时**权限位不受 umask 影响**（`writeFile` 的 mode 会被 umask 再掩一次）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-wf-'))
    const f = join(dir, 'm.sh')
    writeFileSync(f, 'x')
    chmodSync(f, 0o755)
    const 原umask = process.umask()
    try {
      // 三个不同 umask 下都必须是 755：只靠 `writeFile({mode})` 的话 077 会变 700
      for (const um of [0o022, 0o077, 0o002]) {
        process.umask(um)
        const r = await writeFileTool.run({ path: f, content: `y${String(um)}` })
        expect(r.kind).toBe('success')
        expect(statSync(f).mode & 0o777, `★ umask ${um.toString(8)} 下权限被改了`).toBe(0o755)
      }
    } finally {
      process.umask(原umask)
    }
    rmSync(dir, { recursive: true, force: true })
  })
})
