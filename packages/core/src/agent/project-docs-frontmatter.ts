/**
 * rules 文件的 frontmatter 解析（`spec/project-docs.md` 决策 9）。
 *
 * 为什么单列：启动加载器（`project-docs.ts`）要据此**跳过条件规则**（它们只该在触碰路径时
 * 由 `project-docs-conditional.ts` 注入），条件通道也要用它。放在任一方都会造成循环 import。
 */
export function parseRuleFrontmatter(raw: string): { globs: string[]; body: string } | undefined {
  const text = raw.replaceAll('\r\n', '\n')
  if (!text.startsWith('---\n')) return undefined
  const end = text.indexOf('\n---', 4)
  if (end < 0) return undefined
  const head = text.slice(4, end)
  const afterFrame = text.indexOf('\n', end + 1)
  const body = afterFrame < 0 ? '' : text.slice(afterFrame + 1)

  const globs: string[] = []
  let collecting = false
  for (const line of head.split('\n')) {
    const inline = /^paths\s*:\s*(.*)$/.exec(line)
    if (inline !== null) {
      const value = inline[1]!.trim()
      if (value.startsWith('[')) {
        for (const item of value.replace(/^\[|\]$/g, '').split(',')) {
          const v = item.trim().replace(/^['"]|['"]$/g, '')
          if (v !== '') globs.push(v)
        }
        collecting = false
      } else if (value === '') {
        collecting = true
      } else {
        globs.push(value.replace(/^['"]|['"]$/g, ''))
        collecting = false
      }
      continue
    }
    if (collecting) {
      const item = /^\s*-\s+(.*)$/.exec(line)
      if (item !== null) {
        const v = item[1]!.trim().replace(/^['"]|['"]$/g, '')
        if (v !== '') globs.push(v)
        continue
      }
      if (/^\S/.test(line)) collecting = false
    }
  }
  return globs.length > 0 ? { globs, body } : undefined
}
