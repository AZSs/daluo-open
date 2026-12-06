import { describe, expect, it } from 'vitest'

import { 像跑偏的绝对路径 } from '../../src/workspace/runaway-path.ts'

/**
 * 决策 104：**跑偏的绝对路径**判定（`spec/web-turn-changes.md`）。形状判据只有两条：单段 + 盘符冒号开头，
 * 半角全角都算（Windows 上能真落地的一定是全角 —— 半角冒号进不了文件名）。
 */
describe('像跑偏的绝对路径（决策 104）', () => {
  it('★ 真实事故名认得出（MSYS 换字形的全角冒号 + 反斜杠被吃光）', () => {
    expect(像跑偏的绝对路径('C：UsersadminAppDataLocalTempdaluo-bg-gc-NMLgvVdone')).toBe(true)
    expect(像跑偏的绝对路径('c：UsersadminAppDataLocalTempdaluodone')).toBe(true) // 盘符小写一样
    expect(像跑偏的绝对路径('D:UsersadminAppDataLocalTempdone')).toBe(true) // 半角冒号也认（POSIX 上真能造出来）
  })

  it('有分隔符的不算：没被压成一段，就还在工作区里（`C:/Users…` 与 `C:\\Users…` 都不算跑偏）', () => {
    expect(像跑偏的绝对路径('C:/Users/admin/AppData/done')).toBe(false)
    expect(像跑偏的绝对路径('C:\\Users\\admin\\done')).toBe(false)
    expect(像跑偏的绝对路径('src/App.tsx')).toBe(false)
  })

  it('正常文件名不算（含中文全角冒号但不在盘符位置的，一律放行）', () => {
    for (const p of ['App.tsx', 'README.md', '笔记：今天.md', 'a: b', '']) {
      expect(像跑偏的绝对路径(p), p).toBe(false)
    }
  })

  it('短名字不判（形状在短名字上分不清 —— 宁可漏报也不误伤真实文件）', () => {
    for (const p of ['a：b', 'C：ab', 'c:d']) {
      expect(像跑偏的绝对路径(p), p).toBe(false)
    }
    // 只差在长度：同样的形状，够长才判（19 放过、20 判）
    expect(像跑偏的绝对路径('C：' + 'a'.repeat(17))).toBe(false)
    expect(像跑偏的绝对路径('C：' + 'a'.repeat(18))).toBe(true)
  })

  it('形状判据不许放宽成「像不像路径」：单字母文件名照放行（`c` 不是盘符）', () => {
    expect(像跑偏的绝对路径('c')).toBe(false)
    expect(像跑偏的绝对路径('cd')).toBe(false)
    expect(像跑偏的绝对路径('cd：x')).toBe(false) // 冒号不在第二位
  })
})
