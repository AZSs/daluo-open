import { 端类型Of, 端类型文案 } from './surface.ts'

/**
 * 内置技能的**代码钩子**（`spec/skill-hooks.md`）：加载正文时按参数与运行时事实拼段落。
 *
 * 三条纪律：
 * 1. **只对 `source === 'bundled'` 生效**（调用方判定）——文件/插件来源的技能正文可能来自第三方仓库，
 *    让它们挂可执行代码，等于「克隆一个仓库 = 允许它执行代码」。
 * 2. **钩子不做 IO**：运行时事实（托管方、可用工具）由装配方注入。钩子里跑 `gh auth status` 之类，
 *    会让「加载技能」连带触发网络/子进程，且单测钉不住。
 * 3. **抛错不炸加载**：钩子错了就按「未生效」处理，正文照常给，并附一行点名——静默吞掉会让作者
 *    以为钩子生效了（那是最难查的一类假绿）。
 */

/** 钩子可见的运行时事实（**装配方注入**；缺省值保守：不确定就当没有）。 */
export interface SkillFacts {
  /** 仓库托管方：决定内置正文该用 `gh` 还是 `glab` 的段落；`unknown` = 认不出，钩子降级。 */
  readonly repoHost: 'github' | 'gitlab' | 'unknown' | 'none'
  /** 本次 run 有没有子代理工具（有些技能要「十个角度各起一个 agent」）。 */
  readonly agentTool: boolean
}

export const DEFAULT_SKILL_FACTS: SkillFacts = { repoHost: 'none', agentTool: false }

export interface SkillHookContext {
  /** 本次调用的原始参数串（技能各自的语法不同，钩子自己解析）。 */
  readonly rawArgs: string
  readonly facts: SkillFacts
}

export interface SkillHookResult {
  /** 追加到正文末尾的段落（空串 = 不追加）。 */
  readonly sections: string
  /** 需要让模型看到的告警（非法参数等）；会被放在正文**最前**——告警要在读完正文之前看到。 */
  readonly warning?: string
}

export type BuiltinSkillHook = (ctx: SkillHookContext) => SkillHookResult

/**
 * 按技能名索引的钩子表。**冻结**：运行时不可被第三方 import 者改写（否则「只对内置生效」这条
 * 信任边界会被一行赋值绕过）。测试需要注入时用 `withSkillHook` 临时替换并恢复。
 */
const 钩子表: Record<string, BuiltinSkillHook> = {}


/** 测试/宿主注入钩子的唯一入口（生产代码不应调用）。 */
export function installSkillHookForTest(name: string, hook: BuiltinSkillHook | undefined): () => void {
  const 旧 = 钩子表[name]
  if (hook === undefined) delete 钩子表[name]
  else 钩子表[name] = hook
  return () => {
    if (旧 === undefined) delete 钩子表[name]
    else 钩子表[name] = 旧
  }
}

/** 钩子执行结果：`failure` 非空表示钩子自己坏了（正文照给，另附一行）。 */
export interface SkillHookOutcome {
  readonly sections: string
  readonly warning?: string
  readonly failure?: string
}

/**
 * 执行某个内置技能的钩子。没有注册钩子 ⇒ `{ sections: '' }`（正文原样）。
 * 钩子抛错 ⇒ 不向外抛，返回 `failure`（调用方渲染成一段点名）。
 */
