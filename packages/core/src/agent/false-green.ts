/**
 * 假绿检测（`declaredFalseGreen`；spec/a2-plan-goal.md A2b-7 / G5-48 / P0-04）。
 *
 * **缺陷对象**：`exit 0` 被当「验证通过」——但**退出码为 0 不等于验证过**。一条
 * `npx vitest run --passWithNoTests` 在**一条测试都没匹配到**时照样退 0，且输出明说
 * 「No test files found, exiting with code 0」；`pytest` 收集到 0 个用例时原本退 5，
 * 一旦被 `|| true` 或管道末段掩盖也变成 0。完成门此前把这些一律记成「验证通过」⇒
 * 「什么都没验」= 「验过了」，**闸比缺口本身更糟**（与 G2-20 的否定退出码同族）。
 *
 * **上游同口径**（tianshu `agent/worker-write-gate.ts:15-38`，二手引用见
 * `.scratch/agent-gap-research/E-tianshu-source-map.md` §3#11）：`exit 0 + 0 passed`
 * 判为 `declaredFalseGreen`、**永不 `passed`**。本模块把那条判据做成**可审计的模式表**。
 *
 * **判据来源纪律（本仓「断言先取源」）**：每条写进表里的模式都必须有**真跑取到的原文**；
 * 取不到就标 `upstream`（上游报告/代码），**不许凭印象写模式**。表项自带 `sample`，
 * 判据里有一条回打「用自己记的 sample 必须命中自己的模式」——防「模式写错还自认为对」。
 *
 * **为什么它是事件级判定事实、而不是正文形状的一部分**（同 `exitSemantics` 的理由）：
 * `output` 会过 dispatch 的**结果预算**（超限换 stub / 内联省略），挂在正文上的零用例声明
 * 会被冲掉，完成门于是又把它看成「不是 error ⇒ 通过」。本证据与 `output` 并列、不过预算
 * （`tool/result.falseGreen`，见 `session/event/schema.ts`）。
 */

/** 表项出处：本机真跑取到的原文 / 只来自上游报告（本机无该框架）。 */
export type FalseGreenSource = 'verified-local' | 'upstream'

export interface FalseGreenDeclaration {
  /** 声明名（审计用；判据按它断言命中了哪一条）。 */
  name: string
  /** 匹配**声明句**（只匹配「本次一个用例都没跑」这类无歧义说法，不匹配普通文本）。 */
  test: RegExp
  /** 该声明的**原文样本**（真跑取到的行；判据回打「自己被自己命中」）。 */
  sample: string
  /** 为什么这句话等于「没验证」。 */
  reason: string
  /** 出处：`verified-local` = 本机真跑复现过；`upstream` = 只在上游见到，本机未复现。 */
  source: FalseGreenSource
}

/**
 * 已知的「零用例声明」表。**每条都是「本次一个测试都没跑/没通过」的无歧义说法**——
 * 不收录任何需要靠上下文猜的模糊词（宁可漏，不可误伤：误伤会让真验证被拒）。
 */
export const FALSE_GREEN_DECLARATIONS: readonly FalseGreenDeclaration[] = [
  {
    name: 'vitest-no-test-files',
    test: /No test files found/i,
    sample: 'No test files found, exiting with code 0',
    reason: 'vitest 一条测试文件都没匹配到（带 --passWithNoTests 时仍退 0）',
    source: 'verified-local',
  },
  {
    name: 'node-test-zero-pass',
    test: /\bpass 0\b/,
    sample: 'ℹ pass 0',
    reason: 'node --test 一个用例都没跑（无测试文件时 `tests 0` / `pass 0` 且退 0）',
    source: 'verified-local',
  },
  {
    name: 'pytest-collected-zero',
    test: /collected 0 items/,
    sample: 'collected 0 items',
    reason: 'pytest 收集到 0 个用例（原始退出码 5；被 `|| true` / 管道末段掩盖后就是假绿）',
    source: 'verified-local',
  },
  {
    name: 'pytest-no-tests-ran',
    test: /no tests ran/,
    sample: '============================ no tests ran in 0.02s =============================',
    reason: 'pytest 自报「一个用例都没跑」',
    source: 'verified-local',
  },
  {
    name: 'cargo-running-zero-tests',
    test: /running 0 tests/,
    sample: 'running 0 tests',
    reason: 'cargo test 该目标 0 个用例（空库 `cargo test` 即此形态，且退 0）',
    source: 'verified-local',
  },
  {
    name: 'zero-passed',
    test: /\b0 passed\b/,
    sample: 'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
    reason: '测试框架自报「0 个通过」（本机真跑取源：cargo 空目标；上游同口径：tianshu 的 `exit 0 + 0 passed` ⇒ declaredFalseGreen）',
    source: 'verified-local',
  },
]

/** 一次假绿的证据（`sample` 指向**真实输出里那一行**，不是表里的样本）。 */
export interface FalseGreenEvidence {
  /** 命中的表项名。 */
  declaration: string
  /** 真实输出里承载该声明的那一行（证据指针）。 */
  sample: string
}

/** 取 `index` 所在的整行（证据要能被人肉复现，所以给行而不是给偏移量）。 */
function lineAt(text: string, index: number): string {
  const start = text.lastIndexOf('\n', Math.max(0, index - 1)) + 1
  const end = text.indexOf('\n', index)
  return text.slice(start, end === -1 ? text.length : end).trim()
}

/**
 * 输出是否**自称**「本次一个测试都没跑」。
 *
 * **只认显式声明**：空输出（`tsc --noEmit` 成功时静默）、build 日志、`N passed`（N>0）
 * 一律**不是**假绿——「没有计数行」不等于「零用例」，凭后者断言会把真验证全拒掉。
 */
export function detectFalseGreen(
  output: string,
  declarations: readonly FalseGreenDeclaration[] = FALSE_GREEN_DECLARATIONS,
): FalseGreenEvidence | undefined {
  if (output === '') return undefined
  for (const d of declarations) {
    const m = d.test.exec(output)
    if (m === null) continue
    return { declaration: d.name, sample: lineAt(output, m.index) }
  }
  return undefined
}
