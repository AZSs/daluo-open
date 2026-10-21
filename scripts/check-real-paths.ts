/**
 * 「关键技术域 ⟺ 真跑测试」闸（`TODO.md` 的 `P1-79`，登记表在 `scripts/real-path-registry.ts`）。
 *
 * 为什么存在：本仓的测试数在涨，但**没有任何东西**保证「每个关键域至少有一条真跑」
 * —— 一个域可以有一百条单测而全部把外部实体 mock 掉，那种覆盖在真实世界变脸时
 * （真端点限流、真 bwrap 退出码变、真 pty 不吐帧）一条都不会红。已经有过实例：
 * guardian 曾只有单测，`G10-22` 补的 `guardian-loop.test.ts` 注释里就写着
 * 「没有任何判据证明它在真装配、真 dispatch、真工具上真的拦得住」。
 *
 * 本闸**不假装能证明覆盖率高**（那要靠人读测试），它只把三件事变成可机械复核的事实：
 *   · 关键域闭集里的**每个域都表过态**（要么真跑证据，要么承认只能 mock 并写清触发条件）；
 *   · 每条证据的**文件真的在**（指针不指向虚空）；
 *   · 该文件里**真的出现了真跑信号**（`bwrap` / `node-pty` / `node:sqlite` / `mkdtemp` …）
 *     —— 挡住「登记了一个纯 mock 文件冒充真跑」。
 *
 * 形态照同族的 `check-blind-spots.ts` 写，不发明新形态：
 *   · 判定做成**导出的纯函数**，判据直接调它；
 *   · **内建自检**：每种违规样本必须红、合法样本必须不红，任一不过即 `exit 2`；
 *   · **扫描面塌陷当闸门失效**（`exit 2`）—— 空表上的「零违规」是真命题，不是检查通过；
 *   · 只在**被直接执行**时跑闸。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 形态闭集, 域们, 域闭集, type 域记载 } from './real-path-registry.ts'

/** 受检面下限：闭集 10 个域，一条都不能少（塌陷即闸门失效）。 */
export const MIN_域数 = 10

export interface 违规 {
  kind:
    | 'unknown-domain'
    | 'duplicate-domain'
    | 'uncovered-domain'
    | 'missing-evidence'
    | 'no-signal'
    | 'empty-claim'
    | 'mismatched-gap'
  detail: string
}

/**
 * 判定（纯函数）：`表` = 登记条目，`读文件` 注入（自检时不碰磁盘）。
 * `读文件` 返回 `undefined` 表示文件不存在。
 */
export function 判定(
  表: readonly 域记载[],
  读文件: (仓根相对路径: string) => string | undefined = (p) => {
    const 全 = join(process.cwd(), p)
    return existsSync(全) ? readFileSync(全, 'utf8') : undefined
  },
): 违规[] {
  const 出: 违规[] = []

  // R1/R2：域必须在闭集里，且不许重复登记（一个域只留最强的一条证据）
  const 见过 = new Set<string>()
  for (const e of 表) {
    if (!(域闭集 as readonly string[]).includes(e.域)) {
      出.push({ kind: 'unknown-domain', detail: `${e.域}：不在域闭集 [${域闭集.join(' / ')}] 里 —— 加域要同时改域闭集与登记表` })
      continue
    }
    if (见过.has(e.域)) 出.push({ kind: 'duplicate-domain', detail: `${e.域}：重复登记 —— 一个域只留最强的那条证据` })
    见过.add(e.域)
  }

  // R3：闭集里的每个域都必须表过态（双向穷尽：不表态本身就是一种隐瞒）
  for (const d of 域闭集) {
    if (!见过.has(d)) {
      出.push({ kind: 'uncovered-domain', detail: `${d}：这个关键域没有表态 —— 要么给它一条真跑证据，要么在登记表里承认「只能mock」并写清触发条件` })
    }
  }

  for (const e of 表) {
    // R6：不许空表态
    if (!(形态闭集 as readonly string[]).includes(e.形态)) {
      出.push({ kind: 'empty-claim', detail: `${e.域}：形态「${String(e.形态)}」不在闭集 [${形态闭集.join(' / ')}] 里` })
    }
    if (e.真跑什么.trim() === '') {
      出.push({ kind: 'empty-claim', detail: `${e.域}：真跑什么 不许为空 —— 没写清「真跑了什么」的登记等于没登记` })
    }
    if (e.信号.length === 0 || e.信号.some((s) => s.trim() === '')) {
      出.push({ kind: 'empty-claim', detail: `${e.域}：信号 不许为空 —— 没有信号的证据只能证明「文件在」，证明不了「它真跑」` })
    }
    // R7：缺口说明只属于「只能mock」；其余形态填了说明它自己也没把握
    if (e.形态 === '只能mock' && (e.缺口 === undefined || e.缺口.挡住的.trim() === '' || e.缺口.触发条件.trim() === '')) {
      出.push({ kind: 'mismatched-gap', detail: `${e.域}：承认「只能mock」就必须写 挡住的 + 触发条件（否则等于没表态）` })
    }
    if (e.形态 !== '只能mock' && e.缺口 !== undefined) {
      出.push({ kind: 'mismatched-gap', detail: `${e.域}：形态是「${e.形态}」却填了 缺口 —— 要么删掉缺口，要么老实改成「只能mock」` })
    }

    // R4/R5：证据文件真的在，且里面真的出现了真跑信号
    const 正文 = 读文件(e.证据)
    if (正文 === undefined) {
      出.push({ kind: 'missing-evidence', detail: `${e.域}：证据文件不存在：${e.证据}` })
      continue
    }
    if (!e.信号.some((s) => 正文.includes(s))) {
      出.push({
        kind: 'no-signal',
        detail: `${e.域}：${e.证据} 里找不到任何真跑信号（[${e.信号.join(' / ')}]）—— 这个文件可能是纯 mock 的，换一个真跑的或改成「只能mock」`,
      })
    }
  }

  return 出
}

