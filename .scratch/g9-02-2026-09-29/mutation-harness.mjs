/**
 * 变异验证脚手架（daluo 仓库纪律：规则必红过）。
 *
 * 用法：改下面的 repo / muts，然后
 *   node scripts/mutation-harness.mjs            # 跑每条自带的 tests
 *   node scripts/mutation-harness.mjs <额外参数>  # 覆盖成指定的 vitest 目标（调试用）
 *
 * 纪律（本仓既有教训，脚本已经把它们做成机械动作）：
 * ①锚点必须**唯一**——先数命中数，≠1 就当场报「脚本自身失败」（`replace` 只换第一处，
 *   锚点不唯一会静默改到别处，让人误判「判据不灵」）；脚本自身的失败必须能与「判据不灵」区分开；
 * ②还原用**备份文件覆盖**，不做第二次文本替换（那会引入新的漂移面）；
 * ③还原后比 sha256，逐字节一致才算过；
 * ④**必须同时捕获 stderr**——vitest 的断言错走 stderr（stdout 只有摘要）。只收 stdout 会让
 *   「断言失败」一栏永远空 ⇒ **分不清「判据真红」与「进程崩了」**（这是真实踩过的）。
 *   故显式 `stdio: ['ignore','pipe','pipe']`；
 * ⑤**「真红」的标准**（三条同时成立，缺一不算）：退出码非 0 **且** 目标测试确实跑过
 *   （输出里出现目标文件路径）**且** 输出里有 `AssertionError`。
 *   这条专治两种假红：**崩出来的红**（如 TypeError → HTTP 500，不是判据抓住人）与**没跑到**（路径写错）；
 * ⑥每条变异必须**打到语义上**：若为了制造变异把被测代码搞崩，那不是判据有效，是变异无效；
 * ⑦跑完清理 `*.mutation-backup` 残留（否则会被 `git status` 当成新文件）。
 *
 * **0 号基线自检**（SKILL.md 3.8）：变异前先跑一遍**未变异**的目标测试。基线不绿就直接 `exit 2`——
 * 否则每一栏的「红」都分不清是「判据抓住人」还是「基线本来就坏」。
 *
 * **想核对 kill matrix 就另写一个一次性脚本**（本片实例：`.scratch/<片名>-<日期>/kill-matrix.mjs`
 * 从本文件源码里抠出 `muts`，逐条打印**实际变红的那几条判据**）——别在注释里凭印象写「M4 打判据②」，
 * 实测常比声明的宽（实例：「一律判死」那种变异会连带打死所有「应当通过」的判据，那是该变异的性质，不是判据不灵）。
 *
 * **中途被打断怎么办**：备份文件会留下。**先比对**再重跑——
 *   for f in $(find packages -name '*.mutation-backup'); do diff -q "${f%.mutation-backup}" "$f"; done
 * 全 SAME ⇒ 盘上是原始态，删掉备份重跑即可；有 DIFF ⇒ 先把备份覆盖回去（`cp <bak> <file>`）再重跑。
 * **不要不检查就直接重跑**（那会把变异当原始态备份下来，越跑越脏）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

/** 每条：{ name, file（相对 repo）, from（唯一锚点）, to, tests: [相对路径] }。 */
const E2E = 'packages/cli/test/structured-output-e2e.test.ts'
const OUT = 'packages/cli/test/output.test.ts'
const LOG = 'packages/core/test/session/event-log.test.ts'

