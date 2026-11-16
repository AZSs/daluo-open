# mcp-server 的演进记录（2026-11 从 `spec/mcp-server.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。
## 演进：stdin 里的合法 JSON 标量 + 末行无换行（2026-11-16，issue #34 / #35）

**#34**：`for await (const chunk of input)` 循环里 `JSON.parse` 成功后直接取 `parsed.method`。
客户端发一行合法 JSON `null` 时 `parsed` 上解引用即 `TypeError`：进程**不退出**（挂住）、stdout 空、
后续合法 `initialize` 拿不到任何响应。同循环里坏 JSON 回 `-32700`、数组由 `handleMcpMessage` 回
`-32600`——缺的只是「null / 非对象」这一种。

**#35**：循环只处理带 `\n` 的完整行，EOF 后 `buffer` 里剩下的**最后一行**（没有结尾换行）既不解析
也不报错，随进程退出被静默丢弃：一条合法 `initialize` 就这样消失（`有换行 → 有 result`、
`无换行 EOF → stdout 空、exit 0`）。

- 修法：把「处理一行」抽成 `处理行(raw)`（行内循环与 EOF 后的最后一行**走同一份**），两侧都取
  安全值：非对象 ⇒ `method` 视为 undefined，交给 `handleMcpMessage` 统一回 `-32600`；循环结束后
  `await 处理行(buffer)` flush 残余。
- 判据：`core/test/mcp/protocol-boundaries.test.ts` 两条——①`null` / `123` / `"str"` / 数组 / 坏 JSON
  各回一条 error、服务不死、随后 `initialize` 仍兑现；②不带结尾换行的 `initialize` 必须兑现，
  末行非法 JSON 也走同一路径回 `-32700`。变异（去掉非对象守卫 + 去掉 EOF flush）→ 3 条红。
