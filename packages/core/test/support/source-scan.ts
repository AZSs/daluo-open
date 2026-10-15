/**
 * 测试层结构门的**共享扫描原语**（`spec/architecture-guard.md` 的红线守卫）。
 *
 * **为什么要共享**：`去注释` 此前在 `corruption-policy.test.ts` 与 `storage/side-channel.test.ts` 里
 * **各写一份**——两份逐字节相同、只差局部变量名。这正是本批要收敛的「同一事实不许两处」，
 * 所以它落成一份，三个结构门共用。
 *
 * **口径**（与两份原实现逐字一致）：整行注释（`//` / `*` / `/*` 起头）跳过；行尾注释剥掉，
 * 但**不剥** `http://` 这类「冒号紧挨在斜杠前」的行 ⇒ 判据是 `行[位 - 1] !== ':'`。
 *
 * **边界（如实记）**：它**不是**解析器 —— 模板字面量或正则里的 `//` 会被误当注释。
 * 本仓受检面里没有这种写法；新增受检文件若带这种写法，先把扫描面收窄，别放宽本函数。
 */
export function 去注释(源: string): string {
  return 源
    .split('\n')
    .map((行) => {
      const 首 = 行.trimStart()
      if (首.startsWith('//') || 首.startsWith('*') || 首.startsWith('/*')) return ''
      const 位 = 行.indexOf('//')
      if (位 >= 0 && 行[位 - 1] !== ':') return 行.slice(0, 位)
      return 行
    })
    .join('\n')
}
