/**
 * **素材装配的透传**（`status-facts.ts` 的 `状态素材`）。
 *
 * 为什么单独一个文件：这个函数的返回是**逐个挑出来的对象**，装配方多传的键会被静默丢掉，而
 * `状态素材({ ..., ...(cond ? { xxx } : {}) })` 这种 spread 写法还绕过 TypeScript 的多余属性检查
 * ⇒ `typecheck` 绿、单测绿、屏上什么都没有。
 *
 * 这个坑本仓已经踩过两次：刀73b 的 `background`（判据写在 `tui-background-agents.test.ts` 里），
 * 刀85 的 `running`（真 pty e2e 才发现「等不到 `⏱ bash`」）。这里的判据直接盯**赋值链路**
 * 那一段，凡是从壳侧临时读数透传下去的东西都在这里钉一下。
 */
import { describe, expect, it } from 'vitest'

import { 状态素材 } from '../src/tui/status-facts.ts'

const 事实 = (o: {
  running?: { name: string; ms: number; count: number }
  scroll?: { top: number; height: number; total: number; 新?: number }
  elapsed?: number
} = {}) =>
  状态素材({
    model: 'm', danger: false, plan: 'off', busy: true, interrupted: false,
    window: 128_000, tokens: { prompt: 0, completion: 0 }, git: null, ...o,
  })

describe('状态素材的透传（装配那一段不许静默丢字段）', () => {
  it('★ running 原样透传；没给 ⇒ 键不出现（不是 `{}`、不是 `undefined` 字段）', () => {
    expect(事实({ running: { name: 'bash', ms: 3400, count: 2 } }).running, '刀89：count 也一并透传')
      .toEqual({ name: 'bash', ms: 3400, count: 2 })
    expect(事实().running).toBeUndefined()
    expect('running' in 事实(), '没给就是**没有这个键**').toBe(false)
  })

  it('★ elapsed（刀86 的「运行中 12.0s」）原样透传；没给 ⇒ 键不出现', () => {
    expect(事实({ elapsed: 12_000 }).elapsed).toBe(12_000)
    expect('elapsed' in 事实(), '没给就是没有这个键').toBe(false)
  })

  it('★ scroll 的那些数原样透传（含刀84 的 `新`；类型是窄视图，运行时不能被剥掉）', () => {
    expect(事实({ scroll: { top: 11, height: 22, total: 128 } }).scroll).toEqual({ top: 11, height: 22, total: 128 })
    expect(事实({ scroll: { top: 11, height: 22, total: 128, 新: 9 } }).scroll?.新, '刀84 那一格').toBe(9)
  })
})
