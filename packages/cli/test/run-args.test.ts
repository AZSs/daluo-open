import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * run 的参数面（spec/b1-cli.md flag 语义）：`--resume` 缺值必须 fail loud exit 42。
 * 此前降级成 flag 后无人校验（args.ts 注释说「调用方校验」但 run.ts 没做）——
 * `daluo run "问" --resume` 会静默开新会话，丢了 resume 意图。
 *
 * run.ts 顶层即 `main()`（import 即执行副作用），无法直接单测——
 * 沿用 entry-wiring.test.ts 的源码接线断言：行为本体（missingValues/missingValueError）在 args.test.ts。
 */

const cliSrc = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')

describe('run：--resume 缺值 fail loud（接线）', () => {
  const src = readFileSync(join(cliSrc, 'run.ts'), 'utf8')

  it('★ --resume 缺值 → 报错 + exit 42，且在装配会话之前（不静默开新会话）', () => {
    expect(src).toContain("missingValueError(parsed, 'resume')")
    // 报错文案本体在 missingValueError（args.test.ts 钉住），这里钉「它真的会被报到用户面前 + 退出码 42」。
    // 2026-10-22 改口径：usage 错不再各自 `console.error` + `process.exit(42)`（那样会绕开分类器，
    // 结构化档下 stdout 一个字节都没有），改为抛 `CliUsageError` 由顶层 catch 统一出
    // `{"type":"error","code":"usage"}`。所以这里钉的是**抛错**，而「真的打印」由 exit-code-e2e 的真子进程判据看管。
    expect(src).toMatch(/if \(resumeMissing !== undefined\) throw new CliUsageError\(resumeMissing\)/)
    // 校验必须发生在 setupSession 之前——否则会话已装配，「静默开新会话」事实上已发生
    expect(src.indexOf("missingValueError(parsed, 'resume')")).toBeLessThan(src.indexOf('setupSession('))
    // 分支里**不许**再有自行的退出（那会重新绕开分类器）
    expect(src).not.toMatch(/console\.error\(`daluo run: \$\{resumeMissing\}`\)/)
  })
})

describe('run：全部 usage 出口都走 CliUsageError（不留绕开分类器的缝）', () => {
  const src = readFileSync(join(cliSrc, 'run.ts'), 'utf8')

  it('★ 九处用法错逐一对上「抛 CliUsageError」（少一处就退回 stderr-only）', () => {
    // 出口清单（2026-10-22 取证：grep -n 'CliUsageError(' src/run.ts）——
    // 新增用法错请同步这张表，并让源码形态保持「直接 throw」。
    const 出口: readonly [string, string][] = [
      ['未知命令 / 缺 prompt', "'缺少 prompt（或用 --workflow <流程名> 直跑注册流程；用法见上方）'"],
      ['--output-format 缺值', 'if (formatMissing !== undefined) throw new CliUsageError(formatMissing)'],
      ['--output-format 非法值', 'throw new CliUsageError(error instanceof Error ? error.message : String(error))'],
      ['--resume 缺值', 'if (resumeMissing !== undefined) throw new CliUsageError(resumeMissing)'],
      ['--persona 缺值', 'if (personaMissing !== undefined) throw new CliUsageError(personaMissing)'],
      ['serve --cwd 缺值', "throw new CliUsageError('`daluo serve --cwd` 后面要给一个目录')"],
      // 2026-11-09（spec/b1-cli.md「`daluo run --workflow`」）：直跑入口的三处输入错误
      ['--workflow 与 prompt 互斥', 'throw new CliUsageError(\'--workflow 与 prompt 互斥'],
      ['--workflow 缺值', 'if (workflowMissing !== undefined) throw new CliUsageError(workflowMissing)'],
      ['--workflow 名字未注册', "`流程 '${workflowName}' 未注册"],
    ]
    // 计数先钉住：新增出口而不进表时这条会红（防止「表追不上代码」）
    expect(src.match(/throw new CliUsageError\(/g)?.length, '出口数与清单一致').toBe(出口.length)
    for (const [名字, 形态] of 出口) {
      expect(src.includes(形态), `${名字}：${形态}`).toBe(true)
      // 该出口**不许**自打 stderr 再退出（那会绕开分类器 ⇒ 结构化档 stdout 空白）
      const 行号 = src.slice(0, src.indexOf(形态)).split('\n').length
      const 附近 = src.split('\n').slice(行号 - 3, 行号 + 2).join('\n')
      expect(附近, `${名字} 附近不许 process.exit`).not.toMatch(/process\.exit\(/)
    }
  })
})
