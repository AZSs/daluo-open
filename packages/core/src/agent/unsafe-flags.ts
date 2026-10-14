/**
 * **参数级永久排除**（`G2-21`，`spec/policy.md` 演进节）。
 *
 * **缺陷对象**：本仓的只读白名单是**程序级**的（`SAFE_READONLY_PROGRAMS = {cat, ls, pwd, echo, head,
 * tail, wc, grep, rg}`）—— 而「程序只读」**不等于**「这一串 argv 只读」。最刺眼的一例：
 * `rg --pre 'sh -c …' PATTERN .` 里 `--pre` 的取值是**一条会被执行的外部命令**，
 * 而分词器看到的只是一段**带引号的字面量**（不是「动态词」）⇒ 整条命令「干净」，程序又在白名单里
 * ⇒ **被自动放行**。结论：白名单需要一个**参数级**的排除面。
 *
 * **为什么按「取值形态」建模**（照上游 ZCode 的形状，而不是抄一张「危险 flag 黑名单」）：
 * 「这个名字是不是 flag」与「它后面还要不要吃掉一个 token」是**两件事** —— 后者决定分析器怎么继续走。
 * 本表只声明**这一件事**（`取值: '无' | '有'`）与**为什么危险**；怎么跳值由调用方按这张表走。
 *
 * **口径三条**：
 * 1. **命中即「不自动放行」**（落到既有的 ask/档位判定），**不是** deny —— 这些参数在别的用途下可能
 *    完全正常（`tail -f` 是排障常用），问题只是「**不该被当成只读安全命令悄悄放行**」。
 * 2. **`--` 之后全是操作数**：`rg -- --pre` 里的 `--pre` 是**搜索词**，不是旗标（尊重双横线）。
 * 3. **短旗标簇要逐字符看**：`tail -nf 10` 里的 `f` 藏在簇里，按整串比会漏。
 */

export interface 危险参数 {
  /** 旗标名（含前导横线；长旗标写 `--x`，短旗标写 `-x`）。 */
  旗标: string
  /** 它后面要不要吃掉一个取值（决定分析器怎么继续走；本表只声明这件事）。 */
  取值: '无' | '有'
  原因: string
}

/** 程序 → 危险参数。**每个条目都要写得清「为什么它不是只读」**（否则下一个人只会把它删掉）。 */
export const 危险参数表: Readonly<Record<string, readonly 危险参数[]>> = {
  rg: [
    {
      旗标: '--pre',
      取值: '有',
      原因: '取值是**一条会被执行的外部命令**（ripgrep 对每个文件跑它）——这一串 argv 不再是只读的',
    },
  ],
  tail: [
    { 旗标: '-f', 取值: '无', 原因: '跟着文件长跑**不会返回**（不是安全问题，是「不该被当成安全命令自动放行」）' },
    { 旗标: '-F', 取值: '无', 原因: '同上（`--follow=name --retry`）' },
    { 旗标: '--follow', 取值: '无', 原因: '同上（长跑不返回）' },
  ],
}

/** 某一个程序的危险参数（没有则空数组）。 */
export function 危险参数Of(program: string | undefined): readonly 危险参数[] {
  return program === undefined ? [] : (危险参数表[program] ?? [])
}

/**
 * 这一层 argv 命中了哪个危险参数（没有 ⇒ `undefined`）。
 *
 * 遍历规则：跳过 `argv[0]`（程序名）；遇到 `--` **停止**（其后是操作数）；长旗标认 `--x=v` 形式；
 * 短旗标把 `-abc` 逐字符看（`-nf` 里的 `f` 也要抓）。
 */
export function 命中危险参数(program: string | undefined, argv: readonly string[]): 危险参数 | undefined {
  const 表 = 危险参数Of(program)
  if (表.length === 0) return undefined
  for (let i = 1; i < argv.length; i += 1) {
    const t = argv[i]!
    if (t === '--') return undefined // 其后全是操作数（`rg -- --pre` 的 `--pre` 是搜索词）
    for (const p of 表) {
      if (p.旗标.startsWith('--')) {
        if (t === p.旗标 || t.startsWith(`${p.旗标}=`)) return p
      } else if (t === p.旗标) {
        return p
      } else if (t.startsWith('-') && !t.startsWith('--') && t.length > 2 && t.slice(1).includes(p.旗标.slice(1))) {
        return p // 短旗标簇：`-nf` 里的 `f`
      }
    }
  }
  return undefined
}
