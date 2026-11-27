/**
 * **工具能力对照台**（`U-09`，2026-11-27）：同一批题分别交给 daluo 与参考实现（claudecode），
 * 比对「答对没有 / 用了几次工具 / 花了多少墙钟」。
 *
 * ## 为什么需要它
 *
 * 2026-11-27 那一轮「和参考项目不分伯仲吗」是靠**手工**在 `/tmp` 里搭夹具、手工敲
 * `daluo run` / `claude -p`、手工比对答案完成的。两个问题：
 * ① 结论不可复算（夹具与真值散在 `/tmp`，过一夜就没了）；② 每次都要重搭一遍。
 *
 * 而且那次手工对照确实挖到了真问题（`verify_work` 占 75% 墙钟、沙箱封了 `~/.npm`）——
 * **这类问题单测抓不到**，只有「拿真任务真跑一遍」才现形。所以它值得固化成脚本。
 *
 * ## 形态：不是 benchmark，是**对照台**
 *
 * `docs/benchmark/` 那套回答的是「我们的 agent 在标准题上得几分」；这里回答的是
 * 「**同一个问题，我们和参考实现谁答得对、谁更省**」。所以不套 `daluo-benchmark-v2` 格式。
 *
 * 判据口径（**只用可机验的锚点，不认“看起来对”**）：每题给 `expect: string[]`，
 * 答案必须**全部包含**这些锚点才算对。锚点都是从仓库里现查出来的真值，不是猜的。
 *
 * ## 用法
 *
 * ```bash
 * node scripts/bench-tools.ts                       # 只跑 daluo（默认，不需要 claude 可用）
 * node scripts/bench-tools.ts --compare=claude      # 同时跑 claudecode 做对照
 * node scripts/bench-tools.ts --only=S2,S5          # 只跑指定题
 * node scripts/bench-tools.ts --json=out.json       # 另存一份逐题结果
 * ```
 *
 * **不进 `npm run check`**：要真起 LLM、非确定（和 `test:smoke` 同一条纪律）。
 *
 * ## 边界（如实记）
 *
 * - 每题的**隔离副本**用 `git archive HEAD` 展开（只含被跟踪文件、约 49MB / 0.5s）；
 *   在副本里跑，**不会碰你的工作树**。
 * - 「答对」= 锚点全中。这是**必要不充分**的判据：模型可能全中但推理错（或在别处瞎猜中了），
 *   所以它适合「回归对照」，不适合当正确性证明。
 * - claudecode 走的是**用户自己的中转站配置**（`~/.claude/settings.json` 的 `ANTHROPIC_BASE_URL`），
 *   它的可用性不受本仓控制；拿不到就**如实标 `skipped`**，不假装跑过。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 一道对照题：`expect` 里的锚点必须**全部**出现在答案里才算对。 */
export interface BenchCase {
  id: string
  /** 交给 agent 的原话（同一句给两个 agent，不分别优化）。 */
  prompt: string
  /**
   * 真值锚点。**必须是从仓库里现查出来的**（常量值、文件名、注释原文片段…），
   * 不是「看起来对」的描述词 —— 否则判据会随实现漂而仍然「通过」。
   */
  expect: readonly string[]
  /** 这道题在考什么（读结果时看得出「为什么这题在这里」）。 */
  考什么: string
}

/**
 * **五道读类题**（2026-11-27 那轮手工对照的原班题）。
 *
 * 选它们的理由：全部是**真实仓库里查真值**，答案唯一、可机验、不需要跑测试；
 * 同时覆盖五种不同的工具用法 —— 单点常量、跨文件计数、注释原文、深文件定位、符号引用面。
 */
export const 用例集: readonly BenchCase[] = [
  {
    id: 'S1',
    prompt: 'packages/core/src/agent/tools/grep-glob.ts 里，GREP_DEFAULT_HEAD_LIMIT 这个常量的值是多少？只回答数字。',
    expect: ['250'],
    考什么: '单文件里找一个常量值（最基础的一次 grep + 读数）',
  },
  {
    id: 'S2',
    prompt: '在 packages/core/src 目录下，有多少个文件导出了叫 `createVerifyWorkTool` 的符号？只回答文件数。',
    expect: ['1'],
    考什么: '要区分「定义并导出」与「import 进来用」—— 只数 import 会答错',
  },
  {
    id: 'S3',
    prompt: 'packages/cli/src/tui/selection.ts 里 `屏幕行到正文行` 函数的**文档注释第一句**是什么？原样引用。',
    expect: ['终端行号', '正文行号'],
    考什么: '深文件里定位一个函数、区分「文档注释」与函数体里的行内注释',
  },
  {
    id: 'S4',
    prompt: 'packages/core/src/session/scheduler/steps/completion-guard.ts 里，DEFAULT_SMALL_EDIT_LINES 的值是多少？只回答数字。',
    expect: ['20'],
    考什么: '同一类事实换一个深路径（顺带确认不是靠猜常见默认值）',
  },
  {
    id: 'S5',
    prompt: '仓库里 `DALUO_SANDBOX_NETWORK` 这个环境变量在哪些代码文件里被读取？列出文件路径。',
    expect: ['bash.ts'],
    考什么: '符号引用面：要区分「真读取」/「生成常量」/「仅注释」/「测试」',
  },
]

