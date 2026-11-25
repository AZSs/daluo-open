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
  /**
   * **参数集合**判据（与 `args` 的位置语义互补，issue #49）：每组是一个选项集合，argv 里**任一** token
   * 命中组内任一项即该组满足；**所有组都满足**才命中规则。
   *
   * 为什么需要：`rm -rf` 的硬拒不接受「选项位置/写法」变体（`rm -r -f`、`rm -Rf`、
   * `rm --recursive --force`、`rm --no-preserve-root -rf`）——`args` 逐位比 `tokens[1]`，
   * 换一种排法就绕过。判据应当是「递归选项出现过 **且** 强制选项出现过」，与位置无关。
   * 短选项簇会先展开再比（`-Rf` 同时满足 `-R` 与 `-f`）；长选项照常精确匹配。
   */
  参数集合?: readonly (readonly string[])[]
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

import { 解码ANSI_C } from './bash-escape.ts'

/** 触发保守不分词的 shell 元字符（管道/重定向/分号/后台/子串通配/命令替换等）。 */
/**
 * 触发保守不分词的 shell 元字符。
 *
 * **`\n` / `\r` 必须在内**（第一轮审查 P0-1）：bash 把换行当命令分隔符，而分词器此前不认它
 * ⇒ `ls \n git push` 能被一条 `prefix:'ls'` 的 allow 整条放行。判不准是**安全**方向（多问一句），
 * 判错是越权。
 */
const META = '|&;<>()*?`{}\n\r'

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
    // 引号起点：`'…'` / `"…"` / `$'…'`（ANSI-C）/ `$"…"`（本地化），与段内分词同一套语义（issue #73）。
    const 引号位 = c === '$' && (cmd[i + 1] === "'" || cmd[i + 1] === '"') ? i + 1 : c === "'" || c === '"' ? i : -1
    if (引号位 >= 0) {
      const q = cmd[引号位]!
      if (q === "'" && 引号位 !== i) {
        const 解 = 解码ANSI_C(cmd, i + 2)
        cur += 解.值
        i = 解.下一位置
        continue
      }
      i = 引号位 + 1
      let closed = false
      while (i < cmd.length) {
        const d = cmd[i]!
        // 双引号里 POSIX 只对 `$`/反引号/`"`/`\` 与换行转义（`"a\zb"` 仍是 `a\zb`）。
        if (q === '"' && d === '\\') {
          const e = cmd[i + 1]
          if (e === undefined) return { ok: false }
          if (e === '\n') {
            i += 2
            continue
          }
          if ('"$`\\'.includes(e)) {
            cur += e
            i += 2
            continue
          }
          cur += d
          i++
          continue
        }
        if (d === q) {
          closed = true
          i++
          break
        }
        cur += d
        i++
      }
      if (!closed) return { ok: false }
      continue
    }
    if (c === '\\') {
      i++
      if (i < cmd.length) {
        if (cmd[i] === '\n') {
          i++ // 续行：反斜杠与换行都不进 token
          continue
        }
        cur += cmd[i]!
      }
      i++
      continue
    }
    cur += c
    i++
  }
  push()
  return { ok: true, tokens }
}

/** 短选项簇展开：`-Rf` → `['-Rf', '-R', '-f']`（长选项 `--x` 与单字母 `-x` 原样）。 */
function 展开短选项(token: string): string[] {
  if (!/^-[A-Za-z]{2,}$/.test(token)) return [token]
  return [token, ...token.slice(1).split('').map((c) => `-${c}`)]
}

/**
 * 参数集合是否满足（每组至少一项出现过；组为空 = 该组恒满足）。
 *
 * `--` 之后不再解析选项（真 rm/chmod/chown 同样如此：`rm -- -rf` 删的是**名为 `-rf` 的文件**）——
 * 否则会把文件名当选项，误拒合法命令（`rm -f -- -r`、`chmod 644 -- -R`）。
 */
function 集合命中(组s: readonly (readonly string[])[], tokens: readonly string[]): boolean {
  const 边界 = tokens.indexOf('--')
  const 选项段 = 边界 === -1 ? tokens : tokens.slice(0, 边界)
  const 展开 = 选项段.flatMap(展开短选项)
  return 组s.every((组) => 组.length === 0 || 组.some((项) => 展开.includes(项)))
}

/** 单条规则是否命中 tokens（program 精确 + args 逐位 + 参数集合）。 */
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
  if (rule.参数集合 !== undefined && !集合命中(rule.参数集合, tokens.slice(1))) return false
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
