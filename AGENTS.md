<!-- codemap:start -->
## Codemap MCP

**[Important!!!] Whether in the parent agent or in a subagent, always use codemap MCP tools instead of Grep/Read tools. Only fall back to Grep/Read when codemap is unavailable.**

### Tools

| Tool | Use case |
|------|----------|
| `search_code` | Fuzzy keyword or concept search (FTS + vector). For exact name lookup, use find_symbol. |
| `find_symbol` | Exact/prefix/suffix name lookup. Use when you know the symbol name. |
| `get_symbol_detail` | Get a symbol's location, signature, docs, and body. |
| `get_call_chain` | Trace upstream callers and/or downstream callees. |
| `get_type_hierarchy` | Class/interface parent and child hierarchy. |
| `get_dependencies` | Find all symbols that reference a given symbol. |
| `get_graph_stats` | Graph statistics: file/symbol/edge counts. |
| `search_knowledge` | Business rules and architecture docs from codeindex. |
| `query_cypher` | Count/aggregate structural queries: "how many functions in X?", "which class has most methods?", duplicate names, cross-cutting analysis. |


**Name resolution:** Pass `symbol_name` — simple name (`parse_config`) or qualified (`ClassName.method`). No module prefix needed. `ClassName:method` (Lua) and `ClassName::method` (C++/Rust) forms resolve automatically. **Symbol ID:** `filepath:kind:scopedName` (e.g. `player.py:method:Player.attack`, `models.py:class:Outer.Inner`)

**Slash commands:** `/codemap-exploring`, `/codemap-debugging`, `/codemap-impact-analysis`

### Rules

- **After `get_symbol_detail`: edit immediately.** Do NOT re-Read the same file.
- **Use `search_code` first**, not broad `find_symbol` prefix queries.
- **Use batch queries:** `search_code({matches: ["A", "B"]})`, `find_symbol({symbol_name: ["X", "Y"]})`.
- **For obvious single-file bugs: skip codemap.** Error → Read → Edit.
- **Counting or aggregation questions** (how many, which has most, rank by): use `query_cypher`, NOT read/grep.
- **If a subagent is needed, use `general`, not `explore`** (`explore` does not support MCP and cannot call codemap tools).

<!-- codemap:end -->

## 代码组织（拆文件）

- **按职责拆，不按行数拆。** 拆文件的唯一理由是职责边界（单一职责 / 变更方向 / 复用边界），行数超标只是「该看一眼」的信号，不是「该动手」的指令。
- **先诊断行数去哪了**：是重复（→ 消重）、是巨型 switch/if（→ 表驱动/策略/多态）、是上帝类（→ 拆文件）、还是纯数据/纯声明/测试（→ 别碰）。前两种靠重构，第三种才拆文件。
- **反例（别为拆而拆）**：长但内聚的领域服务（如 `team/src/service.ts`）、纯编排层（如 `desktop/src/main.ts`）、纯声明（如 `core/src/session/event/schema.ts`）、集成测试，都不该硬拆。
- 体积上限由 `spec/source-budget.md` 的棘轮管（红线 2000），它**报超线≠该拆**；职责不清才该拆，哪怕只有 200 行。
- 完整判据与正反例见 `CLAUDE.md` 的「代码组织」一节。
