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
/**
 * 对外的**只读快照**：第三方 import 不了、也改不了生产钩子表（冻结的是副本，不是内部那个表）。
 * 内部执行走 `应用技能钩子`（读实时的 `钩子表`），测试注入走 `installSkillHookForTest`。
 */
export const BUILTIN_SKILL_HOOKS: Readonly<Record<string, BuiltinSkillHook>> = Object.freeze({ ...钩子表 })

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
  const 换 = (行: string): string => 行.split('$ARGUMENTS').join(rawArgs).split(花括号占位).join(rawArgs)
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
