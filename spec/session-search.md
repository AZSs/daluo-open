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

> **这是 `spec/derived-index.md` 的第一个实例**——把该 spec 的 C1–C7 从裁定落成实现。

### 为什么做

扫描回落路径每次检索都要 `readdir` + `stat` + `loadEvents` 读最多 50 个 JSONL 并**逐行 zod 校验**（`jsonl.ts`），成本随历史线性增长。索引把重复的重放降到「只读变化文件」。

### 关键设计：召回/排序解耦

```
searchSessions(opts)
  ├─ 召回：index.retrieve(...) → Doc[] | null   ← FTS5；null → scanDocs(...) 回落
  └─ 排序：scoreDocs(docs, query, limit)        ← 唯一实现，两条路径共用
```

**索引只替换召回来源，不改变排序语义**——这使 C1 等价性可被直接测试（比最终 hits），而非逐处比对打分。

### C1–C7 的落地方式

| 约束 | 落地 |
|---|---|
| C1 可丢弃 | `DerivedIndex` 库文件删除后由 `sync` 全量重建；测试断言「删除重建 → 结果不变」 |
| C2 全量构建 | 以**整个 JSONL 文件**为最小重建单位：指纹变 → 先 `DELETE WHERE source=?` 再写该文件**全部** docs。**永不写过滤子集**（Tianshu 投影中毒事故的成因） |
| C3 只落后不超前 | docs 写入与指纹更新**同事务**，失败整体回滚 → 索引只会落后于 JSONL |
| C4 独立边界 | 库落 `.daluo/index/session.sqlite`（与 `sessions/` 故障边界分离）；`application_id=0x444C5331` + `user_version=1`；**先拒绝后写**：异 app 库/非空无标识库 → `DerivedIndexBoundaryError`，版本不符 → DROP 重建 |
| C5 不被真相路径读取 | 仅被 `searchSessions` 消费，不进 fold/snapshot/compaction/决策链 |
| C6 不引 native | 仅 Node 内置 `node:sqlite`（懒 import，避开旧版实验性警告），零第三方依赖 |
| C7 中文分词 | **n-gram 方案**（见下），不照搬 dsh 的 `unicode61` |

### C7 解法：n-gram 短语查询 == 子串匹配

`unicode61` 有两个缺陷：把连续中文视作单 token（查「搜索」命不中「会话搜索功能」），且按 token 边界匹配（`test` 命不中 `vitest`）。

解法：把文本切成**相邻二元组**，查询时把二元组按序拼成 FTS5 **短语**（`"vi it te es st"`）——短语要求 gram 相邻且有序出现，恰好等于「子串出现」。已在 Node v26 实测：

- 中文：`搜索`/`索功`/`会话搜索` 均命中「会话搜索功能」
- latin：`test` → `vitest`、`cde` → `abcdef`（**dsh 的 unicode61 明确做不到**）
- 12/12 参数化用例与朴素子串匹配等价

索引侧与查询侧**分开**（`indexGrams` / `grams`）：索引侧额外收**单字**（单字查询是真实场景；且单字只作为二元组一部分出现时会漏召回），单字排在二元组**之前**以保住二元组相邻性。

### 行为差异（须知）

- **索引路径覆盖目录内全部会话文件**；扫描回落路径仍受 `maxFiles`（缺省 50）约束。即**有索引时召回面更广**——这是改进而非缺陷，但两条路径在超 50 文件时结果可能不同。
- 首次构建成本 = 读全部文件（一次性）；此后仅读指纹变化的文件。
- 指纹 = `mtimeNs + size + ino`（纳秒，非毫秒——同毫秒内改写用 mtimeMs 会漏更新）。

### 装配与开关

