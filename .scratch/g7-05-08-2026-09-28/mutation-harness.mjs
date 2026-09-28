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
const 分类表 = 'packages/core/src/llm/error-classify.ts'
/** 落点在 core、但性质由 **CLI 消费** 判的变异要用 CLI 的判据文件（跨包 ⇒ 每条自带 target）。 */
const CORE判据 = 'packages/core/test/llm/error-classify.test.ts'
const CLI判据 = 'packages/cli/test/errors.test.ts'

const muts = [
  // ── 溢出多形态表（G7-08 正面判据：19 条措辞）──────────────────────────────
  { name: 'M1 删掉 `model_context_window_exceeded` 那条正则', file: 分类表,
    from: '  /model_context_window_exceeded/i,\n', to: '', tests: [CORE判据] },
  { name: 'M2 删掉 `request entity too large` 那条正则', file: 分类表,
    from: '  /request entity too large/i,\n', to: '', tests: [CORE判据] },
  { name: 'M3 溢出状态门收窄回 {400}（去掉 413）', file: 分类表,
    from: 'const OVERFLOW_STATUS = new Set([400, 413])', to: 'const OVERFLOW_STATUS = new Set([400])', tests: [CORE判据] },
  { name: 'M4 空 body 分支失效（正则永不匹配）', file: 分类表,
    from: 'const EMPTY_BODY_RE = /HTTP\\s+(?:400|413)\\s*$/i', to: 'const EMPTY_BODY_RE = /$^/', tests: [CORE判据] },
  { name: 'M12 溢出门整体失效（任何 status 都判溢出）', file: 分类表,
    from: '  if (!OVERFLOW_STATUS.has(err.status)) return false', to: '  // 门被移除（变异）', tests: [CORE判据] },

  // ── 分类表：类别与三个消费位 ─────────────────────────────────────────────
  { name: 'M5 溢出改成可重试（retryable: false → true）', file: 分类表,
    from: "      return { category: 'context-overflow', retryable: false, capacity: false }",
    to: "      return { category: 'context-overflow', retryable: true, capacity: false }", tests: [CORE判据] },
  { name: 'M6 溢出标成 capacity（会去换模型）', file: 分类表,
    from: "      return { category: 'context-overflow', retryable: false, capacity: false }",
    to: "      return { category: 'context-overflow', retryable: false, capacity: true }", tests: [CORE判据] },
  { name: 'M7 429 不再算 capacity（fallback 边界被改）', file: 分类表,
    from: "  if (status === 429) return { category: 'rate-limit', retryable: true, capacity: true }",
    to: "  if (status === 429) return { category: 'rate-limit', retryable: true, capacity: false }", tests: [CORE判据] },
  { name: 'M8 503 也算 capacity（既有边界被悄悄扩）', file: 分类表,
    from: "  if (status === 503) return { category: 'server-overloaded', retryable: true, capacity: false }",
    to: "  if (status === 503) return { category: 'server-overloaded', retryable: true, capacity: true }", tests: [CORE判据] },
  { name: 'M13 isRetryableStatus 一律 true（状态边界消失）', file: 分类表,
    from: '  return categoryForStatus(status, bodyText).retryable', to: '  return true', tests: [CORE判据] },
  { name: 'M14 超时改成可重试（fail-fast 性质丢失）', file: 分类表,
    from: "  if (err instanceof LlmTimeoutError) return { category: 'timeout', retryable: false, capacity: false }",
    to: "  if (err instanceof LlmTimeoutError) return { category: 'timeout', retryable: true, capacity: false }", tests: [CORE判据] },
  { name: 'M15 5xx/408/409 全部落 fatal（可重试档消失）', file: 分类表,
    from: '  if (status >= 500 || RETRYABLE_STATUS.has(status)) {', to: '  if (false) {', tests: [CORE判据] },

  // ── CLI 消费面（落点仍在分类表：性质由 **CLI 消费** 判 ⇒ target 换包）────────
  { name: 'M9 401/403 不再独立成 auth（落回 fatal）', file: 分类表,
    from: "  if (status === 401 || status === 403) return { category: 'auth', retryable: false, capacity: false }",
    to: "  if (status === 401 || status === 403) return { category: 'fatal', retryable: false, capacity: false }", tests: [CLI判据] },
  { name: 'M10 429 的类别改成 server-error（CLI 看不到限流）', file: 分类表,
    from: "  if (status === 429) return { category: 'rate-limit', retryable: true, capacity: true }",
    to: "  if (status === 429) return { category: 'server-error', retryable: true, capacity: true }", tests: [CLI判据] },
  { name: 'M11 isLlmError 一律 true（非 LLM 错误被当网络错）', file: 分类表,
    from: '  return err instanceof LlmHttpError || err instanceof LlmTimeoutError || err instanceof LlmStreamError || isAbortError(err)',
    to: '  return true', tests: [CLI判据] },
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
