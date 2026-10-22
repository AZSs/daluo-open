/**
 * `/permissions` 的**纯文本面**（刀69 + `P1-08`）：`权限总览`（不带参数时那张表）与 `遮蔽提示`（起手一句）。
 *
 * 为什么从 `panels.ts` 拆出来：那个文件是**面板动作接线**（异步 IO + 面板状态 + 回执），
 * 已经贴着 800 行红线；而这两个函数是**纯函数**（给数据、回字符串），与「开面板/采纳/回执」没有关系。
 * 拆开的收益不只是行数：摆什么能单独判，不必起 pty（`tui-permissions.test.ts` 判的就是这一层）。
 *
 * 与 `../read-roots.ts` 同一分工（那里放 `/allow-dir` 的文本面）。
 */
import { 自证概览, 规则描述, type AuthorizationRow, type PermissionRule, type 规则自证, type 遮蔽 } from '@daluo/core/internal'

/**
 * `/permissions` 不带参数时那张总览（刀69）——抽成纯函数：**摆什么**能单独判，不必起 pty。
 *
 * 分两组，因为两者的**寿命**不同（一处跨会话、一处重启即消失），混成一张表用户就没法判断
 * 「我现在删掉的这条，明天还在不在」。空态也要说清「没有额外放行」——一片空白看起来像没查到。
 *
 * `自证`（`P1-04`）与 `规则` **同序**（下标对得上）：只给**写了 `examples` 的规则**附注
 * ——「总是允许」写出来的那类规则永远没有样例，逐条印「无自证」会把真正有信息的那几行埋掉。
 */
export function 权限总览(
  规则: readonly PermissionRule[],
  授予: readonly AuthorizationRow[],
  自证: readonly 规则自证[] = [],
  遮蔽: readonly 遮蔽[] = [],
): string {
  if (规则.length === 0 && 授予.length === 0) {
    return [
      '权限：除工作目录与当前档位之外，没有任何额外放行（既没有规则，也没有会话授予）。',
      '加一条：确认条上选「总是允许（写进设置）」（写进 permission.rules）；撤一条：/permissions rm <序号>。',
    ].join('\n')
  }
  const 段: string[] = [`权限：设置里 ${规则.length} 条规则，本会话 ${授予.length} 项授予（这些就是「不被再问」的东西）`, '']
  if (规则.length > 0) {
    段.push('跨会话（设置 `permission.rules`；删一条：/permissions rm <序号>）：')
    规则.forEach((r, i) => {
      const 证 = 自证[i]
      段.push(`  ${i + 1}. ${规则描述(r)}${r.examples === undefined || 证 === undefined ? '' : ` · ${自证概览(证)}`}`)
    })
    const 失败 = 自证.filter((p) => p.results.some((x) => x.应当命中 !== x.实际命中))
    if (失败.length > 0) {
      段.push('', `⚠ ${失败.length} 条规则自证失败（样例说明的行为与规则实际行为不符：要么规则写宽了，要么样例写错了）`)
    }
    /**
     * 规则遮蔽（`P1-08`）：一条一条摆出来，**带序号**——用户照着 `rm <序号>` 就能删掉那条死的。
     * 只有这句话能回答「我明明写了 allow 为什么还问」，而此前屏上任何地方都不说。
     */
    if (遮蔽.length > 0) {
      段.push('', `⚠ ${遮蔽.length} 条规则被别的规则覆盖（这不是报错，是「你写的那条没在起作用」）：`)
      for (const m of 遮蔽) 段.push(`  #${m.序号} ${规则描述(m.rule)}：${m.说明}`)
    }
  } else {
    段.push('跨会话：没有规则（确认条上选「总是允许（写进设置）」会往这里加）')
  }
  段.push('')
  if (授予.length > 0) {
    段.push('本会话（重启即消失；撤销：/permissions revoke <工具名>）：')
    for (const r of 授予) {
      const 工具 = r.target.kind === 'tool' ? r.target.name : r.description
      段.push(`  · ${工具}（${r.at === undefined ? '时刻未记' : r.at.slice(11, 19)} 批的）`)
    }
  } else {
    段.push('本会话：没有授予（确认条上选「本会话总是允许」会加到这里）')
  }
  段.push('', '可读根另有 /allow-dir 单列（那是「能读哪里」，不是「什么不问」）。')
  return 段.join('\n')
}

/**
 * 起手那句「你的规则没在起作用」（`P1-08`）。只在**有整个被覆盖的规则**时说，且不给长清单：
 * 起手不是面板，一句话 + 指路就够（面板里逐条带序号，能直接 `rm`）。
 *
 * 只报完全遮蔽、不报部分遮蔽：后者是「这个工具没全免问」，属于打开面板才关心的事；
 * 每次启动都拦一句会让这句提醒本身变成噪音（噪音的代价是下一次真出问题时没人看）。
 */
export function 遮蔽提示(遮蔽: readonly 遮蔽[]): string | undefined {
  const 完全 = 遮蔽.filter((m) => m.完全)
  if (完全.length === 0) return undefined
  const 首 = 完全[0]!
  const 余 = 完全.length > 1 ? `（还有 ${完全.length - 1} 条）` : ''
  return `权限规则里有 ${完全.length} 条永远不会生效：${规则描述(首.rule)} ${首.说明}${余}`
    + ` —— 详情与删除：/permissions`
}