- 装配点：`packages/cli/src/cli-shared.ts` `assembleTools`（run/chat/tui 共用），`close()` 里关索引。
- `DALUO_SEARCH_INDEX=off`（亦接受 `0`/`false`/`disabled`）关闭；缺省开启。**fail-soft**：不可识别的值按开启处理并 warn（对齐 `parseLspServersEnv` 档位，非 `loadLlmConfig` 的 fail-loud）。
- **默认开启而非照搬 dsh 的默认关停**：dsh 的 `openAt: never` 是为「默认部署不携带派生库」；daluo 库已在 `.gitignore` 覆盖的 `.daluo/` 内、有 C1 可丢弃保证、且不可用时零降级 → 不需要用户配置。
- server 侧不在装配范围（`server.ts` 的 tools 由宿主注入，且无 dispose 钩子）。
  - ⚠️ **2026-09-16 更正（此句已过期）**：server 现在**自己**也调 `assembleTools`（懒装配 + 缓存 promise，
    `assembly-race.test.ts` 钉住竞态），并在 `close()` 里 `assembly?.close()` 关索引。下面「演进：宿主端点与页面接入」
    正是靠这一点才能**复用同一个句柄**。

### Out of Scope（本次）

memory 索引（`recallRanked` 遍历的是已在内存的 fold 态，加索引反而多一次 SQLite 往返，**负收益**）；增量部分文件 / 后台预热 / 分页。

## Out of Scope

tool/result 检索（默认不含，`includeToolResults` 未来按需）；跨项目/`$HOME` 检索（仅 cwd/.daluo/sessions）；语义/向量检索（`memory` 侧亦不做）。

## 演进：宿主端点与页面接入（2026-09-16）

上面这些是**工具侧**能力（给模型的）。Web 端用户够不着：侧栏只能按**标题/文件名**本地筛
（`loadSessions()` 里那几行）。本节把同一批能力接到宿主端点与页面上——**不改契约**，真相仍是会话日志。

### 决策

1. **复用装配里那个索引句柄**：把 `ToolAssembly.sessionIndex` 暴露出来（加一个**可选**字段，不动既有字段），
   `buildTools()` 透传。理由：`/search` 与 `session_search` 搜的是同一批东西，就该共用同一个有状态派生件；
   两个句柄各同步一遍是白费，而且会让「删掉索引库文件」这种操作出现两个观察者。
2. **正文口径照旧**（user 文本 / assistant 文本块，**不含 `tool/result`**）——本片**用判据钉住**它，
   并配阳性对照（同一批日志里用户文本搜得到），防止「搜索整体失效」被当成「口径正确」。
   理由：工具输出量大且多是过程噪音，灌进索引会让「搜一次」从「找那句话」变成「命中一堆命令回显」。
3. `GET /search?q=&limit=`：**空/纯空白 q → 400**（不是空结果——空结果看起来像「搜过了、确实没有」，
   而实际是「没给条件」）；`limit` 缺省 20、上限 100，越界 → 400（与文件读面 `limit` 同一条口径）。
4. **读数如实**：响应带 `filesScanned` / `skipped`，页面在 `skipped` 非空时**说出来**
   （「N 个会话读不到，未参与检索」）——否则用户会把「没搜到」当成「确实没有」，而那几个会话根本没被看过。
   这是本片唯一一条「呈现侧也必须如实」的硬要求。
5. **这条端点没有路径门要过——不是漏了**：目录是**构造注入**的 `sessionsDirOf(cwd)`，`q` 与 `limit` 都不是
   路径参数（与工具侧决策 5「安全性由构造保证」同一条）。能传路径的端点（`/file` `/files` `/refs`
   与会话类端点）才需要那道五层门。
6. **可丢弃（C1）在端点层再验一次**：真删 `<cwd>/.daluo/index/session.sqlite` 后同一查询的命中集合
   （file/seq/role）必须逐条相同。索引是**优化**不是真相：它一旦成了「删了就丢结果」的东西，
   就已经在扮演第二真相了。
7. **命中的意义是「跳到那一条」**：渲染时给消息节点打 `data-seq`，重放到命中的 seq 就滚过去并 `.flash`
   高亮一次；命中条目点击 = 打开该会话并定位。片段按 3 行截断（列表是用来「认出是哪一条」的，不是用来读完的）。

