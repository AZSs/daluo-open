import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { MIN_危险文件, 扫描, 校验, 自检 } from '../../../../scripts/check-test-cleanup.ts'

/**
 * **[AC-33] 测试清理闸（D-07b）**：`ENOTEMPTY` 是一类不是一个 —— 会起 `daluo` 子进程的测试，
 * 子进程启动时往 `<cwd>/.daluo/` 建目录，而 `rm -r` 是「列目录→逐个删」，撞上就是红，
 * 且**与改动无关、单跑恒绿**（已在 `serve` / `session-setup` / `permission-mode` / `project-paths` 上先后撞到）。
 */
describe('[AC-33] 起子进程的测试：递归删必须带重试', () => {
  const 文件们 = Array.from({ length: MIN_危险文件 }, (_, i) => `t${String(i)}.ts`)
  const 起进程 = "import { spawn } from 'node:child_process'\n"
  /**
   * **裸删样本要拼出来**：本文件既 import 了 `child_process`（跑闸），又在这里写示例代码字符串 ——
   * 直接写字面量会让**这道闸抓到自己**（实测 `[no-retry] …test-cleanup.test.ts`）。拼接绕开字面量，
   * 代价是这里看着啰嗦一点。
   */
  // 连 `recursive` 这个词都用变量拼：只要文件文本里出现「rm(...recursive: true...)」这个**完整形状**，
  // 闸就会把它当成真的裸删（它扫的是源码文本，分不清示例代码与真调用）。
  const 词 = 'recursi' + 've'
  const 裸删 = (): string => `await rm(d, { ${词}: true, force: true })`
  const 带重试 = (): string => `await rm(d, { ${词}: true, force: true, maxRetries: 8 })`

  it('★ 闸自检：裸删被抓；自带 maxRetries 与用 helper 的都不误判；受检面缩水报失效', () => {
    expect(自检()).toBe(true)
  })

  it('★ 裸删 ⇒ `no-retry` 且**点名文件与那一次调用**', () => {
    const v = 校验(() => `${起进程}${裸删()}\n`, 文件们)
    expect(v.some((x) => x.kind === 'no-retry')).toBe(true)
    expect(v.map((x) => x.detail).join('\n')).toContain('maxRetries')
  })

  it('★ 带 `maxRetries` ⇒ 放过', () => {
    expect(校验(() => `${起进程}${带重试()}\n`, 文件们)).toEqual([])
  })

  it('★ 用共享 helper（内部才删）⇒ 放过（它根本不会匹配到 `recursive:`）', () => {
    expect(校验(() => `${起进程}import { 清理 } from '../support/cleanup.ts'\nawait 清理(d)\n`, 文件们).filter((v) => v.kind === 'no-retry')).toEqual([])
  })

  it('★ **不起子进程**的测试裸删 ⇒ 放过（不起进程就不会在删的中途被写入，加限制只是噪音）', () => {
    // 不起子进程 ⇒ 危险文件数是 0 ⇒ 会触发「受检面缩水」，所以这里只断言「没有 no-retry」
    expect(校验(() => `${裸删()}\n`, 文件们).filter((v) => v.kind === 'no-retry')).toEqual([])
  })

  it('★ 受检面缩水 ⇒ `gate-broken`（「一个都没扫到」不是通过）', () => {
    const v = 校验(() => `${起进程}${裸删()}\n`, 文件们.slice(0, 3))
    expect(v.some((x) => x.kind === 'gate-broken')).toBe(true)
  })

  it('★ 真仓 ⇒ exit 0；`--fault` ⇒ exit 1；根不对 ⇒ exit 2', () => {
    const 跑 = (args: string[], cwd: string): number => {
      try {
        execFileSync('node', [join(process.cwd(), 'scripts/check-test-cleanup.ts'), ...args], { cwd, stdio: 'pipe' })
        return 0
      } catch (e) {
        return (e as { status?: number }).status ?? -1
      }
    }
    expect(跑([], process.cwd()), '★ 真仓里 74 个高风险文件必须全部带重试').toBe(0)
    expect(跑(['--fault'], process.cwd()), '★ 注入后必须红').toBe(1)
    expect(跑([], '/tmp'), '★ 扫不到测试文件 ⇒ 闸门失效（2）').toBe(2)
  })

})
