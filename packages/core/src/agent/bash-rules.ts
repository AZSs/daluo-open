/**
 * bash 命令规则 DSL（对齐 sirius bash_rules）：{program, args?, action} token 前缀匹配，first-match wins。
 * 分词保守：含 shell 元字符/未闭合引号 → 不分词（{ok:false}）→ 调用方不命中、回落启发式/ask（绝不让危险经歧义放行）。
 */
export type BashRuleAction = 'allow' | 'ask' | 'deny'

export interface BashRule {
  /** 命令名（tokens[0] 精确匹配）。 */
  program: string
  /** 参数规则，逐位对 tokens[i+1]：string=精确相等 / string[]=任一命中；缺省 = 任意调用该程序都命中。 */
  args?: (string | string[])[]
  action: BashRuleAction
  /**
   * 命中后进拒绝/确认文案的中文理由（可选；不传 = 沿用旧文案「bash 规则禁止 <program>」）。
   *
   * 为什么要它：同一条规则命中，用户/模型看到的「为什么」不该只有程序名——`rm -rf` 与
   * `chmod -R` 的危险性不同，一条可读理由能让模型改法、让人判断是否要手跑
   * （若存对比吸收 `P0-8` 的同一口径：危险模式每条带理由）。
   */
  reason?: string
}

/** 分词结果：ok=false 表示含元字符/引号问题（保守不分词）。 */
export type TokResult = { ok: true; tokens: string[] } | { ok: false }

/** 触发保守不分词的 shell 元字符（管道/重定向/分号/后台/子串通配/命令替换等）。 */
const META = '|&;<>()*?`{}'

export function tokenizeCommand(cmd: string): TokResult {
  const tokens: string[] = []
  let cur = ''
  const push = (): void => {
    if (cur !== '') {
      tokens.push(cur)
      cur = ''
    }
  }
  let i = 0
  while (i < cmd.length) {
    const c = cmd[i]!
    if (c === ' ' || c === '\t') {
      push()
      i++
      continue
    }
    if (META.includes(c)) return { ok: false }
    if (c === "'" || c === '"') {
      const q = c
      i++
      let closed = false
      while (i < cmd.length) {
        if (cmd[i] === q) {
          closed = true
          i++
          break
        }
        cur += cmd[i]!
        i++
      }
      if (!closed) return { ok: false }
      continue
    }
    if (c === '\\') {
      i++
      if (i < cmd.length) cur += cmd[i]!
      i++
      continue
    }
    cur += c
    i++
  }
  push()
  return { ok: true, tokens }
}

/** 单条规则是否命中 tokens（token 前缀匹配：program 精确 + args 逐位）。 */
function ruleMatches(rule: BashRule, tokens: readonly string[]): boolean {
  if (tokens[0] !== rule.program) return false
  const args = rule.args ?? []
  if (tokens.length < 1 + args.length) return false // 命令短于 program+args 不算命中
  for (let k = 0; k < args.length; k++) {
    const want = args[k]!
    const got = tokens[1 + k]
    if (typeof want === 'string') {
      if (got !== want) return false
    } else if (!want.includes(got ?? '')) {
      return false
    }
  }
  return true
}

/**
 * first-match：按声明顺序取第一条命中规则。tokens ok=false（歧义）→ 不命中（undefined）。
 * 返回命中规则（调用方据 action 处置）。
 */
export function matchBashRules(rules: readonly BashRule[], tokens: TokResult): BashRule | undefined {
  if (!tokens.ok) return undefined
  for (const rule of rules) {
    if (ruleMatches(rule, tokens.tokens)) return rule
  }
  return undefined
}