### Testing 判据（`packages/server/test/search.test.ts`）

1. **落到真相**：命中的 `seq` 读回日志核对（类型 `message/user`、`ts` 一致）+ 响应无绝对路径。
2. **正文口径**：`tool/result` 里的标记词搜不到 + 用户文本搜得到（阳性对照）。
3. **可丢弃**：先断言索引库文件存在，再真删它，同一查询命中集合逐条相同。
4. **拒绝口径**：空/纯空白 `q`、`limit` 为 0 / 101 / 非数字 → 400；无 cookie → 401。
5. **上限与读数**：`limit=1` 只回 1 条；响应含 `filesScanned`（数字）与 `skipped`（数组）。
6. **呈现接线**：`/ui.js` 真接 `/search?q=`、命中点击是 `subscribe(hit.file, hit.seq)`、节点带 `data-seq`、
   跳转有 `flash`、脚本仍能解析（前一片那条结构门的同款把关）。
7. **变异 5/5 全红**：①空查询不拒 ②`limit` 不设上限 ③把工具输出也索引进去 ④命中点击不跳转
   ⑤渲染节点不打 `data-seq`；还原后 md5 逐字节一致。

### 本节 Out of Scope

语义/向量检索（口径要另立，且要嵌入模型依赖）；按时间/角色过滤与排序切换；命中的**关键词高亮**
（现在整条 flash——高亮要把命中词插进 Markdown 的 inline 流，收益小于把「渲染」与「检索」耦合起来的代价）；
跨工作区检索；索引开关的 UI（`DALUO_SEARCH_INDEX` 是既有 env 旋钮，不另造半截配置面）。

## 演进：召回面如实回显（`G4-13`，2026-10-14 第 109 批）

**缺陷对象**：回落扫描路径按 mtime 降序**只取最近 50 个**会话文件（`scanDocs` 的 `maxFiles`），
而工具回显只拿 `hits` 与 `skipped` —— **`filesScanned` 被丢掉**。于是「没搜到」这句话有两种含义
（真没有 / **没扫到那一批**），模型只看得见前一种。这是本仓最忌讳的**静默**形态：
不是「结果错」，而是**结果不全这件事没说**。

**落法**（两个数分开报，缺一不可）：

- `scanDocs` 多返回 `totalFound`（目录里**共有**多少会话文件；索引路径恒等于 `filesScanned`，
  因为 `collect` 收全部文件、`sync` 以整文件为单位重建，不设上限）；
- `searchSessions` 把两个数一起交给调用方；`session_search` 的输出固定多一行「召回面」：
  - 覆盖全量 ⇒ `（召回面：扫描 N 个会话文件）`；
  - **被截断** ⇒ `（召回面：**只扫了最近 N 个 / 共 M 个**会话文件——更早的没参与这次检索；索引可用时走全量）`。

**判据 +2**：`core/test/session/search.test.ts` —— ①纯函数：`maxFiles: 1` 时 `filesScanned=1 / totalFound=3`；
②工具输出：单个会话 ⇒ 报「扫描 1 个」且**不**出现「只扫了」；铺 **51** 个会话（缺省上限 50）⇒ 必须出现
「只扫了最近 50 个 / 共 51 个」+「更早的没参与」。**变异真红**：把 `totalFound` 写成 `picked.length`
（两个数合一）⇒ 两条截断判据都红。

## 演进：P1-46 的 IDF 与时间衰减 —— **取证后不做**（2026-10-21）

`TODO.md` 的 `P1-46` 原文：「纯词元计数会让高频噪音盖住关键命中」。本片先取证再决定，
结论是**前提在真实语料上不成立**，且两个候选修法各有硬拦路。按 P1 族惯例不勾选、不实现。

### 取证方法与实测

真语料：`cwd/.daluo/sessions` 的 **79 个会话**（`scanDocs` 全扫，**361 条可检索文档**），
真 query 5 个，看 `scoreDocs` 的完整排序（不是只看 top-N）：

