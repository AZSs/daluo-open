# session_search：跨会话检索（工具对齐批次 3）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh/sirius-base session_search（5 工具族）——daluo 收敛为单工具（`list` 已由 `daluo ls` 覆盖，检索一个工具够）。**只读派生**。

## Problem Statement

agent 需要找回之前会话里讨论过的结论/约定/代码片段（「上次那个登录测试怎么写的」），但没有跨会话检索通道。引入 session_search，扫 `cwd/.daluo/sessions/*.jsonl` 关键词检索。

## 关键决策

1. **单工具形态**（非参考项目 5 件）：参考项目 session_search/session_event_search/session_trace 等是 SQL/FTS 存储形态产物；daluo 有 `loadEvents` + fold，一个检索工具足够。
2. **只读派生（三原则① reconcile）**：`session/search.ts` 纯读 + 纯派生——不写任何日志、不建索引文件、不落缓存。命中以 `file + seq` 指回既有事件日志（真相仍在 JSONL）。写进 spec 照 result-budget 的 reconcile 体例。
3. **检索实现**：扫 `*.jsonl`（mtime 降序取 maxFiles 缺省 50）→ `loadEvents` 重放 → 抽 `message/user` content + `message/assistant` text 块（默认不含 tool/result）→ 复用 `memory.splitQueryTerms`（latin 词 + CJK bigram）+ 打分（content 整句命中 +3、term 命中 +1）→ 排序（score desc + ts tiebreak）→ top-limit（缺省 20）。
4. **容错**：单文件 `loadEvents` throw（损坏）→ 进 `skipped` 继续（同 `ls` 的 `[corrupt]` 语义），不炸整次检索。
5. **安全靠构造**：目录由工厂注入（`createSessionSearchTool(dir)`），工具 parameters 不含目录（LLM 不可传路径防任意目录扫描）；不经 policy 路径门（spec 显式声明「安全性由构造保证」）。
6. **产品装配**：`assembleTools` 加 `createSessionSearchTool(sessionsDirOf(cwd))`。

## 契约影响

无。不动 schema/fold。

## Testing 判据

关键词命中 user/assistant + CJK bigram；user 优先（整句命中加权）；损坏文件进 skipped 不抛；limit 截断；空 query/目录不存在空结果；工具目录不暴露给 LLM；renderHits 空/非空。

## Out of Scope

持久化索引（SQLite/FTS 索引文件——红线禁止）；tool/result 检索（默认不含，`includeToolResults` 未来按需）；跨项目/`$HOME` 检索（仅 cwd/.daluo/sessions）；语义/向量检索。
