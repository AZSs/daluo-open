/**
 * 主题接缝（spec/web-ui.md 决策 4）：**装一个主题不用改代码** —— 用户放一个
 * `~/.config/daluo/theme.css`，server 读它、把它注入页面。
 *
 * **安全边界（这条是实现要点，不是注释）**：只接受**形如 `--token: value` 的声明**，
 * 其余一律丢弃。为什么必须这么严：注入的是 `<style>`（在 HTML 文本里），
 * 若允许任意 CSS/文本，一个 `--x: </style><script>…` 就能**跳出 style 标签执行脚本**。
 * 故：名字必须 `^--[a-z0-9-]+$`；值不得含 `<` `>`（含则丢）；`@import`/选择器/花括号全部丢。
 *
 * 与 dsh 的关系（如实记）：dsh 的 `ui-theme` 是**客户端插件**（`register(definition)` 注册表 +
 * Slot 注入设置行 + 设置命名空间持久化，`ui-theme/src/client/index.ts:49-67,275-278` ）；
 * 我们只借「主题=一张 token 表 + 可注册/覆盖」这一半，**不**引入客户端插件体系
 * （`spec/web-desktop.md` 的「最低优先级」第 1 条 / `CLAUDE.md:3`）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 只认合法 token 名（防注入的第一道）。 */
const TOKEN_NAME = /^--[a-z0-9-]+$/
/** 值里出现这些字符一律丢弃（防跳出 `<style>` 的第二道）。 */
const FORBIDDEN_VALUE = /[<>"\\]/u

export interface ParsedTheme {
  /** 可安全注入的声明（保持原顺序）。 */
  declarations: { name: string; value: string }[]
  /** 被丢弃的声明——**带原文片段**，便于用户看见自己写错了什么（不静默）。 */
  dropped: string[]
}

/** 解析主题文件：只留 `--token: value;`，其余丢弃并记录。 */
export function parseTheme(css: string): ParsedTheme {
  const declarations: { name: string; value: string }[] = []
  const dropped: string[] = []
  let buffer = ''
  for (const ch of css) {
    if (ch === ';' || ch === '\n') {
      const raw = buffer.trim()
      buffer = ''
      if (raw === '' || raw.startsWith('/*') || raw.startsWith('//')) continue
      const idx = raw.indexOf(':')
      const name = idx === -1 ? '' : raw.slice(0, idx).trim()
      const value = idx === -1 ? '' : raw.slice(idx + 1).trim()
      if (idx === -1 || !TOKEN_NAME.test(name) || value === '' || FORBIDDEN_VALUE.test(value)) {
        dropped.push(raw.slice(0, 60)) // 只留片段：不把整份文件回显进日志
        continue
      }
      declarations.push({ name, value })
    } else {
      buffer += ch
    }
  }
  const tail = buffer.trim()
  if (tail !== '' && !tail.startsWith('/*')) {
    const idx = tail.indexOf(':')
    const name = idx === -1 ? '' : tail.slice(0, idx).trim()
    const value = idx === -1 ? '' : tail.slice(idx + 1).trim()
    if (idx === -1 || !TOKEN_NAME.test(name) || value === '' || FORBIDDEN_VALUE.test(value)) dropped.push(tail.slice(0, 60))
    else declarations.push({ name, value })
  }
  return { declarations, dropped }
}

/** 主题文件路径（与其它用户级状态同处：`~/.config/daluo/`）。 */
export function themeFileOf(home: string): string {
  return join(home, '.config', 'daluo', 'theme.css')
}

/**
 * 渲染成注入用的 `<style>`（声明走的是**我们生成的**外壳，值是**已过滤**的 token 值）。
 * 文件不存在 → 空串（页面用自带默认主题，零影响）。
 */
export function themeStyleTag(home: string): { css: string; dropped: string[] } {
  const file = themeFileOf(home)
  if (!existsSync(file)) return { css: '', dropped: [] }
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { css: '', dropped: [] } // 读不到 = 没有主题（fail-soft：主题是可选能力，不该拦住页面）
  }
  const parsed = parseTheme(text)
  if (parsed.declarations.length === 0) return { css: '', dropped: parsed.dropped }
  const body = parsed.declarations.map((d) => `${d.name}: ${d.value};`).join(' ')
  return { css: `:root[data-theme]{ ${body} }`, dropped: parsed.dropped }
}