const muts = [
  {
    name: 'M1 parseOutputFormat 非法值静默退化成 text（脚本静默拿到人读文本）',
    file: 'packages/cli/src/output.ts',
    from: '  if (isOutputFormat(raw)) return raw',
    to: '  if (isOutputFormat(raw)) return raw\n  if (raw !== undefined) return DEFAULT_OUTPUT_FORMAT',
    tests: [OUT, E2E],
  },
  {
    name: 'M2 result.is_error 改成「非 success 即错」（plan-submitted 被误判成错）',
    file: 'packages/cli/src/output.ts',
    from: '    is_error: exitCodeForStopReason(input.stopReason) !== 0,',
    to: '    is_error: input.stopReason !== undefined,',
    tests: [OUT],
  },
  {
    name: 'M3 result.turns 无条件带上（「有才带、不编造」的口径被破坏）',
    file: 'packages/cli/src/output.ts',
    from: '    ...(input.turns !== undefined ? { turns: input.turns } : {}),',
    to: '    turns: input.turns,',
    tests: [OUT],
  },
  {
    name: 'M4 stream-json 不挂 onEvent（事件不流，stdout 只剩 result 一行）',
    file: 'packages/cli/src/run.ts',
    from: "      ...(outputFormat === 'stream-json' ? { onEvent: (e) => process.stdout.write(serializeEvent(e)) } : {}),",
    to: '      // M4：事件流被摘掉',
    tests: [E2E],
  },
  {
    name: 'M5 结构化档下 `日志:` 仍写 stdout（stdout 卫生被破坏）',
    file: 'packages/cli/src/run.ts',
    from: '      console.error(`日志: ${result.logFile}`)',
    to: '      console.log(`日志: ${result.logFile}`)',
    tests: [E2E],
  },
  {
    name: 'M6 结构化档下模型增量回到 stdout（--stream 正交被破坏）',
    file: 'packages/cli/src/run.ts',
    from: "              if (d.kind === 'text') (structured ? process.stderr : process.stdout).write(d.text)",
    to: "              if (d.kind === 'text') process.stdout.write(d.text)",
    tests: [E2E],
  },
  {
    name: 'M7 事件行不用存储层序列化器（丢 `$sha256` ⇒ 与日志不再逐字）',
    file: 'packages/cli/src/run.ts',
    from: '{ onEvent: (e) => process.stdout.write(serializeEvent(e)) }',
    to: '{ onEvent: (e) => process.stdout.write(ndjsonLine(e)) }',
    tests: [E2E],
  },
  {
    name: 'M8 RunOutput.sessionId 用「入参那个」（--resume 时静默报错 id）',
    file: 'packages/core/src/agent/runner.ts',
    from: '      sessionId,\n      ...(stopReason ? { stopReason } : {}),',
    to: '      sessionId: input.sessionId,\n      ...(stopReason ? { stopReason } : {}),',
    tests: [E2E],
  },
  {
    name: 'M9 onAppend 在**校验之前**就外发（被拒收的事件也进流）',
    file: 'packages/core/src/session/event-log.ts',
    from: '  async append(event: SessionEventType): Promise<void> {',
    to: '  async append(event: SessionEventType): Promise<void> {\n    this.onAppend?.(event) // M9：落盘（乃至校验）之前就外发',
    tests: [LOG],
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 跑 vitest，**同时收 stdout 与 stderr**（见文件头 ④）；返回退出码与合并输出。 */
function 跑(tests) {
  const args = process.argv.slice(2)
  const cmd = args.length > 0 ? `npx vitest run ${args.join(' ')}` : `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检（未变异必须绿，否则后面的「红」没有解释力）────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异（否则每栏的「红」分不清是判据抓住人还是基线本就坏）')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
console.log(`✓ 基线绿（${目标.join(' ')}）——开始跑 ${muts.length} 条变异\n`)

let 全红 = true
const 备份 = []
try {
  for (const m of muts) {
    const path = `${repo}/${m.file}`
    const backup = `${path}.mutation-backup`
    const 原始sha = sha(path)
    copyFileSync(path, backup)
    备份.push(backup)
    const 文本 = readFileSync(path, 'utf8')
    const 命中 = 文本.split(m.from).length - 1
    if (命中 !== 1) {
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）——**脚本自身失败**，须与「判据不灵」区分开`)
      全红 = false
      copyFileSync(backup, path)
      continue
    }
    writeFileSync(path, 文本.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑(m.tests)
    copyFileSync(backup, path)
    const 断言红 = 输出.includes('AssertionError')
    const 目标跑过 = m.tests.every((t) => 输出.includes(t))
    const 变红 = 退出码 !== 0
    const 还原一致 = 原始sha === sha(path)
    const 真红 = 变红 && 目标跑过 && 断言红
    if (!真红) 全红 = false
    console.log(
      `${真红 ? '✓' : '✗'} ${m.name}：退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原逐字节一致 ${还原一致 ? '✓' : '✗'}（${原始sha.slice(0, 8)}）`,
    )
  }
} finally {
  for (const b of 备份) {
    try {
      unlinkSync(b)
    } catch {
      /* 已还原 */
    }
  }
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
