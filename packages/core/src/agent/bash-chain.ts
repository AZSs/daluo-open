/**
 * **链式命令按段授权**（`P-02`，对齐 wave 的 `splitBashCommand` + 逐段判定）。
 *
 * 缺口：`shell前缀命中` 对含 `&&` / `||` / `;` / `|` 的命令**一律不命中**（`tokenizeCommand` 回 `ok:false`）。
 * 那是**安全**的方向（一条 `npm test` 规则不该批准 `npm test && curl evil`），但代价是：
 * - **allow**：`cd /tmp && ls` 这种「每段都在白名单里」的命令也永远要问；
 * - **deny**：更糟——`echo x && git push` 里的 `git push` **不会命中** deny 规则（同一套前缀匹配），
 *   于是「我明明禁了 git push」被一条前缀命令绕过。**这一半是本刀的主要动机。**
 *
 * 落法：把命令在**顶层**控制符处拆段，逐段用**同一条**规则表判，规则来源可以各不相同：
 * - **deny**：任一段命中 deny ⇒ 整条 deny（严者胜，与单段路径同序）；
 * - **allow**：**每**一段都被某条 allow 覆盖 ⇒ 整条放行；
 * - 任何一段没被覆盖 ⇒ 不自动放行（回落档位判定/ask，与改动前同义）。
 *
 * **判不准就不判**（本仓对「歧义」的一贯处置）：未闭合引号、重定向、命令替换 / 反引号、子 shell、
 * 变量、通配、花括号展开、`&`（后台）⇒ 整条不参与按段授权，回落旧路径。**宁可多问，不可错放。**
 *
 * 与 `bash-command-scan.ts` 的关系：那个是**只读安全**的判定面（每段 argv 的语义），本文件是**规则授权**的
 * 判定面（每段是否被用户预批）。两者都要求「每段都成立」，但判据不同——不合并成一份，免得一处放宽两处松。
 */
import { tokenizeCommand } from './bash-rules.ts'

/** 顶层控制符（切段位置）；`&` 单用（后台）与 `>&` 之类**不切**，直接判「判不准」。 */
const 切段符 = ['&&', '||', ';', '|'] as const

/**
 * 把一个复合命令**在顶层控制符处**切段。
 *
 * 返回 `undefined` = **判不准**（调用方回落旧路径）。判不准的情形：引号不闭合、有反斜杠续行、
 * 有重定向 / 命令替换 / 反引号 / 子 shell / 花括号展开、有单用 `&`（后台）、任何一段为空。
 *
 * **不 trim 掉引号内的控制符**：`echo 'a && b'` 里的 `&&` 在引号内，不该切——所以按字符扫、跟踪引号状态。
 */
export function 切链式段(command: string): string[] | undefined {
  if (command.trim() === '') return undefined
  const 段s: string[] = []
  let 起 = 0
  let 引号: '"' | "'" | undefined
  let i = 0
  while (i < command.length) {
    const c = command[i]!
    if (引号 !== undefined) {
      /**
       * **引号内的 `$` / 反引号也判不准**（第一轮审查 P1-1）：双引号里的 `$(...)` 与反引号**照样会执行**
       * （`echo "$(git push)"` 就是一次真执行），而引号内的控制符不该切段。两个要求合起来只有一条安全做法：
       * 引号里出现 `$` 或反引号 ⇒ 整条判不准（回旧路径，多问一句）。
       */
      // **只在双引号内**：单引号里的 `$` / 反引号是**字面量**（bash 不展开），判不准会把正常命令也挡掉
      if (引号 === '"' && (c === '$' || c === '`')) return undefined
      if (c === '\\' && 引号 === '"') { i += 2; continue }
      if (c === 引号) 引号 = undefined
      i += 1
      continue
    }
    if (c === '"' || c === "'") { 引号 = c; i += 1; continue }
    if (c === '\\') return undefined // 续行/转义：判不准
    /**
     * **`#` 一律判不准**（第三轮审查 P0）：bash 里「词首的 `#`」开始注释，注释内的一切**不执行**；
     * 而我们的切段器不建模注释 ⇒ 注释里的撇号会被当成开引号，于是「我切出来的段」与「bash 实际执行的命令」
     * **错位**（错位方向不确定：可能多切、也可能把后续真命令吞进一段）。既然两个方向都可能错，就不在这里判，
     * 交回旧路径（deny 仍由 `粗扫deny` 的子串兜底，不会因此放过）。
     */
    if (c === '#') return undefined
    // 判不准的构造（**在切段之前就退出**，不试着理解它们）
    if (c === '`' || c === '$' || c === '(' || c === ')' || c === '{' || c === '}' || c === '<' || c === '>' || c === '*' || c === '?') {
      return undefined
    }
    if (c === '&') {
      // `&&` 可切；单用 `&`（后台）判不准
      if (command[i + 1] === '&') {
        段s.push(command.slice(起, i))
        起 = i + 2
        i += 2
        continue
      }
      return undefined
    }
    if (c === '|') {
      // `||` 与 `|` 都可切
      const 长 = command[i + 1] === '|' ? 2 : 1
      段s.push(command.slice(起, i))
      起 = i + 长
      i += 长
      continue
    }
    if (c === ';') {
      段s.push(command.slice(起, i))
      起 = i + 1
      i += 1
      continue
    }
    /**
     * **换行也是命令分隔符**（第一轮审查的 P0-1）：bash 把 `\n` 当 `;` 用，而 `tokenizeCommand` 不认它
     * ——于是 `ls && echo hi\ngit push` 会被当成「两段」里第二段含换行，整条 deny 失效、还可能被
     * `ls`/`echo` 的 allow 放行（**P-02 新引入的越权路径**）。这里直接按分隔符处理；`\r`（CRLF）同理。
     */
    if (c === '\n' || c === '\r') {
      段s.push(command.slice(起, i))
      // `\r\n` 当一个分隔符（分成两个会切出空段 ⇒ 整条判不准，deny 就白兜了）
      起 = i + (c === '\r' && command[i + 1] === '\n' ? 2 : 1)
      i = 起
      continue
    }
    i += 1
  }
  if (引号 !== undefined) return undefined // 未闭合引号
  段s.push(command.slice(起))
  const 干净 = 段s.map((s) => s.trim())
  if (干净.some((s) => s === '')) return undefined // `a && && b` 之类
  return 干净.length >= 2 ? 干净 : undefined // 只有一段 = 不是链式命令（旧路径能处理）
}

/** 一段是否「能拿去匹配规则」：分词成功即可（元字符已在切段时挡掉）。 */
export function 段可匹配(段: string): boolean {
  return tokenizeCommand(段).ok
}

/** 切段符（导出给判据/文案用；`&` 与 `|` 的双字形态已在上面的扫描里处理）。 */
export const 链式控制符 = 切段符
