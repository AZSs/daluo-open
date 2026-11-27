import { describe, expect, it } from 'vitest'

import { 在界内, 可揭示, 解析拖入路径 } from '../src/file-ops.ts'

describe('[AC-21] 路径闸：只认工作区之内（D-10）', () => {
  const 根 = '/Users/me/repo'

  it('★ 根自身、子路径、相对子路径都在界内', () => {
    expect(在界内(根, '/Users/me/repo')).toBe(true)
    expect(在界内(根, '/Users/me/repo/src/a.ts')).toBe(true)
    expect(在界内(根, 'src/a.ts')).toBe(true)
  })

  it('★ `..` 逃逸要拒（这是闸存在的理由）', () => {
    expect(在界内(根, '/Users/me/repo/../secret')).toBe(false)
    expect(在界内(根, '../secret')).toBe(false)
  })

  it('★ 前缀相似但不在界内的要拒（`/repo2` 不是 `/repo` 的子目录）', () => {
    expect(在界内(根, '/Users/me/repo2/a.ts')).toBe(false)
  })

  it('★ 可揭示：出界时**说明拒绝的是哪个路径**（不是一句"拒绝"）', () => {
    const r = 可揭示(根, '/etc/passwd')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.原因).toContain('/etc/passwd')
  })

  it('★ 可揭示：界内的相对路径归一成绝对（调用方不用自己拼）', () => {
    const r = 可揭示(根, 'src/a.ts')
    expect(r).toEqual({ ok: true, 路径: '/Users/me/repo/src/a.ts' })
  })
})

describe('[AC-22] 拖入路径解析（D-10 兜底通道）', () => {
  it('★ `file://` 行给绝对路径（含中文/空格要解码）', () => {
    expect(解析拖入路径('file:///Users/me/%E4%B8%AD%E6%96%87/a%20b.txt')).toEqual(['/Users/me/中文/a b.txt'])
  })

  it('★ 非 file scheme 一律丢掉（拖个链接进来不该变成"打开远程资源"）', () => {
    expect(解析拖入路径('https://example.com/x\nfile:///Users/me/a.txt\ndata:text/plain,hi')).toEqual(['/Users/me/a.txt'])
  })

  it('★ 注释行与空行忽略（`#` 开头的行是 uri-list 的注释放法）', () => {
    expect(解析拖入路径('# comment\n\nfile:///a\n')).toEqual(['/a'])
  })

  it('★ 整盘根没有意义 ⇒ 丢掉（拖 "/" 进来不该变成"打开整块盘"）', () => {
    expect(解析拖入路径('file:///')).toEqual([])
  })

  it('★ 坏 URL 不影响其他行', () => {
    expect(解析拖入路径('file://%zz\nfile:///a')).toEqual(['/a'])
  })
})

// **`U-32` 审查 P2**：`file://evil.com/etc/passwd` 的 pathname 是 `/etc/passwd` ——
// 直接取就把「远端主机上的路径」当成本机路径。软链同理：字面在界内、真身在界外。
describe('[AC-29] 路径闸：软链真身与 file:// 主机名（U-32）', () => {
  it('★ 真身在界外 ⇒ 拒（`/repo/link -> /etc` 这种）', () => {
    const 检 = 可揭示('/repo', '/repo/link/passwd', { 根: '/repo', 目标: '/etc/passwd' })
    expect(检.ok, '★ 字面在界内、真身在界外 ⇒ 必须拒').toBe(false)
  })

  it('★ `file://` 带主机名 ⇒ 不当成本地路径', () => {
    expect(解析拖入路径('file://evil.com/etc/passwd')).toEqual([])
    expect(解析拖入路径('file://localhost/etc/passwd'), 'localhost 是明确的本机').toEqual(['/etc/passwd'])
  })
})
