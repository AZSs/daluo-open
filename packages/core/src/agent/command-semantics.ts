/**
 * 命令退出码语义表（spec/tools.md 演进「退出码不是布尔」，G2-20）。
 *
 * **缺陷对象**：bash 工具此前只区分「成功 / 超时 / abort」——catch 里拿到任何非零退出码都转成
 * error result（`tools/bash.ts` 的 catch 支）。于是 `grep` 找不到匹配（exit 1）被呈现成**工具故障**：
 * 模型据此无谓重试同一条命令，完成门（completion-guard）也把它记成「验证失败」。
 *
 * **本仓已有同款语义的另一处**：`tools/grep-glob.ts:82` 的 rg 兜底就写了「rg 无命中 exit 1
 * （合法非错误）→ 返回空」——那条智慧只活在 grep 工具里，没长成命令类工具共用的判定。
 *
 * **参考实现**：claudecode `tools/BashTool/commandSemantics.ts:1-40`（grep/rg/find/diff/test/[ 的
 * 非零码语义，`interpretCommandResult` 返回 `isError` 而不是「非零即错」）——bench 到的差距是
 * 「表」与「落到结果分类上」这两件事，不是数值抄写。数值口径按本仓需要取舍（下表给理由）。
 *
 * **保守边界（重要）**：
 * 1. 只看**末段**程序（管道/与或链的退出码由末段决定）。`grep x f && npm test` 这类短路链**不认**——
 *    「grep 命中后 npm test 真失败」与「grep 没命中而短路」在退出码上不可分，宁可仍算失败。
 * 2. 只认**表内明确列出的码**（其余一律算失败）——不猜。
 * 3. 这是**呈现与判定**用的语义，**不是权限门**：policy 的命令门（`bash-rules.ts`）继续用它的
 *    保守分词器，与本模块无关。分段靠启发式，claudecode 原注释亦写明「may get it super wrong,
 *    don't depend on this for security」。
 */

/** 非零退出码的语义判定（`negative` = 「答案是否定」，不是故障）。 */
export type ExitVerdict =
  | { class: 'negative'; label: string }
  /** 真故障。`label` 显式为 undefined ⇒ 调用方读它不会拿到别分支的字段（不留半截类型）。 */
  | { class: 'failure'; label?: undefined }

/** 末段程序名的人话标签：`grep`/`egrep`/`rg` 的 1 都是「没找到」。 */
function noMatchLabel(program: string): string {
  return `无匹配（${program} 退出码 1：「没找到」不是失败——换关键词或放宽范围，别重试同一条命令）`
}

/** `diff` 的 1 是「两边不同」——它是被问的答案，不是故障。 */
function differsLabel(program: string): string {
  return `有差异（${program} 退出码 1：「两边不同」不是失败）`
}

/** `test`/`[` 的 1 是「条件不成立」。 */
function conditionLabel(program: string): string {
  return `条件为假（${program} 退出码 1：「不成立」不是失败）`
}

/**
 * 否定退出码表：末段程序名 → { 退出码 → 人话标签 }。
 * `git diff` / `git grep` 单独成键（它们把子命令带进程序名——见 `lastSegmentProgram`）。
 * `find` 的 1 是「部分目录不可访问」：结果**可能不完整**，但确实不是故障（照 claudecode 口径）。
 */
const NEGATIVE_EXITS: ReadonlyMap<string, Readonly<Record<number, string>>> = new Map<
  string,
  Readonly<Record<number, string>>
>([
  ['grep', { 1: noMatchLabel('grep') }],
  ['egrep', { 1: noMatchLabel('egrep') }],
  ['fgrep', { 1: noMatchLabel('fgrep') }],
  ['rg', { 1: noMatchLabel('rg') }],
  ['git grep', { 1: noMatchLabel('git grep') }],
  ['diff', { 1: differsLabel('diff') }],
  ['git diff', { 1: differsLabel('git diff') }],
  ['test', { 1: conditionLabel('test') }],
  ['[', { 1: conditionLabel('[') }],
  ['find', { 1: '部分目录不可访问（find 退出码 1：结果可能不完整，不是失败）' }],
])

/** 段分隔符（`&&`/`||` 会连续出现两次，空段自然被丢掉）。 */
const SEPARATORS = new Set(['|', '&', ';', '\n'])

/**
 * 命令行**末段**的程序名（启发式，别拿它做安全判断）。
 *
 * 规则：按未加引号的 `| & ;` 与换行切段 → 取最后一段 → 取首词 → 剥路径前缀（`/usr/bin/grep` → `grep`）
 * → `git <子命令>` 合成一名（`git diff`）。整段为空（空命令）或只有分隔符 → 空串（调用方按失败处理）。
 */
export function lastSegmentProgram(command: string): string {
  const segments: string[] = []
  let cur = ''
  let quote: string | undefined
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i]!
    if (quote !== undefined) {
      cur += c
      if (c === quote) quote = undefined
      continue
    }
    if (c === '\\') {
      // 转义串下一个字符（`\;` 不是分隔符）——不在引号里的反斜杠照 bash 语义吃掉下一个字符
      cur += c
      i += 1
      if (i < command.length) cur += command[i]!
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      cur += c
      continue
    }
    if (SEPARATORS.has(c)) {
      segments.push(cur)
      cur = ''
      continue
    }
    cur += c
  }
  segments.push(cur)

  const tokens = (segments[segments.length - 1] ?? '').trim().split(/\s+/).filter(Boolean)
  const head = tokens[0]
  if (head === undefined) return ''
  const program = head.split('/').pop() ?? ''
  const sub = program === 'git' ? tokens[1] : undefined
  return sub === undefined ? program : `${program} ${sub}`
}

/**
 * 判一次**非零**退出码是故障还是「否定答案」。调用方保证 `exitCode !== 0`
 * （bash 工具只在 catch 支调它——名字里就写明这条契约，不留「传 0 会怎样」的暗坑）。
 */
export function interpretNonZeroExit(command: string, exitCode: number): ExitVerdict {
  const program = lastSegmentProgram(command)
  if (program === '') return { class: 'failure' }
  const label = NEGATIVE_EXITS.get(program)?.[exitCode]
  return label === undefined ? { class: 'failure' } : { class: 'negative', label }
}

/**
 * 「否定退出码」的**结果信封**（写侧 bash 工具产出，读侧完成门判定）。
 *
 * 为什么要信封而不是纯文本：模型看人话标签就够了，但**判定器**必须能结构化地认出
 * 「这条命令跑完了、答案是『没有』」——它既**不是故障**（不该触发重试/不该算验证失败），
 * 也**不是通过**（`grep` 没找到不是任何东西的验证证据）。纯文本两边都得靠子串匹配，那正是
 * 本仓「全局唯一真相」之外的第二种判据来源，必然漂移。
 */
export interface NegativeExitEnvelope {
  exitCode: number
  semantics: 'negative'
  label: string
  stdout: string
  stderr: string
}

/** 造信封（形状单点：写侧与读侧共用，防两处各写一份字段名）。 */
export function negativeExitEnvelope(
  exitCode: number,
  label: string,
  stdout: string,
  stderr: string,
): NegativeExitEnvelope {
  return { exitCode, semantics: 'negative', label, stdout, stderr }
}

/** 读侧判据：这条工具结果是不是「否定退出码」信封（不是故障，但也**不是**通过）。 */
export function isNegativeExitResult(output: unknown): boolean {
  if (typeof output !== 'object' || output === null) return false
  return (output as { semantics?: unknown }).semantics === 'negative'
}