export function 应用技能钩子(name: string, ctx: SkillHookContext): SkillHookOutcome {
  const hook = 钩子表[name] // 读**实时表**（对外导出的是冻结快照，测试注入走 installSkillHookForTest）
  if (hook === undefined) return { sections: '' }
  try {
    const 结果 = hook(ctx)
    return {
      sections: 结果.sections,
      ...(结果.warning === undefined || 结果.warning === '' ? {} : { warning: 结果.warning }),
    }
  } catch (error) {
    return { sections: '', failure: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 把正文里的 `$ARGUMENTS` / `${ARGUMENTS}` 换成这次调用的原始参数串。
 *
 * 为什么要这一步：技能正文常写「按 `$ARGUMENTS` 的目标评审」。不替换的话模型会看到一个字面量占位，
 * 而它并不知道用户在命令行里到底写了什么。
 */
export function 替换参数占位(content: string, rawArgs: string): string {
  if (!content.includes('ARGUMENTS')) return content
  // `${ARGUMENTS}` 拆开拼：结构门把单/双引号字符串里的 `${` 当「常量没插值」的静默 bug，而这里要的就是字面量。
  const 花括号占位 = '$' + '{ARGUMENTS}'
  /**
   * 替换用**净化后**的参数：换行会在正文里造出**新的**行首 `` !`cmd` ``，反引号能改写行内代码——
   * 两者都会让一次「读技能」变成执行用户可控的命令。参数仍以原文交给钩子，这里只管写进正文的那份。
   */
  const 安全 = rawArgs.replace(/[\r\n]+/g, ' ').replace(/`/g, "'")
  const 换 = (行: string): string => 行.split('$ARGUMENTS').join(安全).split(花括号占位).join(安全)
  /**
   * **逐行替换，跳过插值命令行**（行首 `` !`…` ``）：参数串是用户输入，把它拼进要执行的命令里
   * 等于「读一次技能」顺带执行一段用户可控的 shell。命令想用参数就让模型显式调 bash 工具——
   * 那条路会走审批与沙箱。命令**输出**里的字面 `$ARGUMENTS` 也不会被二次替换（替换在插值之前完成）。
   */
  return content
    .split('\n')
    .map((行) => (/^\s*!`/.test(行) ? 行 : 换(行)))
    .join('\n')
}


/** `code-review` 的参数（`spec/code-review.md` §2）。 */
export interface CodeReviewArgs {
  readonly fix: boolean
  readonly comment: boolean
  readonly effort: 'low' | 'medium' | 'high' | 'max'
  /** 认不出的力度档（原文）；有它时钩子必须点名告警。 */
  readonly badEffort?: string
  /** 目标（PR 号 / 分支 / 路径）。 */
  readonly target?: string
}

const 力度档s = ['low', 'medium', 'high', 'max'] as const

/** 解析 `code-review` 的参数串：`[low|medium|high|max] [--fix] [--comment] [target]`。 */
export function 解析codeReview参数(rawArgs: string): CodeReviewArgs {
  let effort: CodeReviewArgs['effort'] = 'medium'
  let badEffort: string | undefined
  let fix = false
  let comment = false
  const 目标: string[] = []
  for (const 词 of rawArgs.split(/\s+/).filter((x) => x !== '')) {
    if (词 === '--fix') {
      fix = true
      continue
    }
    if (词 === '--comment') {
      comment = true
      continue
    }
    const 等号 = /^--effort=(.+)$/.exec(词)
    const 档 = 等号?.[1] ?? 词
    if ((力度档s as readonly string[]).includes(档)) {
      effort = 档 as CodeReviewArgs['effort']
      continue
    }
    if (等号 !== null) {
      badEffort = 档
      continue
    }
    // **裸写**的档位（文档语法 `code-review ultra`）：纯字母且是第一段 ⇒ 当档位尝试，认不出就告警。
    // 不能一律当目标串——那会让 `ultra` 静默变成「目标」，AC-8 的自然写法形同虚设。
    if (/^[A-Za-z]+$/.test(词) && 目标.length === 0 && badEffort === undefined) {
      badEffort = 词
      continue
    }
    目标.push(词)
  }
  return {
    fix,
    comment,
    effort,
    ...(badEffort === undefined ? {} : { badEffort }),
    ...(目标.length === 0 ? {} : { target: 目标.join(' ') }),
  }
}

function 发出段落(facts: SkillFacts): string {
  if (facts.repoHost === 'github') {
    return [
      '## 发回 PR（--comment）',
      '用 `gh pr comment <PR 号> --body-file -`（正文从 stdin 传，避免长文本被 shell 转义）把发现发出去；',
      'PR 号取目标参数；没有目标就用 `gh pr view --json number -q .number` 取当前分支的 PR。',
      '**没有发现时不要发评论**——空的评审评论是噪音。',
    ].join('\n')
  }
  if (facts.repoHost === 'gitlab') {
    return [
      '## 发回 MR（--comment）',
      '用 `glab mr note <MR 号> -m "<正文>"`（或 `glab api projects/:id/merge_requests/:iid/notes`）把发现发出去；',
      'MR 号取目标参数。',
      '**没有发现时不要发评论**。',
    ].join('\n')
  }
  if (facts.repoHost === 'none') {
    return [
      '## 发回评审（--comment）',
      '**没有读到仓库远程信息**（可能不在 git 仓库里，或远端未配置）。',
      '先问用户这次评审的目标平台与 PR/MR 号，再决定用 `gh` 还是 `glab`；**不要默认任何一个**。',
      '**没有发现时不要发评论**。',
    ].join('\n')
  }
  return [
    '## 发回评审（--comment）',
    '**托管方无法从本地判断**（主机不是 github.com，也不是能识别的 GitLab）。',
    '先问用户这是 GitHub、GitLab 还是自建实例，再决定用 `gh` 还是 `glab`；**不要默认任何一个**。',
    '**没有发现时不要发评论**。',
  ].join('\n')
}

/** 内置 `code-review` 的钩子：参数段落 + 平台段落。 */
export const codeReviewHook: BuiltinSkillHook = ({ rawArgs, facts }) => {
  const 参数 = 解析codeReview参数(rawArgs)
  const 段s: string[] = [
    '## 本次参数',
    `- 力度档：**${参数.effort}**（low/medium 只报高置信；high 全角度；max 含低置信候选）`,
    `- --fix：${参数.fix ? '开（先报告，再把发现改掉，改完重跑受影响验证）' : '关（只报告）'}`,
    `- --comment：${参数.comment ? '开（发回 PR/MR）' : '关'}`,
    ...(参数.target === undefined ? [] : [`- 目标：${参数.target}`]),
  ]
  if (参数.fix) {
    段s.push(
      '',
      '## 应用修复（--fix）',
      '先按上面的流程**报告**，再逐条修复；每条改完说明改了什么、为什么。',
      '修完重跑受影响的验证（测试/类型检查/构建），并在结论里给出跑过的命令与结果。',
      '修不动的（需要产品决策、或改动超出本次范围）**保留在报告里并说明原因**，不要假装修了。',
    )
  }
  if (参数.comment) 段s.push('', 发出段落(facts))
  return {
    sections: 段s.join('\n'),
    ...(参数.badEffort === undefined
      ? {}
      : { warning: `Ignoring unrecognized effort "${参数.badEffort}"; valid: ${力度档s.join(', ')}.` }),
  }
}

/**
 * 内置 `verify` 的钩子（`spec/verify.md` §1）：把参数里的改动路径交给 `端类型Of`，把「该驱动哪一端」
 * 拼进正文。**这是判定函数的唯一生产调用点**——只写函数不接线，等于正文与代码各一份标准。
 */
export const verifyHook: BuiltinSkillHook = ({ rawArgs }) => {
  const 路径s = rawArgs
    .split(/\s+/)
    .map((x) => x.trim())
    .filter((x) => x !== '' && x.includes('/'))
  if (路径s.length === 0) return { sections: '' }
  const plan = 端类型Of(路径s)
  const 行s = [
    '## 本改动的面（按参数里的路径自动判定）',
    `- 要驱动的端：**${端类型文案(plan)}**`,
    ...(plan.skippable
      ? ['- 只有文档/类型声明：结论应为 `SKIP（没有运行时面）`，不要为了「有结论」硬跑一轮。']
      : ['- 只驱动上面这些端；没覆盖到的端要在结论里明说「未覆盖」。']),
  ]
  return { sections: 行s.join('\n') }
}

// 内置技能与它的钩子一起注册（`spec/code-review.md` / `spec/verify.md`）。
钩子表['code-review'] = codeReviewHook
钩子表['verify'] = verifyHook

/**
 * 对外的**只读快照**：第三方 import 不了、也改不了生产钩子表（冻结的是副本，不是内部那个表）。
 * 内部执行走 `应用技能钩子`（读实时的 `钩子表`），测试注入走 `installSkillHookForTest`。
 */
export const BUILTIN_SKILL_HOOKS: Readonly<Record<string, BuiltinSkillHook>> = Object.freeze({ ...钩子表 })
