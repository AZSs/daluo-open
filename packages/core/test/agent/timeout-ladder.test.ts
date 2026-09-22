import { describe, expect, it } from 'vitest'

import {
  assertTimeoutLadder,
  checkTimeoutLadder,
  outerFloorMs,
  DEFAULT_GRACE_MS,
  type TimeoutLayer,
} from '../../src/agent/timeout-ladder.ts'
import { LLM_FIRST_BYTE_TIMEOUT_MS, LLM_STREAM_IDLE_MS } from '../../src/llm/client.ts'
import { BASH_DEFAULT_TIMEOUT_MS } from '../../src/agent/tools/bash.ts'

/**
 * 超时开枪次序（`spec/timeout-ladder.md`；`P0-03` 第四件，对齐 tianshu `timeout-ladder.ts:25`）。
 *
 * 两种真实形态都进判据：①外层**早于**内层 ⇒ 内层的可诊断错误与部分产出被吃掉；
 * ②内外层**等值** ⇒ 谁先开枪是竞态（本仓实测过：看门狗 120s 与 LLM 首字节 120s 完全相等）。
 */
describe('★ 超时开枪次序（P0-03 第四件）', () => {
  it('★ 等值也算违规（严格晚于）：正是本仓实测到的那一例（120s vs 120s）', () => {
    const v = checkTimeoutLadder([{
      name: '子代理 run',
      layers: [
        { name: 'LLM 首字节', ms: 120_000 },
        { name: '停顿看门狗', ms: 120_000 },
      ],
    }])
    expect(v.length).toBe(1)
    expect(v[0]!.detail).toContain('竞态')
    expect(v[0]!.needMs).toBe(120_000 + DEFAULT_GRACE_MS)
  })

  it('★ 外层早于内层 ⇒ 违规（并说清谁抢先、差多少）', () => {
    const v = checkTimeoutLadder([{
      name: 'worker',
      layers: [
        { name: '内层预算', ms: 120_000 },
        { name: '外层 30s', ms: 30_000 },
      ],
    }])
    expect(v.length).toBe(1)
    expect(v[0]!.outer).toBe('外层 30s')
    expect(v[0]!.inner).toBe('内层预算')
    expect(v[0]!.detail).toContain('抢先')
  })

  it('★ **grace 带**：外层虽然更大、但不足 grace 也算违规（只多 20s < 30s）', () => {
    const v = checkTimeoutLadder([{
      name: 'worker',
      layers: [
        { name: '内层预算', ms: 120_000 },
        { name: '外层（只多 20s）', ms: 140_000 },
      ],
    }])
    expect(v.length, '外层更大≠合规：必须留足 grace').toBe(1)
    expect(v[0]!.needMs).toBe(150_000)
    expect(v[0]!.detail).toContain('不足 grace')
  })

  it('★ 合规的阶梯不报（外层 ≥ 内层 + grace 即可，边界取等号也算合规）', () => {
    expect(checkTimeoutLadder([{
      name: '子代理 run',
      layers: [
        { name: '首字节', ms: 120_000 },
        { name: '看门狗', ms: 150_000 },
      ],
    }])).toEqual([])
    expect(checkTimeoutLadder([{
      name: '边界取等号',
      layers: [
        { name: 'a', ms: 100_000 },
        { name: 'b', ms: 130_000 },
      ],
    }])).toEqual([])
  })

  it('★ **本仓真实的那三层**是合规阶梯（常量改坏会被这条当场抓住）', () => {
    // 同一份常量（不是抄一遍数字）：LLM 流式 idle / LLM 首字节 / 命令超时
    const v = checkTimeoutLadder([{
      name: '子代理 run（看门狗 = 外层）',
      layers: [
        { name: 'LLM 首字节', ms: LLM_FIRST_BYTE_TIMEOUT_MS },
        { name: '看门狗（推导值，见 stall-watchdog）', ms: 630_000 },
      ],
    }])
    expect(v, JSON.stringify(v)).toEqual([])
    // 兄弟层**互不比较**：bash 命令超时与 LLM 首字节都是 120s，但它们从不相嵌套
    // （一个是命令、一个是模型请求）——扁平数组会把它误报成违规（本笔踩过）。
    expect(checkTimeoutLadder([
      { name: '命令链', layers: [{ name: 'bash 命令超时', ms: BASH_DEFAULT_TIMEOUT_MS }] },
      { name: '模型链', layers: [{ name: 'LLM 首字节', ms: LLM_FIRST_BYTE_TIMEOUT_MS }] },
    ])).toEqual([])
    expect(LLM_STREAM_IDLE_MS).toBeLessThan(LLM_FIRST_BYTE_TIMEOUT_MS)
  })

  it('★ assertTimeoutLadder 装配期 fail loud（把违规一次全列出来）', () => {
    expect(() => assertTimeoutLadder([{
      name: 'worker',
      layers: [
        { name: '内层', ms: 120_000 },
        { name: '中层', ms: 30_000 },
      ],
    }])).toThrow(/超时开枪次序违规/)
    expect(() => assertTimeoutLadder([{ name: '单层链', layers: [{ name: '唯一的层', ms: 1000 }] }])).not.toThrow()
  })

  it('非法输入 fail loud：层毫秒数非正 / grace 非有限值', () => {
    for (const bad of [0, -1, Number.NaN]) {
      expect(() => checkTimeoutLadder([{ name: 'c', layers: [{ name: 'x', ms: bad }] }]), String(bad)).toThrow()
    }
    expect(() => checkTimeoutLadder([{ name: 'c', layers: [{ name: 'x', ms: 1000 }] }], Number.NaN)).toThrow()
  })

  it('★ outerFloorMs = max(内层) + grace（把外层**抬**到合规位置，而不是靠人记得加）', () => {
    const 内层: TimeoutLayer[] = [
      { name: '流式 idle', ms: 90_000 },
      { name: '首字节（LLM）', ms: 120_000 },
      { name: '命令超时（bash）', ms: 600_000 },
    ]
    expect(outerFloorMs(内层)).toBe(600_000 + DEFAULT_GRACE_MS)
    expect(outerFloorMs([])).toBe(0)
    // 内层给个非法值 ⇒ 当场拒（下限不该由一份坏配置算出来）
    expect(() => outerFloorMs([{ name: '坏的', ms: 0 }])).toThrow()
  })
})
