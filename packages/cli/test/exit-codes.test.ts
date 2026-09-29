import { describe, expect, it } from 'vitest'

import { EXIT } from '../src/exit-codes.ts'

/**
 * CLI 退出码**码表**（spec/b1-cli.md §2 的「单一来源」= `packages/cli/src/exit-codes.ts`）。
 *
 * 上游教材 = **gemini-cli headless**（`.scratch/agent-gap-research/C-competitors.md:422`，出处
 * `docs/cli/headless.md`）：`0` 成功 / `1` 一般错误或 API 失败 / **`42` 输入错误** /
 * **`53` 超出轮数限制**。本仓另加三个更细的档（都属「非 0 = 失败」）：`3` 配置 / `4` 日志损坏 /
 * `130` 用户中断。
 *
 * 为什么**逐值写成字面量、不引用被测常量**：这些数字是**对外契约**（脚本/CI 按它分支）。
 * 改错一位没有任何运行期症状，只会让下游的 `if (code === 42) …` **静默失效**——
 * 若判据写成 `expect(EXIT.input).toBe(EXIT.input)` 则改值也跟着走，等于没钉。
 */
describe('EXIT 码表（对外契约，spec/b1-cli.md §2）', () => {
  it('★ 上游四档逐值钉：0 成功 / 1 一般错误 / 42 输入错误 / 53 轮数超限', () => {
    expect(EXIT.ok).toBe(0)
    expect(EXIT.error).toBe(1)
    expect(EXIT.input).toBe(42)
    expect(EXIT.turnLimit).toBe(53)
  })

  it('本仓另加的三档逐值钉：3 配置 / 4 日志损坏 / 130 中断', () => {
    expect(EXIT.config).toBe(3)
    expect(EXIT.corrupt).toBe(4)
    expect(EXIT.interrupted).toBe(130)
  })

  it('★ 除 `ok` 外一律非 0（「非 0 = 失败」这一族不许冒出第二个 0）', () => {
    for (const [名字, 码] of Object.entries(EXIT)) {
      if (名字 === 'ok') continue
      expect(码, `${名字} 不该是 0`).not.toBe(0)
    }
  })

  it('★ 码值互不相同（同一语义两个码会让下游判据打架）', () => {
    const 值 = Object.values(EXIT)
    expect(new Set(值).size).toBe(值.length)
  })
})
