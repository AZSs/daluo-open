# 派生索引边界 DerivedIndex — 允许 SQLite/FTS，但不得成为真相

> 状态：**accepted（边界定义；非功能 spec，无实现）**。修正前版多份 spec 的**归因错误**：红线禁的是「SQLite **当真相**」，不是「引入 SQLite」。
> 本文是「事件真相 vs 派生索引」的**唯一裁定处**；其他 spec 引用本文件，不再各自表述。
>
> **复核记录**：2026-09-11 对照 dsh `0.1.5-rc.2`（HEAD `c291e7961a`）逐条复核——C1–C7 全部仍成立；dsh 侧笔记路径有变动（`implemented/` → `archived/`），已按新路径更新；C7 中文限制**未修**（分词器仍是 `unicode61`）。

## Problem Statement

CLAUDE.md 红线原文（吸取 sirius-base 债）：

> 禁止 SQLite / 其他存储当事件真相——JSONL append-only 是唯一事件日志；搜索/索引只读派生，不存真相。

但 daluo 多份 spec 把它误读成「禁止持久化索引」，写成：

- `spec/session-search.md:28`「持久化索引（SQLite/FTS 索引文件——**红线禁止**）」
- `spec/compat-sirius.md:24`「不建索引——**红线**」、`:32`「不引 SQLite FTS——**红线**」
- `spec/a4-memory.md:99`「不引 SQLite FTS」
- `TODO.md`「不建索引（**红线**）」

**这个误读比红线更严，且没有依据**——红线原文后半句「搜索/索引只读派生」恰恰**允许**派生索引存在，只要求它「不存真相」。把「可选实现」说成「红线禁止」，会让未来需要索引时误以为越界。

## 上游实证（六项目，实读源码）

| 项目 | 用 SQLite | SQLite 角色 | 定性 |
|---|---|---|---|
| claudecode | ❌ | —（3 处均为误命中：域名白名单 / 他方 MCP 工具名 / `BINARY_EXTENSIONS`） | 纯 JSONL |
| codex | ✅ sqlx + bundled | 线程元数据 + 分页历史行级投影 | **派生**（`state/src/lib.rs:1-5`「mirrors it into a local SQLite」） |
| dsh | ✅ `node:sqlite` | FTS5 检索索引（权威 SQLite provider **已删除**，且明确**拒绝**保留为可选 persistence backend） | **可丢弃派生**（`implemented/simplification/2026-08-30-jsonl-only-session-persistence.zh.md:11`） |
| Tianshu | ✅ `node:sqlite` + better-sqlite3 | 记忆 FTS 投影 / 代码图 / 协作元数据 | **派生**（README:531「只是可重建的检索投影」） |
| sirius-base | ✅ `node:sqlite` | 三合一：`session_events` **持久化后端** + FTS 索引 + KV | **⚠️ 其一是第二真相** |
| sirius 主仓 | ✅ bun/node sqlite + drizzle | 唯一真相（**状态投影，非事件溯源**） | **真相**（`refactor-12.3.11` 明文「不迁移 SQLite 到 JSONL」） |

**结论**：6 个项目中 5 个引入 SQLite，但只有 **sirius-base 的 `session_events` 表**与 **sirius 主仓**让 SQLite 当真相。其余（codex/dsh/Tianshu）都是派生投影，与「JSONL 唯一真相」**并不冲突**。

即：**「引入 SQLite」≠「第二真相」。** daluo 的红线要防的是后者，不是前者。

## 判别标准

一个存储是「真相」还是「派生」，判据只有一条：**删掉它，会不会丢信息？**

- 丢掉 → **真相**。红线禁止：不得存在 JSONL 之外的第二份。
- 能全量重建 → **派生**。允许，但受下列约束。

> 与 CLAUDE.md 原则①豁免（进程内运行态）同源：区分标准都是「能不能从日志重放重建」。派生索引是**可持久化的**那一类——它跨进程存活，但**重建后必须与全量重放等价**。

## 约束（每条都有上游事故或设计背书）

### C1 可丢弃：删除后能从事件日志全量重建，且重建结果与全量重放等价

- 背书：dsh「独立、**可丢弃**的派生索引」（`implemented/simplification/2026-08-30-jsonl-only-session-persistence.zh.md:11`）；Tianshu「`memory-index.sqlite` **只是可重建的检索投影**」（README.md:531）
- **dsh 的两次明确拒绝（0.1.5-rc.2 新增，与 sirius-base 形成直接对照）**：
  - 「保留 SQLite 作为**可选 differential backend**」→ **拒绝**（`:23`）
  - 「把 Session-query SQLite 数据库作为 **persistence**」→ **拒绝**，理由原文「该数据库是拥有独立 ownership、schema 与重建语义的**可丢弃 projection**；把它当作权威来源会**合并两种无关的存储职责**」（`:25`）
  - 即：dsh 主动**删掉了** sirius-base 当年留下的那个口子（`sessionPersistenceBackend="sqlite"`）。daluo 的红线正是这条结论的前置条件，不是额外约束。
- **反例（违反即变第二真相）**：Tianshu **投影中毒事故**——过滤查询曾把**子集**写进 FTS 投影，同一 `source_fingerprint` 导致后续全量 recall **永久漏条目**；修复是指纹加 `v2:` 前缀（`knowledge-index.ts:112-114`）

### C2 构建恒为全量，过滤只发生在查询期

这是 C1 成立的**充分条件**，也是 Tianshu 中毒事故的直接修复（「SQLite 恒接收全量 documents，只做查询期过滤」）。把「当前可见子集」写进索引，等于让索引替真相做决定。

