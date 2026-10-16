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

/**
 * 每条：{ name, file（相对 repo）, from（唯一锚点）, to, tests: [相对路径] }。
 *
 * 本片（`G3-10` 反向扫描 + `daluo log`）的落点横跨 core 与 cli 两个包 ⇒ **每条变异带自己的目标测试**
 * （SKILL.md 3.10）：core 侧的变异若拿去跑 cli 的判据，会出现「假红」或「假绿」。
 */
const 核心源 = 'packages/core/src/session/storage/jsonl.ts'
const 命令源 = 'packages/cli/src/log.ts'
const 核心测 = 'packages/core/test/session/storage/jsonl-tail.test.ts'
const 命令测 = 'packages/cli/test/log.test.ts'

const muts = [
  // ── 反向扫描原语 ───────────────────────────────────────────────────────────────
  { name: 'M1 `n` 的合法域校验删掉（0 / 负数 / 小数照收）', file: 核心源, from: '  if (!Number.isSafeInteger(n) || n < 1) {', to: '  if (false) {', tests: [核心测] },
  { name: 'M2 块读退化成「一次读完整个文件」（「不必全量加载」没了）', file: 核心源, from: '      const 新起点 = Math.max(0, 起点 - TAIL_READ_CHUNK_BYTES)', to: '      const 新起点 = 0', tests: [核心测] },
  { name: 'M3 窗口首段不再丢弃（被块边界切断的半行也当行处理）', file: 核心源, from: '  const 起 = 含首行 ? 0 : 1', to: '  const 起 = 0', tests: [核心测] },
  // `verifyEventChecksum(raw, file, i + 1)` 在 `loadEventsDetailed` 里也有一处 ⇒ 锚点必须带上后一行才唯一
  { name: 'M4 行级校验和不校验（「只读尾部」变成免检近路）', file: 核心源, from: '    verifyEventChecksum(raw, file, i + 1)\n    // 未知事件类型的方向感知', to: '    void raw\n    // 未知事件类型的方向感知', tests: [核心测] },
  { name: 'M5 torn tail 不再容忍（末尾半行直接判损坏）', file: 核心源, from: '      if (首次非空) {', to: '      if (false) {', tests: [核心测] },
  { name: 'M6 版本头不再识别（当事件 parse）', file: 核心源, from: '    if (含首行 && i === 0) {', to: '    if (false) {', tests: [核心测] },
  // `if (raw['ignorable'] === true) {` 在 `loadEventsDetailed` 里也有一处 ⇒ 锚点带上它下一行的 `ignored.push(` 才唯一
  { name: 'M7 标了 ignorable 的未知事件不再跳过（一律拒读）', file: 核心源, from: "      if (raw['ignorable'] === true) {\n        ignored.push(", to: "      if (false) {\n        ignored.push(", tests: [核心测] },
  { name: 'M8 窗口内 seq 递增不再校验', file: 核心源, from: '    if (已见seq > 0 && parsed.seq >= 已见seq) {', to: '    if (false) {', tests: [核心测] },
  { name: "M9 ENOENT 不再返回空（读新会话直接炸）", file: 核心源, from: "    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []", to: '    throw error', tests: [核心测] },
  { name: 'M10 结果不还原成文件顺序（给出倒序）', file: 核心源, from: '  events.reverse()', to: '  void events', tests: [核心测] },
  { name: 'M11 不切最后 n 条（把整个窗口都吐出来）', file: 核心源, from: '        return 窗口.events.slice(-n)', to: '        return 窗口.events', tests: [核心测] },
  { name: 'M12 告知跟着扫描走（多轮重复报同一次残行）', file: 核心源, from: '      if (窗口.events.length >= n || 起点 === 0) {', to: '      if (窗口.truncated !== undefined) opts.onTruncated?.(窗口.truncated)\n      if (窗口.events.length >= n || 起点 === 0) {', tests: [核心测] },
  // ── CLI 消费方 ────────────────────────────────────────────────────────────────
  { name: 'M13 `--lines` 取值校验删掉（`abc` / `0` 静默放行）', file: 命令源, from: '    if (!/^\\d+$/.test(linesRaw) || Number(linesRaw) < 1) {', to: '    if (false) {', tests: [命令测] },
  { name: 'M14 日志损坏也按成功退出（假装读到了）', file: 命令源, from: '    return EXIT.corrupt', to: '    return EXIT.ok', tests: [命令测] },
  { name: 'M15 显式给的会话文件不存在也不拦（静默当空会话）', file: 命令源, from: '      io.err(`daluo log: 会话文件不存在：${file}`)\n      return EXIT.input', to: '      void file', tests: [命令测] },
  { name: 'M16 载荷摘要不再「单键字符串直给」（一律裹 JSON 壳）', file: 命令源, from: '  if (keys.length === 1 && 唯一 !== undefined) {', to: '  if (false) {', tests: [命令测] },
  { name: 'M17 `--lines` 不传给读侧（永远只读 1 条）', file: 命令源, from: '    events = await readTailEvents(file, lines, {', to: '    events = await readTailEvents(file, 1, {', tests: [命令测] },
  { name: 'M18 缺省会话取「最早」而不是「最近」', file: 命令源, from: '      if (最佳 === undefined || st.mtimeMs > 最佳.mtime) 最佳 = { file: f, mtime: st.mtimeMs }', to: '      if (最佳 === undefined || st.mtimeMs < 最佳.mtime) 最佳 = { file: f, mtime: st.mtimeMs }', tests: [命令测] },
  { name: 'M19 载荷摘要不截断（超长直接扢出去）', file: 命令源, from: '  return text.length <= 摘要上限 ? text : `${text.slice(0, 摘要上限)}…`', to: '  return text', tests: [命令测] },
  { name: 'M20 没有剩余字段时给 `{}` 而不是空串', file: 命令源, from: "  if (keys.length === 0) return ''", to: "  if (keys.length === 0) return '{}'", tests: [命令测] },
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
