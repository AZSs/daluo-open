# external-import 的演进记录（2026-11 从 `spec/external-import.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。
## 演进：源里的合法 JSON null 行按 `unknown-entry` 记账（2026-11-16，issue #31）

`parseClaudeSession` / `parseCodexSession` 对 `JSON.parse` 后的值直接取字段（`o['sessionId']` /
`o['type']`），**没有判「是不是对象」**。源文件里出现合法 JSON 标量 `null` 时抛裸 `TypeError`——
Claude 分支报 `Cannot read properties of null (reading 'sessionId')`，Codex 分支报 `(reading 'type')`。
同一文件里 `[]` / `123` 这类行本来就走 `unknown-entry` 计数跳过，只有 `null` 会炸：因为
`JSON.parse` 成功被当成了「能当对象取字段」。

- 修法：两个分支各加一道相同的守卫——`typeof o !== 'object' || o === null || Array.isArray(o)`
  ⇒ `tally.add('unknown-entry')` 并 `continue`，与既有计数口径一致（不多一类失败码）。
- 判据：`core/test/mcp/protocol-boundaries.test.ts` 里「外部会话导入：源里出现合法 JSON null 行
  （issue #31）」三条——Claude 分支混合源照常导入、Claude 源只有 `null` ⇒ 报「没有可导入的条目」
  而不是 TypeError、Codex 分支同形状。