/** 一次运行的结果。 */
export interface RunResult {
  ok: boolean
  /** 答案原文（用于人读；锚点判定只看它）。 */
  text: string
  /** 工具调用次数（从会话日志/事件流数出来的事实，不是估计）。 */
  tools: number
  /** 墙钟秒。 */
  secs: number
  /** 失败原因（进程起不来 / 超时 / 端点报错）。`ok: true` 时为 undefined。 */
  error?: string
}

/** 一次对照的完整结果（一个 agent × 一道题）。 */
export interface Cell {
  agent: string
  caseId: string
  result: RunResult | { skipped: string }
}

/** 每题答案的锚点判定（纯函数，判据可直测）。 */
export function 锚点命中(text: string, expect: readonly string[]): { ok: boolean; missing: string[] } {
  const missing = expect.filter((e) => !text.includes(e))
  return { ok: missing.length === 0, missing }
}

/** 「答案正文」的提取：把 daluo 的工具行与插件装载噪音剥掉，只留模型说的话。 */
export function 提答案(原文: string): string {
  return 原文
    .split('\n')
    .filter((l) => !l.startsWith('  ⚙') && !l.startsWith('  ⚠') && !l.startsWith('日志:') && !l.startsWith('插件：'))
    .join('\n')
}

/** 从 daluo 的会话日志里数工具调用（`tool/intent` 事件 = 一次真实发起）。 */
export function 数daluo工具(会话目录: string): number {
  if (!existsSync(会话目录)) return 0
  const 文件们 = readdirSync(会话目录).filter((n) => n.endsWith('.jsonl'))
  let n = 0
  for (const f of 文件们) {
    for (const line of readFileSync(join(会话目录, f), 'utf8').split('\n')) {
      if (!line.includes('"tool/intent"')) continue
      n += 1
    }
  }
  return n
}

/** 从 claudecode 的 stream-json 里数工具调用（`assistant.message.content[].type === 'tool_use'`）。 */
export function 数claude工具(流文件: string): number {
  if (!existsSync(流文件)) return 0
  let n = 0
  for (const line of readFileSync(流文件, 'utf8').split('\n')) {
    if (!line.trim().startsWith('{')) continue
    try {
      const o = JSON.parse(line) as { type?: string; message?: { content?: { type?: string }[] } }
      if (o.type !== 'assistant') continue
      for (const c of o.message?.content ?? []) if (c.type === 'tool_use') n += 1
    } catch {
      // 坏行跳过（半截 JSON）
    }
  }
  return n
}

/** 从 claudecode 的 stream-json 里取最终答案（`type: 'result'` 的 `result` 字段）。 */
export function 取claude答案(流文件: string): { text: string; error?: string } {
  if (!existsSync(流文件)) return { text: '', error: '没有输出文件' }
  let text = ''
  let error: string | undefined
  for (const line of readFileSync(流文件, 'utf8').split('\n')) {
    if (!line.trim().startsWith('{')) continue
    try {
      const o = JSON.parse(line) as { type?: string; result?: unknown; is_error?: boolean; api_error_status?: number }
      if (o.type !== 'result') continue
      text = typeof o.result === 'string' ? o.result : ''
      if (o.is_error === true || (o.api_error_status !== undefined && o.api_error_status >= 400)) {
        error = `端点报错 ${String(o.api_error_status ?? '?')}: ${text.slice(0, 120)}`
      }
    } catch {
      // 坏行跳过
    }
  }
  return { text, ...(error === undefined ? {} : { error }) }
}

/** 建隔离副本（`git archive HEAD` 展开，只含被跟踪文件）。 */
export function 建副本(仓根: string, 目标: string): void {
  execFileSync('/bin/bash', ['-c', `mkdir -p ${JSON.stringify(目标)} && cd ${JSON.stringify(仓根)} && git archive HEAD | tar -x -C ${JSON.stringify(目标)}`], {
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 120_000,
  })
}

/** 跑 daluo 一道题。 */
export function 跑daluo(副本: string, c: BenchCase, 超时ms = 420_000): RunResult {
  const t0 = Date.now()
  const r = spawnSync('daluo', ['run', c.prompt, '--trust', '--permission-mode', 'acceptEdits'], {
    cwd: 副本,
    encoding: 'utf8',
    timeout: 超时ms,
    env: process.env,
  })
  const secs = (Date.now() - t0) / 1000
  const 原文 = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const 工具 = 数daluo工具(join(副本, '.daluo', 'sessions'))
  const 答案 = 提答案(原文)
  if (r.error !== undefined && r.error !== null) {
    return { ok: false, text: 答案, tools: 工具, secs, error: `进程失败：${r.error.message.slice(0, 160)}` }
  }
  const 判 = 锚点命中(答案, c.expect)
  return { ok: 判.ok, text: 答案, tools: 工具, secs }
}

