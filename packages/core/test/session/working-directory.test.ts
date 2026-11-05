import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有软链权限 } from '../helpers/posix-shell.ts'

import { foldSession } from '../../src/session/fold.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'
import { 在界内, 真身在界内, 当前工作目录, 执行基点, 校验待切目录 } from '../../src/session/working-directory.ts'

/**
 * 会话工作目录（`G3-43`，spec/session-working-directory.md）。
 *
 * 钉两条不变量：①**切目录不扩权限面**（越界候选 fail-closed 落回边界根，越界 set 拒）；
 * ②**当前目录的唯一来源是日志**（fold 投影，不进 messages）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-cwd-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

const ev = (over: Record<string, unknown>): SessionEvent =>
  ({ sessionId: 's', seq: 1, ts: '2026-10-14T00:00:00.000Z', ...over }) as unknown as SessionEvent

describe('在界内 / 执行基点（纯函数）', () => {
  it('包含判定：根本身、子目录算在内；父目录、前缀相似的兄弟目录不算', () => {
    expect(在界内('/a/b', '/a/b')).toBe(true)
    expect(在界内('/a/b', '/a/b/c/d')).toBe(true)
    expect(在界内('/a/b', '/a')).toBe(false)
    expect(在界内('/a/b', '/a/bc')).toBe(false)
  })

  it('★ 执行基点：缺省 / 空串 / 越界 一律 fail-closed 落回边界根', () => {
    const 根 = resolve('/a/b')
    expect(执行基点(undefined, 根)).toBe(根)
    expect(执行基点('', 根)).toBe(根)
    expect(执行基点(resolve('/etc'), 根), '越界候选不能当基点').toBe(根)
    expect(执行基点(resolve('/a/bc'), 根), '前缀相似的兄弟目录也不行').toBe(根)
  })

  it('执行基点：界内相对/绝对都归一成绝对；相对按**边界根**解析（不是进程 cwd）', () => {
    const 根 = resolve('/a/b')
    expect(执行基点(resolve('/a/b/c'), 根)).toBe(resolve('/a/b/c'))
    expect(执行基点('c', 根)).toBe(resolve('/a/b/c'))
  })

  it('当前工作目录：日志有值用日志，没有则落回起点根；都没有 = undefined', () => {
    expect(当前工作目录({ workingDirectory: '/x/y' }, '/start')).toBe('/x/y')
    expect(当前工作目录({}, '/start')).toBe('/start')
    expect(当前工作目录({}, undefined)).toBeUndefined()
  })
})

describe('校验待切目录（真文件系统）', () => {
  it('★ 真身在界内：字符串判定失败但真身在界内 ⇒ 仍算界内（`/var` vs `/private/var`）', () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'sub'))
    const 真根 = realpathSync(根)
    if (真根 === 根) {
      // 该平台没有这层系统软链接（Linux 的 /tmp 就是真身）⇒ 这条退化，只验恒等分支
      expect(真身在界内(根, 根)).toBe(true)
      return
    }
    expect(在界内(根, join(真根, 'sub')), '字符串判定本来就该不过（另一套写法）').toBe(false)
    expect(真身在界内(根, join(真根, 'sub'))).toBe(true)
    expect(执行基点(join(真根, 'sub'), 根), '合法目录不能被 fail-closed 误伤').toBe(join(真根, 'sub'))
  })

  it('★ 正常子目录：切得动，且回的是**归一后的输入路径**（与根的命名空间一致）', async () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'sub'))
    const 裁定 = await 校验待切目录('sub', 根, 根)
    expect(裁定.kind).toBe('ok')
    // 回的是输入那份写法（不是真身）：否则边界比对（按调用方给的根做字符串判定）会把它判成界外
    expect(裁定.kind === 'ok' && 裁定.cwd).toBe(join(根, 'sub'))
  })

  it('相对目标按**当前基点**解析（不是边界根）', async () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'a', 'b'), { recursive: true })
    const 裁定 = await 校验待切目录('.', 根, join(根, 'a'))
    expect(裁定.kind === 'ok' && 裁定.cwd).toBe(join(根, 'a'))
  })

  it('★ 越界目标拒（不静默夹回界内）', async () => {
    const 根 = tempDir()
    const 外 = tempDir()
    const 裁定 = await 校验待切目录(外, 根, 根)
    expect(裁定.kind).toBe('error')
    expect(裁定.kind === 'error' && 裁定.message).toContain('边界根之外')
    const 上跳 = await 校验待切目录('..', 根, 根)
    expect(上跳.kind).toBe('error')
  })

  it.skipIf(!有软链权限()) ('★ 软链接指向界外时拒（字符串包含判定拦不住它，真身判定才拦得住）', async () => {
    const 根 = tempDir()
    const 外 = tempDir()
    symlinkSync(外, join(根, 'link'))
    const 裁定 = await 校验待切目录('link', 根, 根)
    expect(裁定.kind).toBe('error')
    expect(裁定.kind === 'error' && 裁定.message).toContain('软链接')
  })

  it('不存在 / 不是目录 / 空目标：各自给得出理由', async () => {
    const 根 = tempDir()
    writeFileSync(join(根, 'f.txt'), 'x', 'utf8')
    const 没 = await 校验待切目录('nope', 根, 根)
    expect(没.kind === 'error' && 没.message).toContain('目录不可用')
    const 文件 = await 校验待切目录('f.txt', 根, 根)
    expect(文件.kind === 'error' && 文件.message).toContain('不是目录')
    const 空 = await 校验待切目录('  ', 根, 根)
    expect(空.kind === 'error' && 空.message).toContain('需要 path')
  })
})

describe('fold：切目录是会话状态，不是对话内容', () => {
  it('★ 最新值覆盖 + 不进 messages + 元数据事件（compaction 那份窗口动不到它）', () => {
    const state = foldSession([
      ev({ type: 'session/created', seq: 1 }),
      ev({ type: 'working-directory/change', seq: 2, cwd: '/a/b' }),
      ev({ type: 'message/user', seq: 3, content: '在子目录里干活' }),
      ev({ type: 'working-directory/change', seq: 4, cwd: '/a/b/c' }),
    ] as SessionEvent[])
    expect(state.workingDirectory).toBe('/a/b/c')
    expect(state.workingDirectorySeq, '带上那条的 seq（模型可见块的新旧标记）').toBe(4)
    expect(state.messages).toHaveLength(1)
    expect(JSON.stringify(state.messages)).not.toContain('working-directory')
  })

  it('没有切过就是 undefined（= 起点根），不是空串', () => {
    const state = foldSession([ev({ type: 'session/created', seq: 1 })] as SessionEvent[])
    expect(state.workingDirectory).toBeUndefined()
    expect(state.workingDirectorySeq).toBeUndefined()
  })
})