### C3 只落后，永不超前（若做增量投影）

- 背书：codex `thread_history.rs:112-118`——「Write the projected rows and advance the JSONL offset and ordinal **in one transaction**. If SQLite fails, it **stays behind** the durable rollout instead of claiming data it did not materialize.」水位线不匹配直接报 `"projection is behind durable rollout"`；投影失败只 `warn!`（`live_writer.rs:159-177`）
- 含义：索引**不得声称拥有它未物化的数据**。宁可检索结果偏旧，不可凭空多出。

### C4 独立边界：不与事件日志共享文件 / schema / 重置边界 / 故障边界

- 背书：dsh `archived/feature/2026-07-10-sqlite-session-query-provider.zh.md:48`「可重建索引**不应与权威日志共享 schema、重置边界或故障边界**」
- 落法（dsh 实践，**0.1.5-rc.2 复核仍在**）：独立 `application_id` + 单调 `SCHEMA_VERSION`，版本不合就地 DROP 重建；碰到非自家库**拒绝修改**——`schema.ts:61-63`「belongs to another application」「not an empty or recognized derived index」两条 throw，且「Apply mutating pragmas **only after refusing** foreign or canonical files」
- 理由：索引损坏/重置不得波及真相；真相文件也不得被索引逻辑误改

### C5 不被真相路径读取：fold / snapshot / compaction / 决策链概不读索引

索引只能被**检索与展示**消费。违反后果：索引损坏会污染会话状态，且「日志全量重放即真相」不再成立。

对应地，索引**不进事件日志语义**——不参与 fold、不参与 snapshot、不参与 compaction。

### C6 不引 native 依赖

- 反例：Tianshu 用 `better-sqlite3`（native）踩满打包坑——`optionalDependency` + npm 装 prebuild 静默失败、桌面 sidecar 无完整 node_modules、`.node` 在场但 JS wrapper 被 `files` 排除（`ESQLITE_BUNDLE_BROKEN`），需**四级镜像兜底 + SHA-256 pin + 运行期自愈**（`scripts/fetch-native-sqlite.js`、`native-resolver.ts:79-112`）
- daluo 落法：若引，用 **`node:sqlite`**（Node ≥22 内置，零依赖），与 dsh / Tianshu 记忆投影 / sirius-base 一致

### C7 中文分词必须先解决（daluo 特有）

dsh 已知缺陷（**2026-09-11 复核：仍未修**）——分词器依旧 `tokenize = 'unicode61'`（`schema.ts:135,166`），`unicode61` **会把连续中文视作单个 token**，「因此不保证 `搜索` 之类的较短查询能匹配 `会话搜索功能` 的内部片段」（`archived/feature/2026-07-27-web-session-search.zh.md:22`，于 2026-09-04 归档但论断原文未改）。

dsh 自己把这条列为**已知限制而非缺陷**（同笔记 `:41`：「搜索质量采用 token／短语召回，而不是模糊召回或任意子串召回，**并受上述连续中文限制**」），并用 `ctx.sessionQuery.filterEvents()` 做字面兜底（`session-query/src/index.ts:278`，提供方无关的正则子串扫描）。

daluo 是中文场景，这意味着**照搬 FTS5 `unicode61` 必然退化**——而 daluo 现有 `memory.splitQueryTerms`（latin 词 + **CJK bigram**）恰恰优于 `unicode61`：bigram 让「搜索」能命中「会话搜索功能」。Tianshu 的补偿做法可参考：把原文与 tokenize 后的词**都**塞进 FTS 列（`sqlite-knowledge-index.ts:59-61`）。

> 结论：daluo 若加索引，**不要照搬 dsh 的 tokenizer 选择**（它是为英文 + 二字符 token「AI」优化的）。中文场景应走 bigram 或混合列方案。

## 现状裁定

- daluo 当前**无任何持久化派生索引**：`session/search.ts` 纯内存扫描重放，`memory` recall 为词元重叠打分。**完全合规**——但这**不是红线要求，而是实现选择**（且对中文场景可能是更优选择，见 C7）。
- daluo 已有的合法派生先例（判据自洽）：`fold` 的进程内增量态、后台任务 registry（进程内运行态豁免，见 `spec/event-log.md:77-81`）。派生索引是它们的**可持久化**版本，额外受 C1–C7。
- **未来若加检索索引**（session 全文 / 记忆 / 代码图）：按 C1–C7 施工，**不构成红线违反**。

## Out of Scope

具体索引的选型与实现（session 检索索引、记忆索引、代码图）——各归其功能 spec；本文只定边界。

## 附：上游默认关停实践（可选，dsh 主张）

dsh 主张**默认不交付索引**，且是「逐部署」而非「代码级」开关：

- `openAt: 'startup' | 'first-search' | 'never'`，包默认 `'startup'`（`schema.ts` 同级 `index.ts:208`）
- 但**交付组合覆盖为 `never`**（`packages/bundle/base/cordis.patch.yml:133`、`web-app/cordis.patch.yml`），默认部署磁盘上没有派生库、不 import `node:sqlite`
- 启用 = 逐部署配置一行覆盖，非改代码；`never` 时在**任何请求规范化之前**抛错（`index.ts:334`）
- 理由（`archived/architecture/2026-08-13-session-content-search-opt-in.zh.md:9`）：「每个默认部署都携带一个派生 FTS 索引……是**部署自身的选择**，产品默认不携带它交付」

**这不是 daluo 的义务**（daluo 尚无索引），但若未来加索引，这条「默认关停 + 逐部署开启」值得照搬——它把「索引是否存在」变成部署决策，避免默认部署承担索引的存储与一致性成本。