/** 跑 claudecode 一道题（用户自己的中转站配置）。 */
export function 跑claude(副本: string, c: BenchCase, 超时ms = 420_000): RunResult | { skipped: string } {
  const 探测 = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 20_000 })
  if (探测.status !== 0) return { skipped: 'claude 不可用（未安装或 --version 失败）' }
  const 流 = join(副本, '.claude-stream.jsonl')
  const t0 = Date.now()
  const r = spawnSync(
    'claude',
    ['-p', c.prompt, '--permission-mode', 'acceptEdits', '--verbose', '--output-format', 'stream-json', '--allowedTools', 'Read,Grep,Glob,Bash,Edit,Write'],
    { cwd: 副本, encoding: 'utf8', timeout: 超时ms, env: process.env },
  )
  const secs = (Date.now() - t0) / 1000
  writeFileSync(流, `${r.stdout ?? ''}${r.stderr ?? ''}`, 'utf8')
  const { text, error } = 取claude答案(流)
  const 工具 = 数claude工具(流)
  if (error !== undefined) return { ok: false, text, tools: 工具, secs, error }
  const 判 = 锚点命中(text, c.expect)
  return { ok: 判.ok, text, tools: 工具, secs }
}

/** 一行的可读读数（表格用）。 */
export function 格子文本(cell: Cell): string {
  if ('skipped' in cell.result) return '跳过'
  const r = cell.result
  const 标记 = r.ok ? '✅' : '❌'
  return r.error === undefined ? `${标记} ${r.secs.toFixed(1)}s/${String(r.tools)}次` : `${标记} ${r.error.slice(0, 40)}`
}

function 解析参数(argv: readonly string[]): { only?: string[]; compare?: string[]; json?: string } {
  const out: { only?: string[]; compare?: string[]; json?: string } = {}
  for (const a of argv) {
    if (a.startsWith('--only=')) out.only = a.slice('--only='.length).split(',').map((s) => s.trim()).filter((s) => s !== '')
    else if (a.startsWith('--compare=')) out.compare = a.slice('--compare='.length).split(',').map((s) => s.trim()).filter((s) => s !== '')
    else if (a.startsWith('--json=')) out.json = a.slice('--json='.length)
  }
  return out
}

function main(): void {
  const 仓根 = process.cwd()
  const 参数 = 解析参数(process.argv.slice(2))
  const 要跑 = 参数.only === undefined ? 用例集 : 用例集.filter((c) => 参数.only?.includes(c.id) === true)
  if (要跑.length === 0) {
    console.error('✗ 没有匹配的用例（--only 里的 id 都对不上）')
    process.exit(2)
  }
  const agents = ['daluo', ...(参数.compare ?? [])]
  const 临时根 = mkdtempSync(join(tmpdir(), 'daluo-bench-tools-'))
  const cells: Cell[] = []
  try {
    for (const agent of agents) {
      for (const c of 要跑) {
        const 副本 = join(临时根, `${agent}-${c.id}`)
        建副本(仓根, 副本)
        const 开始 = Date.now()
        const result = agent === 'daluo' ? 跑daluo(副本, c) : agent === 'claude' ? 跑claude(副本, c) : { skipped: `未知 agent: ${agent}` }
        cells.push({ agent, caseId: c.id, result })
        process.stdout.write(`  ${agent.padEnd(8)} ${c.id}  ${'skipped' in result ? result.skipped : `${(result.ok ? '✅' : '❌')} ${((Date.now() - 开始) / 1000).toFixed(1)}s`}\n`)
      }
    }
  } finally {
    rmSync(临时根, { recursive: true, force: true })
  }

  // 汇总表
  console.log('\n工具对照结果（锚点判定：全部命中才算对）\n')
  const 头 = ['题', '考什么', ...agents]
  console.log(`| ${头.join(' | ')} |`)
  console.log(`| ${头.map(() => '---').join(' | ')} |`)
  for (const c of 要跑) {
    const 格 = agents.map((a) => {
      const cell = cells.find((x) => x.agent === a && x.caseId === c.id)
      return cell === undefined ? '—' : 格子文本(cell)
    })
    console.log(`| ${c.id} | ${c.考什么} | ${格.join(' | ')} |`)
  }
  for (const a of agents) {
    const 本 = cells.filter((x) => x.agent === a && !('skipped' in x.result))
    if (本.length === 0) {
      console.log(`\n${a}：全部跳过`)
      continue
    }
    const 对 = 本.filter((x) => !('skipped' in x.result) && x.result.ok).length
    const 秒 = 本.reduce((n, x) => n + (!('skipped' in x.result) ? x.result.secs : 0), 0)
    const 次 = 本.reduce((n, x) => n + (!('skipped' in x.result) ? x.result.tools : 0), 0)
    console.log(`\n${a}：${String(对)}/${String(本.length)} 对；合计 ${秒.toFixed(1)}s / ${String(次)} 次工具调用`)
  }
  if (参数.json !== undefined) {
    writeFileSync(参数.json, `${JSON.stringify({ generatedAt: new Date().toISOString(), cases: 要跑, cells }, null, 2)}\n`, 'utf8')
    console.log(`\n逐题结果已写入 ${参数.json}`)
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
