import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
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

  it('★ 十处用法错逐一对上「抛 CliUsageError」（少一处就退回 stderr-only）', () => {
    // 出口清单（2026-10-22 取证：grep -n 'CliUsageError(' src/run.ts）——
    // 新增用法错请同步这张表，并让源码形态保持「直接 throw」。
    const 出口: readonly [string, string][] = [
      ['未知命令 / 缺 prompt', "'缺少 prompt（或用 --workflow <流程名> 直跑注册流程；用法见上方）'"],
      ['--output-format 缺值', 'if (formatMissing !== undefined) throw new CliUsageError(formatMissing)'],
      ['--output-format 非法值', 'throw new CliUsageError(error instanceof Error ? error.message : String(error))'],
      ['--resume 缺值', 'if (resumeMissing !== undefined) throw new CliUsageError(resumeMissing)'],
      ['--persona 缺值', 'if (personaMissing !== undefined) throw new CliUsageError(personaMissing)'],
      ['--agent 缺值/重复', "throw new CliUsageError(agentMissing ?? '--agent 只能给一次')"],
      ['web --cwd 缺值', "throw new CliUsageError('`daluo web --cwd` 后面要给一个目录（`daluo serve` 是旧名，行为一样）')"],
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

/**
 * **`daluo web` 与旧名 `daluo serve` 是同一个入口**（2026-11-26 用户问「server 能不能改成 web」）。
 *
 * 判据只钉「两条命令名都进同一个分支」这件事——真起服务由 `serve.test.ts` 负责（那里是重头）。
 * 为什么值得单独一条：改名最常见的错法不是「新名不认」，而是**只改用法字符串、忘了改分发**
 * （或者反过来把旧名删了，让既有脚本静默变成 `未知命令`）。
 */
describe('命令名：web 是主名，serve 是别名', () => {
  it('★ 两个名字都在用法里出现，且 web 是主推', async () => {
    // 导**纯模块**（`run.ts` 顶层就是 main()，import 即跑 CLI —— 第一轮审查 P0）
    const { 用法 } = await import('../src/help-text.ts')
    const 文 = 用法()
    expect(文, '主推 web').toContain('daluo web [port]')
    expect(文, '旧名要标明是旧名（不然读的人以为是两条命令）').toMatch(/旧名 `serve`/)
    expect(文, '**不许**再有一行独立的 `daluo serve [port]`（那会让人以为有两条命令）').not.toMatch(/^\s+daluo serve \[/mu)
  })

  it('★ 分发表里两个名字都认（不钉死字面量形状：等价写法不该误红）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/run.ts', import.meta.url), 'utf8')
    // 只要求「web」与「serve」都出现在一个 `command` 判定里——行为面由上一条真子进程判据钉住
    expect(src, 'web 要进分发').toMatch(/command[^\n]*'web'/)
    expect(src, 'serve 也要进分发（旧名不能丢）').toMatch(/command[^\n]*'serve'/)
  })
})

/**
 * **行为级判据**（第一轮审查 P1）：两个命令名必须**走同一个入口**，不只是源码里写着 `||`。
 *
 * 用真子进程（`spawnSync`）跑 `--cwd` 缺值这条错误路径：两条命令都得 exit 42（用法档），
 * 且 stderr 说同一句话。为什么不用 `import`：`run.ts` 顶层就是 `main()`（import 即跑 CLI）。
 */
describe('行为：web 与 serve 是同一个入口（真子进程）', () => {
  const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
  const 跑 = (命令: string) =>
    spawnSync(process.execPath, [CLI, 命令, '--cwd'], {
      encoding: 'utf8', timeout: 30_000, env: { ...process.env, DALUO_LLM_API_KEY: '' },
    })

  it('★ `web --cwd` 缺值 ⇒ exit 42 且说 `daluo web --cwd`', () => {
    const r = 跑('web')
    expect(r.status, '用法错误档 = 42').toBe(42)
    expect(r.stderr).toContain('daluo web --cwd')
  })

  it('★ 旧名 `serve --cwd` 缺值 ⇒ **同一档退出码、同一句话**（别名不是另写一条路）', () => {
    const r = 跑('serve')
    expect(r.status, '与 web 同档').toBe(42)
    expect(r.stderr, '文案里点的是主名').toContain('daluo web --cwd')
    expect(r.stderr).toContain('daluo serve` 是旧名')
  })
})