| query | 命中 | 最高分 | 排序观察 |
|---|---|---|---|
| `压缩阈值` | 3 | 1 | 三条各只命中一个 term（`压缩` 或 `阈值`），按 ts 降序 |
| `bwrap 沙箱` | 14 | 2 | **含 `bwrap` 的 0 条** —— 见下面的误读更正 |
| `守卫 guardian` | 5 | 2 | 同时命中两词的两条排在只命中一词的前面（符合预期） |
| `剪贴板` | 2 | 6 | 整串 +3、三个 term 各 +1 |

**没有一条出现「高频词把稀有词命中挤下去」**。原因是 `scoreText` 的结构本身就不产生这个病：

- **每 term 只计一次**（`if (lower.includes(t)) score += 1`，不是词频累加）⇒ 一篇 10 000 字的
  长文与一条 17 字的消息，命中同一个 term 得分**相同** ⇒ **不存在长文档偏置**（BM25 的 TF 归一化
  在这里无事可做）。
- **命中越多 term 分越高** ⇒ 「同时含两个词」天然排在「只含一个词」前面（上表 `守卫 guardian`）。
- 整串命中 +3 让「用户原话」压过「碎片命中」。

### 一次误读的更正（记下来，免得下一个人重犯）

首次实验只取 top-5，看到 `bwrap 沙箱` 的前几条全在讲「沙箱」、一条 `bwrap` 都没有，
**当场判定「稀有词被高频词淹没」**。把 `limit` 拉到全量后发现真相不是排序：
**含 `bwrap` 的文档一条都没进命中集**——因为 `extractDocs` 只抽 `message/user` 的 content 与
`message/assistant` 的 text 块，而 `bwrap` 只出现在 `tool_call` 参数与 `tool/result` 里，
那是本 spec **有意排除**的检索面（见本文件 §Out of Scope 与「正文口径照旧」那条判据）。
**排序没病，是检索面不含那个词。** 教训：判断排序缺陷必须看全量排序，且先确认命中文档的正文里
真的有那个词。

### 为什么不做 IDF

`idf(t) = log(1 + N/df)` 需要一个**语料**的 `N` 与 `df`，而本模块的**硬契约**是
**「索引只替换召回来源，不改变排序语义」**（见上文「关键设计：召回/排序解耦」，
判据 `packages/core/test/session/search-index.test.ts:76` 用 `toEqual` 钉住两条路径的 `scoreDocs` 结果）。

两条路径的语料**天然不同**：扫描路径拿到目录里全部文档，索引路径只拿到 FTS 候选子集。
于是同一个文档在两条路径上会算出**不同的 df/N ⇒ 不同的分数 ⇒ 不同的顺序**，
`toEqual` 判据直接红——而这不是判据太严，是**用户可感知的不一致**（装了索引前后同一个查询顺序变了）。

要做 IDF，前提是**让 df 统计成为索引的一部分并与扫描路径同源**（建索引时按全库统计、扫描路径读同一份）。
那是一次索引 schema 改动，不是「把 `score + 1` 改成 `score + idf(t)`」。本片不做，
但把这条路记在这里：**将来谁要做，先解决语料同源，再谈公式**。

### 为什么不做时间衰减

时间现在只当 `score` 相等时的 tiebreak，这是**对的**：本功能的主用例是
「找到很久以前那次决定 / 那段讨论」，衰减**正是要惩罚的那一类**。
衰减只在「用户找最近的事」这一个子用例上有收益，而那类需求用 `ls` 按时间列就够了。

### 什么条件下该重估（写清楚触发条件，不是「以后再说」）

1. **检索面扩到 `tool/result`**：语料会大一个量级，高频词（`文件`、`错误`、`然后`）的密度也会变高，
   那时「命中一个常见词」造成的噪音才真的会堆积。届时 IDF 的收益才可能盖过索引改造成本。
2. **出现「多词 query 里只命中一个词」的真实误判**：目前实测 5 个 query 里一次都没有。
   真出现时先把那次的 query 与完整排序记下来，再按证据调，而不是照 BM25 的教科书调。
