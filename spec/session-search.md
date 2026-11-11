# session_search：跨会话检索（工具对齐批次 3）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh/sirius-base session_search（5 工具族）——daluo 收敛为单工具（`list` 已由 `daluo ls` 覆盖，检索一个工具够）。**只读派生**。

## Problem Statement

agent 需要找回之前会话里讨论过的结论/约定/代码片段（「上次那个登录测试怎么写的」），但没有跨会话检索通道。引入 session_search，扫 `cwd/.daluo/sessions/*.jsonl` 关键词检索。

## 关键决策

1. **单工具形态**（非参考项目 5 件）：参考项目 session_search/session_event_search/session_trace 等是 SQL/FTS 存储形态产物；daluo 有 `loadEvents` + fold，一个检索工具足够。
2. **只读派生（三原则① reconcile）**：`session/search.ts` 纯读 + 纯派生——不写任何日志，命中以 `file + seq` 指回既有事件日志（真相仍在 JSONL）。写进 spec 照 result-budget 的 reconcile 体例。
   - ⚠️ **「不建索引」是实现选择，不是红线**（前版此处误标「红线禁止」，已纠）。红线禁的是「SQLite **当真相**」，只读派生索引是允许的——判据与约束见 `spec/derived-index.md`。
   - **演进（2026-09-11，见下文「演进：派生索引」）**：已按 C1–C7 落地 FTS5 派生索引并**默认开启**（`DALUO_SEARCH_INDEX=off` 可关）。索引不可用/失败自动回落下面的纯内存扫描路径。
3. **检索实现（扫描回落路径）**：扫 `*.jsonl`（mtime 降序取 maxFiles 缺省 50）→ `loadEvents` 重放 → 抽 `message/user` content + `message/assistant` text 块（默认不含 tool/result）→ 复用 `memory.splitQueryTerms`（latin 词 + CJK bigram）+ 打分（content 整句命中 +3、term 命中 +1）→ 排序（score desc + ts tiebreak）→ top-limit（缺省 20）。
4. **容错**：单文件 `loadEvents` throw（损坏）→ 进 `skipped` 继续（同 `ls` 的 `[corrupt]` 语义），不炸整次检索。
5. **安全靠构造**：目录由工厂注入（`createSessionSearchTool(dir)`），工具 parameters 不含目录（LLM 不可传路径防任意目录扫描）；不经 policy 路径门（spec 显式声明「安全性由构造保证」）。
6. **产品装配**：`assembleTools` 加 `createSessionSearchTool(sessionsDirOf(cwd))`。

## 契约影响

无。不动 schema/fold。

## Testing 判据

关键词命中 user/assistant + CJK bigram；user 优先（整句命中加权）；损坏文件进 skipped 不抛；limit 截断；空 query/目录不存在空结果；工具目录不暴露给 LLM；renderHits 空/非空。

## 演进：派生索引（2026-09-11）

> 这一节已迁出（2026-11）：正文见 `session-search-history.md`（同名小节）。

## Out of Scope

tool/result 检索（默认不含，`includeToolResults` 未来按需）；跨项目/`$HOME` 检索（仅 cwd/.daluo/sessions）；语义/向量检索（`memory` 侧亦不做）。

## 演进：宿主端点与页面接入（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `session-search-history.md`（同名小节）。

## 演进：召回面如实回显（`G4-13`，2026-10-14 第 109 批）

> 这一节已迁出（2026-11）：正文见 `session-search-history.md`（同名小节）。

## 演进：P1-46 的 IDF 与时间衰减 —— **取证后不做**（2026-10-21）

> 这一节已迁出（2026-11）：正文见 `session-search-history.md`（同名小节）。

## 演进：命中行的**时间可见**（`P1-42` 的取证结论，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `session-search-history.md`（同名小节）。


## 演进：`P1-46` 的第二批复核（2026-10-21）—— 契约障碍**已解**，动机**仍不成立**

> 这一节已迁出（2026-11）：正文见 `session-search-history.md`（同名小节）。

## 演进（2026-11-05）：HTTP `/search` 的跨工作区口径（模块 22）

> 这一节已迁出（2026-11）：正文见 `session-search-history.md`（同名小节）。