/** 内建自检：每种违规必须红、合法样本必须不红（任一不过 ⇒ 闸门自身失效）。 */
export function selfTest(): string | undefined {
  /** 假文件系统：只有一张 `a.test.ts`，正文里带一个真跑信号。 */
  const 假文件 = (p: string): string | undefined => (p === 'packages/core/test/a.test.ts' ? "require('node-pty')\n" : undefined)
  const 全表: 域记载[] = 域闭集.map((域) => ({
    域,
    形态: '真跑',
    证据: 'packages/core/test/a.test.ts',
    信号: ['node-pty'],
    真跑什么: 'x',
  }))
  const 找 = (vs: 违规[], k: 违规['kind']): boolean => vs.some((v) => v.kind === k)

  if (判定(全表, 假文件).length !== 0) return '自检失败：合法样本被误报 —— 闸会挡住合法提交'

  if (!找(判定([...全表, { ...全表[0]!, 域: '不存在的域' as never }], 假文件), 'unknown-domain')) {
    return '自检失败：闭集外的域没被判违规 —— 闸门已失效'
  }
  if (!找(判定([...全表, 全表[0]!], 假文件), 'duplicate-domain')) {
    return '自检失败：重复登记没被判违规 —— 闸门已失效'
  }
  if (!找(判定(全表.slice(1), 假文件), 'uncovered-domain')) {
    return '自检失败：没表态的域没被判违规 —— 闸门已失效'
  }
  if (!找(判定([{ ...全表[0]!, 证据: 'packages/core/test/没有这个文件.test.ts' }, ...全表.slice(1)], 假文件), 'missing-evidence')) {
    return '自检失败：不存在的证据文件没被判违规 —— 闸门已失效'
  }
  if (!找(判定([{ ...全表[0]!, 信号: ['bwrap'] }, ...全表.slice(1)], 假文件), 'no-signal')) {
    return '自检失败：纯 mock 文件冒充真跑没被判违规 —— 闸门已失效'
  }
  if (!找(判定([{ ...全表[0]!, 真跑什么: '   ' }, ...全表.slice(1)], 假文件), 'empty-claim')) {
    return '自检失败：空表态没被判违规 —— 闸门已失效'
  }
  if (!找(判定([{ ...全表[0]!, 形态: '只能mock' }, ...全表.slice(1)], 假文件), 'mismatched-gap')) {
    return '自检失败：「只能mock」不写缺口没被判违规 —— 闸门已失效'
  }
  if (!找(判定([{ ...全表[0]!, 缺口: { 挡住的: 'a', 触发条件: 'b' } }, ...全表.slice(1)], 假文件), 'mismatched-gap')) {
    return '自检失败：真跑形态却填缺口没被判违规 —— 闸门已失效'
  }
  return undefined
}

async function main(): Promise<void> {
  const 自检错 = selfTest()
  if (自检错 !== undefined) {
    console.error(`✗ 闸门失效：${自检错}`)
    process.exit(2)
  }

  if (域闭集.length < MIN_域数 || 域们.length < MIN_域数) {
    console.error(
      `✗ 闸门失效：闭集 ${域闭集.length} 个域 / 登记 ${域们.length} 条（下限 ${MIN_域数}）`
        + '—— 空表上的「双向穷尽」是真命题，不是检查通过。',
    )
    process.exit(2)
  }

  const 全部 = 判定(域们)
  if (全部.length > 0) {
    console.error(`✗ 关键技术域真跑闸失败：${全部.length} 处\n`)
    for (const v of 全部) console.error(`  [${v.kind}]  ${v.detail}`)
    console.error('\n处理：真跑证据 → 在 scripts/real-path-registry.ts 登记（文件 + 信号 + 真跑什么）；确实只能 mock → 改形态并写清挡住什么 / 触发条件。')
    process.exit(1)
  }

  const 分布 = 形态闭集.map((m) => `${m} ${域们.filter((e) => e.形态 === m).length}`).join(' / ')
  console.log(
    `✓ 关键技术域真跑闸通过：${域闭集.length} 个域全部表态（${分布}）；`
      + `${new Set(域们.map((e) => e.证据)).size} 份证据文件、信号逐一核实。`,
  )
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
