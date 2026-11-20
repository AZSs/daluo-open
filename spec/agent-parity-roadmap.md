# Agent Parity Roadmap

## 这份文件是什么

把 `TODO.md` 里的对标差距（**510 条 G1–G10（2026-09-21 那次「485 条全量」经各轮增删后的现存量）+ S 批 7 条**），按主题收敛成 **7 条可执行工作流**。

- `TODO.md` 保留原始明细和勾选状态。
- 这份文件只做两件事：
  1. 告诉你**该先做哪一块**；
  2. 给每一块**第一批可开工的具体条目**。
- 不复制全部 510 条，避免两份清单漂移。

## 当前基线

> **这个块的数字有闸盯着**（`G10-42`，`check:ledger`）：`总条目 / 已完成 / 七条工作流 / 主题分布` 四处的声称值
> 每次都按 `TODO.md` 的**行数重算**比对 —— 不一致即红。加条目、勾条目、改族归属时**照法重算**即可，别手算。
>
> **口径：统计面 = 活跃账本 + 归档**（2026-11 起）。`TODO.md` 里 2026-10 及更早的已完成条目已搬进
> `TODO-archive/items-until-2026-10.md`（974KB → 445KB），闸把两边**拼起来数** ⇒ 下面的数字**一条不变**，
> 这正是「归档不是删除」的判据。搬走的条目仍在这里的统计口径内；要找某条的历史落点去归档文件。
> 若哪天归档文件丢了或漏搬一条，闸按「扫描面塌陷 / 声明不符」直接红（变异 3/3 实测真红）。

- 总条目：**522** = **513 条 G1–G10 主题视图**（= 2026-09-21 那次「485 条全量差距」+ 2026-09-23 的 `G5-57` − 2026-10-13 移出的 `G3-27`/`G3-29` + 2026-10-14 的 `G10-38`/`G10-39` 与 dsh 第二刀 5 条 + Tianshu 深读 2 条 + ZCode 首读 3 条 + codex 深读 3 条 + sirius/vega 1 条 + claudecode 6 条 + opencode 3 条；口径 = 该节条目行数）+ 2026-09-22 新增的 **S 批 7 条**安全边界实读待办
- 已完成：**551**（组成账与逐批过程见 `spec/agent-parity-roadmap-history.md`）
- 待做：**2**（口径内只剩两条，且都**不是缺口**：`G1-42`（MCP 工具延迟加载）触发条件未到；`G5-47`（硬门族四件合集）标 **3/4 落**，按纪律**不勾**）。⚠️ **口径说明（第 124 批起）**：`已完成` **529** = **G 族 508 + S 批 7**（= **515 / 517**，即 517 口径内只剩上句那 2 条）+ **P0 族 14**（P0 不在 517 口径内，但按本仓惯例计入已完成数 ⇒ 529 > 517 是口径差异，不是数错）。**P0 族另有 18 条未勾**（同样不在 517 口径内，逐条看 `TODO.md` 的 P0 节）。历史口径：**G 族 508 + S 批 7 + P0 族 31 = 546**（2026-10-14 第 125 批按法重算，可随时照此法重算；数字变了要连 §下一步 一起改）。⚠️ **历史更正留痕**：2026-10-13 第 26 批曾把「本片 +8」误当「+7」（正确 481 − 144 = **337**）。⚠️ **P1 族不计入**：`TODO.md` 的 85 条 P1 条目**无一勾选**，本口径只认 G / S / P0 三族 —— `P1-28` 虽已随 `G7-20` 落地，仍按惯例**不勾**、只写注记）
- 注（2026-09-23）：`TODO.md` 的 `G5-47` 是**硬门族四件合集**，已落下第一件「**证据门**」（`402659f`）、第二件「**波间门**」（`8216457`）与第三件「**复现门**」（`57a250f`）但该条目**未勾选**（标 **3/4 落**）⇒ **已完成数不因它而变**（该合集仍未勾选；**当时**基线为 **181 / 335** —— 这是 2026-09-23 那一版的口径，**现行口径见 §当前基线**，别拿本行当当前数）。同理 **`G10-12`（三件合集）落 2/3**（第三件「锁定唯一构造点」如实不做）⇒ 也**不勾选**、口径不变。别照「多了几个 hash 就该 +1」反推——**只有 `TODO.md` 里打勾的条目才计入已完成数**。

### `TODO.md` 各节的性质与去重规则（2026-10-14 第 126 批登记）

`TODO.md` 有多个分节，**权威口径只是其中一个**（本文件的基线块按它算）。为避免「同一件事在多节里各挂一次」
被反复当成未完成，各节性质一次写清：

| 节 | 性质 | 处理 |
|---|---|---|
| **全量差距 G1–G10 + S 批（519）** | **权威口径**（`check:ledger` 每次按行重算） | 逐条裁定；已完成数只认这三族的勾选（G + S + P0） |
| **优先级视图 P0/P1/P2（202）** | **同一批条目的另外两套编号**：P0 = 早期优先编号（已逐条去重，映射见 `spec/agent-complete.md`）；P1 = **打包视图**（括号里即它包的条目）；P2 = **按上游产品列的对标点** | **不另立项**；落点在 G1–G10；按惯例不勾（先例 `P1-28`） |
| **P3-A 守住项（15，X-*）** | **架构红线**（`CLAUDE.md` 的「跨模块禁忌」逐条对上） | 第 126 批**逐条收口**：多数有机械闸（`no-second-truth`/`check:architecture`/`plugin/wiring`/`check:site`/`check:hygiene`），其余是判定纪律 + 触发条件 |
| **P3-B / P3-C（9）** | 低优先级能力与既有 Out of Scope 条目 | 维持 P3（触发条件原样保留） |
| **待核实 A/B/C（58）** | **调研与环境侧盲区**（不是产品待办）：A = 上游侧看不到的补调研；B = 竞品文档未写的核实；C = 方法/环境盲区（真 key / Windows / Linux / 第三方 SDK…） | 不勾；要清需先给定外部条件（哪台机器 / 哪把 key / 哪份上游版本） |

### 七条工作流的总数与归属口径

工作流条目数必须覆盖当前 `TODO.md` 的全部 519 条（512 条 G1–G10 + S 批 7 条）；其中 **④ G5 是 60 条**，包含新增的 `G5-57`，不能仍写成 56 条。按主题分组重算如下：

| 工作流 | 条目数 | 组成 |
|---|---:|---|
| ① 执行与治理底座 | 107 | G3 41 + G8 32 + G10 34 |
| ② 上下文与工具经济 | 126 | G1 57 + G2 69 |
| ③ 记忆与长期一致性 | 56 | G4 56 |
| ④ 编排与交付 | 60 | G5 60（含 `G5-57`） |
| ⑤ 权限与安全 | 82 | G6 75 + S 批 7 |
| ⑥ Provider 与模型工程 | 34 | G7 34 |
| ⑦ 产品壳与集成 | 57 | G9 57 |
| **合计** | **522** | |

① 的 **82 / 107**（2026-10-14 第 65 批起：+`G3-43`、`G8-16`、`G8-13`）是归属去重后的完成数，不是直接把三个族的勾选数相加：G3 + G8 + G10 的已勾选项原始合计为 86（含 `G3-43`、`G8-16`、`G8-13`）；扣除跨 P0 合并、不得重复计数的 `G3-02`、`G3-04`、`G3-12`，再将工作树隔离 `G3-26` 归入工作流④，得到 **86 - 3 - 1 = 82**。该去重规则是工作流视图专用规则，不能替代 §当前基线 的权威总条目口径（**519** 条）。分母 **107** 与上表 ① 行一致（此前写的 106 是陈旧数字，2026-10-15 更正）。


---

> **过程记录已迁出**（2026-11）：逐批回填账、每批落了什么、为什么这么裁 —— 见
> `spec/agent-parity-roadmap-history.md`。本节只留**当前口径**（三处声明 + 两张表）。

### 下一步（我的推荐顺序）

> ⚠️ **编号**：本节的 `G5-xx` 是**路线图自己的编号**（与 §4「第一批可开工」同一套），**与 `TODO.md` 的 G5
> 条目号不是一回事**——同一串数字在两个文件里指不同条目（例：路线图的 `G5-12` 是 worktree 隔离，
> `TODO.md` 的 `G5-12` 是「内置子代理设计动机成文」）。本节点名 `TODO.md` 的条目时一律写成「TODO `Gx-nn`」。
>
> **① 现状（2026-10-14 第 126 批 —— 本节必须保持最新）**：① 的三条完成判据**全满足** ⇒ **① 已收口**，且**条目也逐条裁定完了**：11 条 Telemetry/Eval 一族已**逐条排低不做**（触发条件写进 `spec/compat-sirius.md` 第 124 批：真出现「多次 run 按天按模型汇总、而事件日志答不了」⇒ 做**单向导出**并同时落 default-off + PII 分档）、`G10-16`（发布工程化）**裁定延迟到首次发布**、`G10-09` **已按用户拍板收窄收口**（不引 devDeps，落自写半边 `spec/module-hygiene.md`）、`G10-39`（可复制状态）**前半已落、后半不做**。⇒ **① 已无未决项**。⇒ **下一片转工作流② 上下文与工具经济（112 条）**，并按 ① 的经验**先做一轮「假待做」审计**（① 那批的教训：大量「现状：无」其实是假待办）。
>
> **② 现状（2026-10-14 第 67 批后 —— 本节必须保持最新）**：② = G1 **57** + G2 **69** = **126** 条（与上面权威表的 126 一致；
> 本节此前写的「G1 50 + G2 62 = 112」是**过时的族规模**，2026-10-14 照 `check:ledger` 的按行重算改回）。
> 已勾 **118 / 126**（2026-10-14 第 126 批按 `check:ledger` 重算：**原始**勾选 G1 **56** + G2 **69** = **125**；② 视图按**去重口径**记 **118** —— 差额 **7** 条自 2026-10-13 起在提交上实测稳定（第 104/105/106 批：原始 99/110/114 vs 视图 92/103/107）。**② 只剩 1 条未勾**：`G1-42`（MCP 工具延迟加载）—— 已登记「排低 + 触发条件（工具面显著增大或出现选错工具）」，且有实测「**300 次调用 / 40+ 工具 / 0 次选错**」，**不是缺口**。**下面的逐批清单只列到第 85 批**（那时是 G1 25 + G2 42）：含首批 5 + 两条自审后续 + 第 26/27/28 批各 6 + 第 29 批 4 + 第 30 批 1 + 第 67 批 1 + 第 68 批 3 + 第 69 批 1 + 第 70 批 1 + 第 71 批 1 + 第 72 批 1 + 第 73 批 1 + 第 74 批 1 + 第 75 批 1 + 第 76 批 2 + 第 77 批 1 + 第 78 批 1 + 第 79 批 2 + 第 80 批 1 + 第 81 批 1 + 第 82 批 1 + 第 83 批 2 + 第 84 批 1 + 第 85 批 2）；**第 86–107 批**的逐条留痕在 `TODO-archive/2026-10.md`）。② 的首批与两条自审后续早已全落，**第 26 批起是逐条清账**：第一批 6 条**全是假待做**（压缩/缓存那一簇）⇒ 后续批次继续按「**自称『无』优先**」扫，**别照名目重造**。

1. **工作流④ 编排与交付（G5）首批 —— 4 全落 + 1 半落 + 硬门族 3/4 落，余 1 条（不可移植）**（逐条状态与 hash 见 §4）：
   `G5-01` ✅ **实测核验后收口**（三骨架齐；余一处「窗口尺寸不随子模型走」已另立 `G5-57`）· `G5-04` ✅ ·
   `G5-12` ✅ **两半都落** · `G5-15` ✅ **四件齐**（CLI/TUI 侧接线未做，但不阻塞本工作流其余条目）·
   `G5-14` **仅假绿半落**；硬门族 `G5-47` **3/4 落** —— 「**证据门**」（2026-09-23，`402659f`）、
   「**波间门**」（2026-09-23，`8216457`：波 = 每轮批次，主控在波边界**真跑**该波声明的 `verify`，不过则
   余下 node 全 `skipped`）与「**复现门**」（2026-09-23，`57a250f`：证据门只证明「worker 自己跑过并通过」，
   本门拿证据门已提取的 `verifiedBy` 由主控**亲手再跑一遍**，不可复现 ⇒ node `failed`；挂 **node 粒度**
   ⇒ 顺带补上「末波/单 node 工作流无门」的洞；同笔把 `TODO.md` 的 `G5-52`「逐波验收」半收口）。
   ⇒ **本工作流④实质收口**：余一件「**归因交付门**」依赖三本账（本仓无此底座、**不可移植**），如实登记不硬落。
   唯一的可选后续是复现门 defer 掉的「**有界修复一轮**」（上游 `worker-write-gate.ts:17-19`：门不过 ⇒
   用 `node.task` + 失败证据重派**同一 node 一次**）——它不是 `G5-47` 的条目，想做另立一片。
   **下一步转工作流⑤ S 批**（下方第 3 条）。
   **开工前一律先勘察**——别照名目重造（`G5-01` 那次的教训：勘察后才发现三骨架本就成立）。
   > 本条的 04-23 记录（留着当教训）：`G5-01` 曾长期挂着「现状：有（深）」却不勾——**勘察后确认三骨架本就成立**，
   > 于是收口（补判据 + 把三处未覆盖登记出去），没有照名目重造。**再遇到「有（深）却没勾」的条目，先勘察。**
2. **工作流② 的两条自审后续 —— 已齐**：拒绝可见性（`compaction/reclaim` 诊断事件，判据 +5、变异 4 条）与闸拒绝
   跨轮冷却（`reclaimCooldown`：门槛 = 上次拒绝时的规模 + 一层绝对地板；检查在调 `summarize` **之前** ⇒
   冷却期间**零摘要调用**；判据 +7、变异 4 条）。**本工作流可结。**
3. **工作流⑤ 的 S 批 —— 7/7 全落，本工作流可结**（2026-09-28 更新）：`S-05`/`S-07`/`S-01`/`S-02`/`S-03`/`S-04`/`S-06` 已落（见 §5）。
   **S 批到此清空** ⇒ 下一步转 ⑥ provider / ⑦ 产品壳（下方第 4 条）。
   > `S-03` 已落（2026-09-24，`d64a4a3`）：闭集对齐参考 + policy `问()` 收口声明（11 个生成点填档）+ 裸跑升一档
   > + `critical` 砍会话档（投影同一处，与 `S-02` 不重写）+ UI `data-risk` 分层；wire 五段只增不改。
   > `S-04` 已落（2026-09-24，`d4a7dba`）：**实测**出「同一语义 20 种写法在缺省 `danger-full` 档全是 `allow`」的
   > 三形态（包装 10 / 复合 6 / 内层 4），按「段 + 去壳」收口；**deny 侧放宽、allow 侧收紧**（两条判定方向相反）。
   > `S-06` 已落（2026-09-28，`41783b7`）：**实测**出子代理命中 `ask` 时**父运行的 `askPermission` 被调用 0 次**、
   > 子日志只有一条 fail-safe 的 `tool/result`（一条「要不要批」被**静默改判成「拒」**），而团队 peer 显式继承
   > 同一批通道 ⇒ **能力面不对称，且不是有意的决策**。收口：继承通道（**对齐 peer 已有口径**）+ 来源闭集三态
   > （`subagent`/`workflow-node`/`teammate`，**请求方声明**）+ 四个派活工具 `toolCallScoped`（dispatch 注入
   > **本次调用**的 id）+ UI 来源徽章；判据 10 条、变异 17 条全真红（kill matrix 实测核对）。
4. **工作流⑥ Provider 与模型工程 —— 首批 5/5 全落 ⇒ 本工作流可结**（2026-09-28 ~ 29，`c00cc2b` + `b8724df` + `df1f1be` + `9b71417`）：`G7-05` ✅ 类型化 API 错误分类 ·
   `G7-08` ✅ 上下文溢出多形态识别 + 判定溢出则不重试（**合成一片**，`spec/llm-errors.md`）·
   `G7-03` ✅ 请求体生成参数（`maxTokens`/`temperature`/`toolChoice` **能显式配置**且**只写设过的键**；
   三级取 per-call > 配置级 > 不发；三处真消费方接线；`spec/llm-transport.md`，`b8724df`）。
   首片**实测**出旧溢出识别在 19 条真实措辞里**漏判 8 条**（漏判即 run 直接崩、走不到「压缩后重试」那条自愈路径）、
   **413 完全不认**、「不重试」只是重试集合的副产品而**无判据**、分类三处各自再认 + CLI 第四处靠文案猜；
   第二片**实测**出请求组体只有 `{model,messages,stream,tools?,stream_options?}`（生成参数**全仓 0 命中**）⇒
   压缩摘要 / guardian / auto-memory 三处调用在裸奔：摘要「只靠指令」禁工具（真调了就拿不到正文 ⇒ 回落
   `ruleSummary`，**降级路径被当正常路径**）、guardian **一个 options 都不传**（安全门判定**不可复现**）。
   第三片 `G7-10` ✅ **provider-probe 接入前探测**（**清单 → 最小补全 → 视觉真测**三步；报告分解显示 +
   每模型行「视觉真测」动作；`spec/provider-probe.md`，`df1f1be`）—— 原状记「无」而实为「**有（浅）**」
   （只探 `GET /models`）：**「列得出模型」≠「这把 key 能出话」**（网关可公开列模型而 key 无额度；型号名写错
   也照样列得出来）。
   第四片 `G7-20` ✅ **重放感知的 token 计量与计价服务**（`9b71417`，`spec/token-meter.md`）——
   ⚠️ 与 `G1-50`、`P1-28` **是同一件事**（同一来源 `F§2B7`，`TODO.md` 里记了**三遍**）⇒ 本片**合并收口**：
   只造**一份** `TokenMeasurement` 单一快照（`surfaceDeltaTokens` **有符号**）+ `charsPerToken` 三级声明链
   + **三个真消费方**（`GET /tokens` 新端点 / `daluo usage`「当前压力」行 / Web UI 上下文 chip
   「**分子优先实测、其次快照**」，估算态才带 `~`）；判据 core 19 + server 4 + cli 3 条、变异 **16 条全真红**。
   **合并收口后**：`G1-50` **同笔勾选**（同一件事的第二条记录）；`P1-28` 按 **P1 族惯例不勾**、只写注记
   （口径见 §当前基线）。
   ⇒ **⑥ 首批 5/5 全落，本工作流可结** —— 完成判据三条已满足（请求参数**可显式配置** / 每类错误**类型化处理** /
   接入前**可统一探测**）；余下的「**评分**」（多提供商行为对齐的 conformance scorecard）= `G7-11`，未落且不属首批。
   **下一步转 ⑦ 产品壳与集成**（下方第 5 条）。
5. **工作流⑦ 产品壳与集成 —— 首批 5/5 全落**（`1211397` 2026-09-29；`676238d` + `9173287` + `3b47caf` + `7c399f1` 2026-10-08）：`G9-03` ✅ **退出码规范化**（码表收成单一来源 `EXIT`；输入错误 **`2` → `42`**、轮数超限 **`1` → `53`** 单列）—— 直接满足 ⑦ 完成判据第三条「集成面有明确契约和错误语义」；`G9-02` ✅ **结构化输出**（`--output-format text|json|stream-json`；`stream-json` 的事件行与日志**逐字相同**，结构化两档 stdout 不再混 UI 噪声）—— 满足第二条；`G9-06` ✅ **NDJSON stdout 卫生守卫**（`spec/cli-stdout-guard.md`，`9173287`：包 `process.stdout.write`，**JSON 对象**逐字透传、非 JSON 行改道 stderr 并打 `[stdout-guard]`；`text` 档不装 ⇒ 人读输出逐字不变）—— 更严地满足第二条「非交互路径不再把 UI 噪声混进 stdout」（自家 `core`/`server` 已无 `console.log`，守卫兜的是**外部依赖库**）。`G9-10` ✅ **HTTP API 主集成面**（`spec/b3-server.md` §演进，`3b47caf`：**收口片** —— serve / 认证 / SSE / 错误语义**都已落地且有判据**，本轮只补一条此前无判据的性质（**Bearer 走通真业务端点拿真数据** —— 此前只有 miss 分支 404 与声明式假路由覆盖）+ 校正四处陈旧记账（`b3-server.md:44/48` 与 `web-transport.md:377` 的「SSE 仍 Out of Scope」已过期；三处「58 条端点」→ **65**；`D§18.1`「表尾 if 链」已归零），端点档位 **65 `any` + 2 `public`**、两通道同口径、401 自带 Bearer 指路；判据 18 条、变异 8 条真红、**无先红**）—— 满足第一条「能被脚本 / CI / IDE / SDK 稳定消费」；`G9-14` ✅ **可嵌入的最小面**（`spec/embedding-sdk.md`，`7c399f1`：新 `session/log-ref.ts`（日志引用唯一处）+ `EventLog` 认内存标签（`restore` 分派 / `createInMemory` / `adoptInMemoryLog` / `append` 跳落盘）+ `writer-lock` no-op + 新 `session/agent-session.ts`（`createAgentSession` 同步工厂 + 会话级 `subscribe`，订一次跨多次 run，订阅者抛错不影响 run）；**不复制装配**（`llm` / `decision` / `tools` 由调用方给）；**零位移** `runner.ts`；策展面 +7 符号、快照 **355 → 362**；判据 20 条（先红 **8/8**）、变异 11/11 真红）—— 把「**进程内**嵌入」补齐（前三片管的是**进程外**消费：非交互 / 结构化输出 / HTTP API）⇒ **⑦ 首批 5/5 全落**；余下 `G9-15`（分层包 + 传输抽象）/ `G9-16`（扩展面二分）不属首批。**非首批已落 `G9-17`**（`spec/session-tree.md`，`b54fdc7` 2026-10-08：会话树 + 分支摘要 —— `forkedFrom` 读成**跨会话血缘树** + `fork` 带**被放弃路径** + CLI `children`/`tree`/`fork --summarize`；公开面 **362 → 366**；先红 20/36、变异 17/17 真红）。**`G9-16` 扩展面显式二分已落**（`spec/extension-surface.md`，`40e24bf`：`append` 进日志即**深冻结** + `restore` 同走 + `snapshot()` 交出冻结拷贝 ⇒ 「只读观察」在**运行时**成立，而决策点仍是唯一可变缝；判据 10 条（**先红 6**）、变异 **8/8 真红**）。**当前基线 62 / 431**（G 族 **41 → 44**）。**`G9-15` 分层包 + 传输抽象已落**（`spec/framed-transport.md`，`11d839b` 2026-10-08：新包 `@daluo/protocol`（分帧 / 传输 seam / 消息 / 客户端 / 载体适配器）—— 「node:http 只是其中一个适配器」从说法变成**第二种载体 + 一个真客户端**；**不改 `@daluo/server` 一行源码**；载荷用 JSON、不自造 CBOR（与上游有意不同：编码与分帧正交，无消费方不铺空壳）；判据 29 条（先红 **27**）、变异 **13/13 全真红**）⇒ **⑦ 全部落完（首批 5/5 + 非首批 3/3），可结**。**开工前一律先勘察**（`G9-03` 实测原状是「有（浅）」、`G9-02` 实测是「无」、`G9-14` 实测「契约深 / 运行时可嵌入面为零」等，**历次都与 `TODO.md` 记的「不确定 / 有（浅）」不符**）。 ⇒ **下一片重排回 ①（第一层地基）**：**`G3-10` 反向 JSONL 扫描器 + `daluo log` 尾部检视** 已落（`spec/session-log-inspect.md`，`7537e34` 2026-10-09；同源 `P0-28` **合并收口**；`readTailEvents` 反向块读 ⇒ 开销与 n 成正比、与文件大小无关；判据 23 条、变异 20/20 真红）。**`G10-05` 源码预算棘轮** 已落（`spec/source-budget.md`，`b222fe2` 2026-10-09：单文件体积**第一次有机械闸** —— 红线 800 + 本仓实测 6 个点名巨石 ceiling 只降不升（**对照 `HEAD` 那一版账本** = 棘轮语义）+ note 流水；接入 `npm run check` 的 `check:budget`；**零位移**；判据 11 条、变异 15/15 真红）。**`G3-34` 单事件体积上限** 已落（`spec/event-size-limit.md`，`5f47922` 2026-10-09：默认 64 KiB（控制型）+ 覆盖表 12 个载荷型 2 MiB；同源 `P0-29` 合并收口；判据 13 条、变异 17/17 真红）。**`G8-25` 崩溃修复的可观测性** 已落（`spec/repair-observability.md`，`aabd254` 2026-10-09：修复动作**第一次留下可查的账** —— 旁路账本 `<sessionFile>.repairs` + `daluo log --repairs` + server 列表 `repaired: true`；**部分同源 `G3-30`**；判据 13 条、变异 20/20 真红）。**`G3-39` 会话真相 = 事件日志的端到端验收** 已落（`spec/session-replay.md`，`3682d6d` 2026-10-10：只读 `replayFile`（`loadEventsDetailed` + `foldSession` 唯一组合点，不修文件 / 不建身份 / 不落盘）+ 规范转写 `renderSession`；**只读命令第一次真的不改文件** —— `daluo ls`（`ls.ts:69`）/ `daluo usage`（`usage.ts:39`）由 `EventLog.restore` 改走 `replayFile`（此前列个目录就把每个崩溃过的会话截断 + 写修复账）；判据 14 条、变异 6/6 真红）。**`G3-36` 进程内状态逐条声明豁免** 已落（`spec/in-process-state.md`，`90b0622` 2026-10-10：`CLAUDE.md:34` 的「进程内运行态必须声明」从**散文自觉**变成「**可枚举的注册表 + 每次 `npm test` 都跑的守卫**」—— 模块级可变绑定 **19 条 / 9 文件**逐条登记 + **双向穷尽**（检测器实测 ⇄ 注册表）+ 三条防塌陷自证 + 检测器自证；检测器只认**可变**、不可变常量查表不报；类 / 实例字段不在射程；判据 8 条、变异 7/7 真红）。**`G3-38` 损坏行 fail loud** 已落（`spec/corruption-policy.md`，`712e10c` 2026-10-10：「一条损坏的真相必须让使用者知道」从**逐点自觉**变成「**可枚举的注册表 + 每次 `npm test` 都跑的守卫**」—— **17 条 / 17 文件**读真相路径逐条声明 `policy`（遇到损坏怎么办）× `notice`（使用者怎么知道）+ **双向穷尽** + 条目保真 + 三条防塌陷自证 + 检测器自证；**修掉一处真静默洞**：`replayFile.truncated` 在 `daluo ls` / `daluo usage` 被丢弃 ⇒ 现在印 `[torn-tail]`；`server.ts` 17 处 `onTruncated: () => undefined` 有意不改、只如实登记；判据 19 条、变异 17/17 真红）。**`G3-32`+`G8-24` 记录器绝不抛** 已落（`spec/side-channel-fail-safe.md`，`eb445d3` 2026-10-10：「旁路写失败该怎样」从**三种写法并存（且两种是错的）**变成「**一条 seam（`safeSideChannel`）+ 一张写盘调用点分类表（`WRITE_SITES`，9 文件 / 11 调用点，四档 role）+ 每次 `npm test` 都跑的双向穷尽守卫**」—— **修掉两处真问题**：① `recordRepair` 的 `throw` 会打崩 `EventLog.restore`（旁路害主流程）；② `tool-result-budget` 的两处落盘 + 一处 `mkdir` 降级**静默**（兜底对了、但使用者不知道）。判据 17 条、变异 10/10 真红）。**`G3-30`+`G3-09` JSONL 落盘纪律** 已落（`spec/jsonl-io-discipline.md`，`7236b42` 2026-10-12：三种真相日志的落盘/读取纪律从**两处漂移实现**收成「**一次 write + 一次 sync**」（版本头与 torn-tail 分隔换行并入同一 payload）+ 版本头生成**单一来源**（`jsonl.ts` 导出 `versionHeaderLine()`）+ 失败必 `close`（`stat()` 挪进 `try`）+ `JSONL_LOGS` 注册表（三种真相日志 × 七个纪律点）与**双向穷尽守卫**；`G3-09` 的回滚/容忍边界由新增判据钉住（**无先红、红由变异证**）；**同源 `P0-27` 四细节全收口 ⇒ 一并勾选**；判据 24 条、变异 10/10 真红）。**`G8-07`+`G8-08` `daluo doctor`** 已落（`spec/doctor.md`，`f2e76c1` 2026-10-12：与 `G8-08` 合成一片 —— **环境健康检查 + 日志落点**收成**一条只读命令**；**环境健康**六项（node / 配置根 / 会话目录 / 设置 / 凭证 / 沙箱）三态 `ok|warn|fail`、**只有 `fail` 影响退出码**（`EXIT.error`=1、**不新增码位**；未配凭证 / 无沙箱是 `warn`），**放凭证引导之前**；**日志落点**逐行给五种真相 / 状态文件的路径与存在性并**机械覆盖 `JSONL_LOGS` 每种 kind**（双向穷尽）；**零副作用** —— 路径 getter 加只读档 `{ create: false }`（缺省 `true` = 现状逐字不变）⇒ 检查命令绝不建目录、存在性判定不自我实现；`G8-08` 的「检视」半早由 `G3-10` 落地（`daluo log`），本片补「落点」半；**零位移** `run.ts`（doctor 并进 `log` 的 `if` ⇒ 仍 369 行、既有 7 处行号引用一字未动）+ `project-paths.ts` 行内等量替换；判据 14 条（先红 **12/14**）、变异 **12/12 真红**）。**`G10-04` 架构边界闸已落**（`spec/architecture-guard.md`，`ad44ad9` 2026-10-12：**跨包依赖方向**第一次有机械守卫 —— `scripts/check-architecture.ts` + 策略 `scripts/architecture-policy.json`；五条判定 P0 未声明层 / P1 层序越界（只能严格下行）/ P2 成环 / P3 未公开的深导入 / P4 禁用依赖 + 棘轮 P5 策略被无声松动（**对照 `HEAD` 那一版**）；说明符抽取**复用** `code-graph.ts:91` 的编译器级 `extractFile`（注释是 trivia ⇒ 「剥注释」由结构保证，实测 `packages/core/src/index.ts:2` 注释里就写着 `@daluo/core`）；退出码 0/1/2 + 内建自检 + 扫描面下限；**零源码位移**；`G10-12` **2/3 落**（第三件「锁定唯一构造点」如实不做）；判据 14 条、变异 12/12 真红）。**`G10-13` 「规则必红过」机械化已落**（`spec/gate-red-proof.md`，`2503d35` 2026-10-12：把工作流①的**第三条完成判据**（「新增门禁都能用『违规样本 → 变红』证明自己有效」）从**承诺**变成**每次 `npm run check` 都跑的可复核事实** —— 注册表 `scripts/gate-registry.ts`（6 条 = 6 个闸，每条带「脚本 / npm 脚本 / 违规退出码 / 失效退出码 / 夹具构造器」）+ 闸的闸 `scripts/check-gates.ts`（四条判定：G1 三向穷尽 ⇄ **G2 ★ 逐闸真跑红**（真子进程断言真实退出码 + 同形合法夹具必 0 的正控）⇄ G3 退出码分档 ⇄ G4 注册表下限 6；退出码 0/1/2 + 内建自检；接进 `npm run check` 的 `check:gates`）；**6 个既有闸一字未动**（它们被三个 spec **按行号**引用 ⇒ 零位移，只新增 4 文件 + `package.json` 两处）；判据 18 条、变异 15/15 真红）。**`G8-26` 会话日志导出的 CLI 薄壳已落**（`spec/session-export.md` 演进，`e2f7877` 2026-10-13：`daluo log [<会话文件>] --export` —— **字节原样回吐**（`readFile` → 独立字节口 `io.outBytes`；`Buffer.equals` 判据，丢首行格式头当场红）+ 导出档 stdout **只许有字节**（表头/渲染/提示不混入；无会话走 stderr + 退出码 42）+ `--repairs`/`--export`/`--lines` 三者互斥 + 复用会话名解析门与「缺省取最近会话」；**零位移** `run.ts`（仍 369 行、7 处引用未动），`log.ts` 位移的那条引用已同步更正；判据 5 条。**聚合半边经复核早已落地**（`daluo usage` 无参即列全会话并打 `合计：…` 行）；上游的成本/定价聚合按既有裁定不做）。**`G8-30` 三段齐已落**（2026-10-13，`c42e8cd`+`e9919b6`）：①`message/assistant.model` 记**当轮实际用的模型**（`spec/session-model.md` 演进；可选字段 ⇒ 旧日志零迁移；纯描述，不进 fold/回传；落法**改判**——原拟会话开始写 `session/model-changed`，那会把会话模型钉死 = 行为变更，勘察后否决）→ ②`pricing.models`/`pricing.currency` **用户配置**定价表（`spec/budget.md:151` 的既有前提）→ ③`daluo usage` **成本列 + 跨会话费用合计**（新 `spec/pricing.md`：没配整块不出现、无定价如实单列不进合计、缓存命中是 prompt 子集、`reasoningTokens` 不重复计价；坏配置出声降级）。判据 core 8 + CLI 4，真跑核对 `费用 1.64 USD`。**`G7-31` 成本预算（`maxCost` 花超就停）已落**（2026-10-13，`c07d67e`）：既有预算机制加**第四维**（turns → tokens → **cost** → time），`request-step` 在既有 usage 累计点旁按 `usageCost(price, request.model)` 记账；ENV `DALUO_SESSION_MAX_COST`；**设了 maxCost 却没有当前模型定价 ⇒ 装配期 fail loud**（否则成本恒 0、上限永不触发 = 本仓最忌讳的静默失效）；接线 CLI run/chat/tui + mcp；判据 5+1 条（含「超限后不再发下一轮」）。`spec/budget.md` 演进节。**当前基线 111 / 372**（G 族 **63 → 64**）。

**本节自己也是会过期的**：`G5-12`/`G5-15` 落地后，本节曾长期停在「余下三条按判据强度排序：…」——
照它挑活会挑到已完成的条目。**落地时除了勾 `TODO.md`，必须回头改本节**（2026-09-23 才发现）。
这也是 §4 逐条状态行要带 hash 的原因：hash 在，就能当场判出本节是否过期。

### 主题分布

> **口径**：下表「条目数」= `TODO.md` 该族（G1–G10）的**条目行数现值**（可照此重算），与「七条工作流」的归属表**同口径**。合计 **515**（+ S 批 7 = 522）。

| 主题 | 源组 | 条目数 |
|---|---:|---:|
| 上下文与提示词工程 | G1 | 57 |
| 工具面 | G2 | 69 |
| 会话与持久化 | G3 | 41 |
| 记忆与检索 | G4 | 56 |
| 编排与多代理 | G5 | 60 |
| 权限 / 沙箱 / 安全 / 审批 | G6 | 75 |
| 模型与 provider 工程化 | G7 | 34 |
| 可观测性与调试 | G8 | 32 |
| 产品壳与集成 | G9 | 57 |
| 工程基建 | G10 | 34 |

---

## P1 族全族复核（2026-10-21）

**为什么有这一节**：`TODO.md` 的 P1 族 85 条**一律未勾**（本族惯例，见 `P1-28`/`P1-74`/`P1-80` 的注 ——
计数口径只认 G / S / P0 三族）。后果是：**已落地的条目在 `TODO.md` 里长得和待办一模一样**，
读的人（包括 2026-10-21 的我自己）会把做完的重新评估一遍。这一节就是给那 85 行补上「实况」。

**口径**：逐条对**代码**取证据（不信条目自己的描述，也不信 `spec/` 的声称）。
`已实现` = 条目要的东西在代码里有真实现且被消费；`部分` = 主体在、缺其中一两件；
`真未实现` = 搜不到对应物；`待判断` = 有代码但判断不了是否等于条目原意（要人看）。

**结论：已实现 52 / 部分 29 / 真未实现 3 / 待人工判断 1**（合计 85 条 = `TODO.md` 里 P1 族的条目数；
`P1-28`/`P1-80` 已各自带落地注记）。

> **一处旧账**（2026-10-21 第二批修正）：本节此前的结论写「52 / 24 / 3 / 2 = 81」——**表头数字与表内行数
> 对不上**（「部分」那张表实际有 29 行，不是 24；总数也就不是 81）。现在按**行重算**：
> 移出 `P1-36`（→ 已实现）后为 53 / 28 / 3 / 1，`53 + 28 + 3 + 1 = 85`，与 `grep -cE '^\- \[ \] \*\*P1-' TODO.md` 的 85 一致。
> 「待人工判断」那第二行（`P1-84/85` 之外的会话级热切）是**横切说明**，不是独立条目，不计入分母。

> 2026-10-21 当天追加：`P1-79` 的「盘点结论」半已落成闸（`scripts/check-real-paths.ts` + `real-path-registry.ts`），
> 从「真未实现」移到「已实现」——数字随之由 51/4 变成 52/3。
> 2026-10-21 当天再追加（第二批）：`P1-36` 的「description 不含动态量的闸」已落成第 14 道闸
> （`scripts/check-tool-definitions.ts`）⇒ 从「部分」移到「已实现」。
> 同批复核的 `P1-46`（IDF）**两轮取证后仍不做**：契约障碍已被「df 取候选集」解掉，但真语料有反例
> （罕见词「断点」= 调试断点被 IDF 抬到第一）⇒ 留在「部分」，缺口性质从「做不完」改成「做完但否掉」。

> **2026-10-22 更正（编号错位）**：`P1-34/35/36` 三行**整体错位了一格**——表里写「`P1-34` 静态/动态 prompt
> 分块」，而那正是 `TODO.md` 的 **`P1-35`**；表里写「`P1-35` 工具定义字节稳定（判据）」是 **`P1-36`** 的前半；
> 表里那行「`P1-36` 工具定义字节稳定的机械保证」是 `P1-36` 的后半。后果不是数字不对（`53+28+3+1 = 85` 一直
> 自洽），而是**`TODO.md` 的 `P1-34`「分项 prompt 预算与定向截断」整整一天没有判决**——读者会以为 85 条都有实况。
> 现在按 `TODO.md` 的编号归位：`P1-35` = 分块 + 模式指令走消息通道（已实现）、`P1-36` 两半合成一行（已实现）、
> `P1-34` 落到**真未实现**（缺的就是「按分项配额、超了只砍那一段」这一层，量都还没量），数字改为 **52 / 28 / 4 / 1**。
> 同日给 `scripts/check-ledger.ts` 加第 5 条判定（`P5 复核表自洽`）：四张表**表内行数 = 标题声明数**、四数之和 =
> `TODO.md` 的 P1 条目数、**每个编号恰好一次判决**。它抓得住「表头数字漂」与「有条目没判」（这两类都是人手重算
> 才发现过的），但**抓不住这一次的编号↔标题错位**——编号存在、行数也对，机械判据看不出语义错了一格。
> 判据 7 条（正控 / 声明数不符 / 漏判 / 判两次 / `P1-84/85 之外` 横切行不算条目 / 复核节整段缺失 / TODO 无 P1 则不判）；
> 真树上**变异 3/3 真红**：表头 `52→53` ⇒ `count-mismatch` ×2；删掉 `P1-33` 那行 ⇒ 行数 51 + 「`P1-33` 没有复核判决」；
> 把 `P1-33` 复制一行 ⇒ 行数 53 + `duplicate-id`。如实记两条边界：① `gate-registry` 的那份夹具里没有 P1 条目
> ⇒ **P5 在夹具里不跑**（必红由闸内建自检 + 单测覆盖，夹具只证 P2 那条）；② 语义错位仍需人眼——想让机器看得见，
> 得让每行标题**逐字引用** `TODO.md` 的标题，而眼下 85 行里 44 行是意译（有意为之：有的行只主张条目的一半），
> 换不成机械判据。
> 
> **2026-10-23 再判**：`P1-34` 的「量」补上后，实测把它的触发条件**否了**（静态开销占峰值 prompt 2.8%，且它不可裁）
> ⇒ 从「真未实现」移到「部分实现」，数字 **52 / 29 / 3 / 1 = 85**（`P5` 闸自洽）。缺口性质从「做不完」改成「形态不对」，
> 与 `P1-46`/`P1-64`/`P1-65` 同款。
>
> **2026-10-23 第三判**：`P1-70` 落地（外部命令 hook，`spec/external-hooks.md`）⇒ 从「真未实现」移到
> 「已实现」，数字 **53 / 29 / 2 / 1 = 85**（`P5` 闸自洽）。
>
> **2026-10-23 第四判**：`P1-17` 的三件在一次对账里逐条落地/裁定（`str-replace-editor` 与
> `codesearch` **已在**、`notebook-edit` **不做**）⇒ 从「部分实现」移到「已实现」，数字 **54 / 28 / 2 / 1 = 85**
> （`P5` 闸自洽）。见 `spec/edit-tool.md` 的 2026-10-23 节（含真引擎实测与取样范围）。
>
> **2026-10-23 第五判**：`P1-69` 的两问（`spec/sandbox.md` 的 2026-10-23 节）—— 「分层」本仓**已是**
> 「结构化策略 + 编译产物」形态、与上游同形；「网络独立成策略对象」上游也**没有**（`network_access` 只是 policy
> 里的字段）⇒ 从「待人工判断」移到「已实现」，数字 **55 / 28 / 2 / 0 = 85**（`P5` 闸自洽）。
> **2026-10-23 第六判**：「部分实现」那 28 条做一次**事实漂移**复核（方法同第五判：上游当尺子 + 逐条回到代码）。
> 根因是同一个：**落地时只改 spec 的演进节、没回头改这张表的缺口列**，于是行里还写着早已做完的事。
> 五条对得上号，其中 **2 条码上真做完了**（挪表）、**3 条缺口早在 spec 里裁清**（留表只改描述）：
>
> - `P1-04` 命令策略语言化 —— **三件全在**：① 理由随规则走 = `规则描述(rule)` 那一处共用；③ 预检 =
>   `daluo policy check`；② 「规则自带自证」2026-10-21 已落（`PermissionRule.examples` + `permission-rules.ts`
>   的 `校验规则自证` + `/permissions` 行上附注，判据 14 条 / **变异 7/7 真红**）。见 `spec/policy.md` 的
>   「规则自带自证」节。⇒ 移到「已实现」。
> - `P1-11` 只读白名单可配 —— **已落地**：`settings.ts:59` 键 / `settings-schema.ts:111` schema /
>   `cli-shared.ts:488` 装配 / `policy.ts:114-133` 的「只加不减」/ 用例 `policy.test.ts:554`、
>   `session-setup.test.ts:1090`。⇒ 移到「已实现」，数字 **57 / 26 / 2 / 0 = 85**（`P5` 闸自洽）。
> - `P1-43` 路径侧 NFKC —— **早判「不做」且理由写在 `spec/policy.md` 的 2026-10-21 节**（「文件系统按字节匹配，
>   归一后再判会指向**不同文件**）。本次独立又推到同一条：内核不做兼容归一（`／` U+FF0F 不是分隔符），
>   `isWithinDir` 走 `canonicalize` 取的就是内核真答案；在判定**之前** NFKC 等于造出「查的名字 ≠ 真实文件」的缝。
>   ⇒ 留表，缺口列改成「判不做（做了有害）」+ 那条重估条件。
> - `P1-54` 工具调用级 guard —— 角色的那半**已在**：`tools/subagent.ts:48-88` 把角色白名单收窄成**真的工具集**、
>   `runner.ts:669` 的 `registry.child()` + `restrict()`（`spec/subagent-roles.md` 的 R9）。只剩「议会席位一维」，
>   判不做（席位没有独立白名单的消费方；议会实测 0 次，与 `P1-56` 同一组数字）。
> - `P1-72` TUI 产品面 —— `spec/tui.md` 的 2026-10-21「产品面清单的现状核对」节逐项核过：**回溯 / 整页半页 /
>   鼠标 / theme 都已有**（`screen.ts:120/657-671`、`app.ts:633-641` 滚轮与 `PgUp` 同源、`mouse.ts`、`/theme`），
>   只有「插件化 sidebar」与「可配 keybind」判不做并带重估（sidebar 的落点登记在 `spec/plugin-ui.md:114`）。
>
> **口径写清（免得下次再搬一遍）**：`已实现` = 条目要的东西**码里都有**（缺的那件已裁清不做也不在此列）；
> `部分实现` = **码里确实还缺一件**，哪怕那件已经判不做（缺口列写明判据与重估条件）。按这个口径，
> `P1-43`/`P1-54`/`P1-72` 留在原表 —— 「判不做」不等于「有了」。
> 顺带记一笔旧账：`P1-17`/`P1-69` 当初是按「缺件已裁清即已实现」挪的，比这个口径松；不回退（避免反复搬表），
> 但说明「已实现」里含两种松紧。
>
> **这类漂移机器抓不住**（缺口列是散文，`P5` 只数行数与编号），办法只能是定期回代码复核：
> 下次做的时候，把缺口列里的**每个名词各 grep 一遍**（`readOnlyPrograms`/`examples`/`scrollTop` 都是这样现形的），
> 比通读 28 行快，也只依赖「行里写了什么名字」这一个事实。
> **但这只在名词是代码里的名字时成立**：缺口列里的名字常常是**条目作者起的**或**上游的路径**
> （`typecheck-cache` 就是上游的 `lsp/typecheck-cache.ts`）⇒ 按名字 grep 零命中**不等于不存在**，
> 还得按**概念**再找一遍（`typecheck` ⇒ `scripts/typecheck.ts`）。`P1-13` 正是这么现形的。

> **2026-10-23 第七判**：`P1-13`（LSP 跨进程共享 typecheck 缓存 + 锁）—— 缺口列写「缓存本体
> （`typecheck-cache` 全仓零命中 ⇒ 等于新建）」，**零命中的是上游的路径名，不是这件事**：
>
> - 缓存本体**在本仓**，落点是 `scripts/typecheck.ts`（`tsc --noEmit --incremental --tsBuildInfoFile
>   node_modules/.cache/tsbuildinfo` + `带锁运行`，`G2-56`；`package.json` 的 `typecheck` 早走它，
>   第 13 道闸 `check:entries` 盯着「文档里不许教人绕过」）。实测（本机 2026-10-23）：不带 `--incremental`
>   的**全量** 6.27s / 走共享 buildinfo 的**热**一轮 1.85s —— 跨进程重复付的那笔钱已经被抹掉，
>   再叠一层自研缓存只是第二份真相（失效判定要重写 tsc 的依赖图）。
> - 「在 LSP/dispatch 里跑 typecheck 再缓存」这条路 `spec/c3-lsp.md` 的 `G2-61` 早已裁定不做
>   （宿主是语言服务器；全项目重编的产物还会把工具结果灌满）。
> - 「跨进程共享 **LSP server 进程**」也不做（`TODO.md` 的 `P1-13` 注已带重估条件）：上游 likewise
>   （`claudecode/src/tools/LSPTool/LSPTool.ts` 860 行里 `cache` 零命中）；而且**本机
>   `typescript-language-server` 根本没装**（`which` 空、不在依赖里）⇒ 这条链在日常开发里是空转的，
>   优化一个不出结果的东西没有消费方。
>
> ⇒ 移到「已实现」（码里都有），数字 **58 / 25 / 2 / 0 = 85**（`P5` 闸自洽）。

> **2026-10-23 第八判**：`P1-29` 的「`serve`/`mcp` 两入口仍只认 env」半边**落地了**（`spec/compaction.md`
> 的「设置面三个入口同源」节）：新增 `cli/src/compact-settings.ts` 的一处读法，`serve` 与 `mcp` 也吃
> 同一份合并读（含项目级 `compaction.*`），TUI 同步换成它；判据 7 条、**变异 3/3 真红**。
> 条目仍留「部分实现」—— 最后一件（**压缩模型可配**）没动，数字不变 **58 / 25 / 2 / 0 = 85**。

> **2026-10-23 第九判**：`P1-77`（就绪探针与状态恢复）—— 缺口列写「startup-ready 一次拉回 queue/current
> （重连后队列恢复）」。`TODO.md` 的 2026-10-21 注把「恢复那一半」核成**服务端有没有读得出的真相**，
> 这次重核**页面这一侧**，逮到两处「把队列当成只有自己会改」的写法（`spec/b3-server.md` 的同名节）：
>
> - 队列面板只在**投递**（`message/user` 带 `inboxId`）时重取，而改/删/切档各是一条 `inbox/*`
>   ⇒ 别的标签页/设备撤掉的项一直挂着；
> - `/events` 的 `EventSource` 重连会补**事件**，但「此刻的队列 / 运行态」有独立入口（`/queue`、
>   `/running`），页面没有 `onopen` ⇒ 重连后一次都没回去问，跑着的回合也不接回 `/live`。
>
> 落法：`queue-sync` 纯函数 `队列可能变了`（投递 + 四个 `inbox/*` 逐个列，不做前缀匹配）+ `render()` 入口**一处**重取；
> `es.onopen` 是**唯一**的「连上就拉回」入口（首连与重连同一条路，不给它加首连守卫）+ `探运行态(name)` 收成一份实现；判据 7 条（含「词表与 `SessionEvent` 联合同源」）、**变异 5/5 真红**（源码预算先省两轮 +19 行后入账，理由在 `scripts/source-budget.json`）。
> 「startup-ready」那半仍是**判不做**（`/health` 的 `ready` 没有读侧：本仓无部署工件，重估条件写在 spec 节里）。
> ⇒ 移到「已实现」（条目要的三件：握手前置 / `ready` 帧 / 一次拉回，码里都有），数字 **59 / 24 / 2 / 0 = 85**。
> 手法补一条：**「恢复」类条目要分两侧核**——服务端读得出真相 ≠ 页面会回去问；缺口列写「重连后 X 会丢」时，
> 先找**客户端的拉取点**（`onopen`/重试/聚焦），再判丢不丢。

> **2026-10-23 第十判**：「部分实现」24 条的**缺口列**做一次**过期清理**（不新增条目判决，只补裁定与指针）。
> 起因是第六/七/九判各撞到一次同一现象：缺口列里一句「零命中」「不做」看着像**待办**，其实早已取过证、
> 或早已落地却没回写 —— 读表的人（含我自己）会照着它重做一遍已驳回的方案。逐条核完 **13 行**要改：
>
> - **早已落地却没回写**（缺口列过期，改「已修」+ 指针）：`P1-26` 的「无法接本地运行时」、`P1-30` 的「尾巴可寻址」、
>   `P1-42` 的回指那一半 —— 三处的取证节分别落在 `spec/provider-probe.md`、`spec/compaction.md`、
>   `spec/session-search.md` 的 2026-10-21 演进。
> - **取证裁过「不做」但缺口列没带裁定**（补「判不做」+ 机械重估条件）：`P1-18` `TOOL_TIMEOUT`、
>   `P1-24` 第二协议、`P1-27` 自动路由、`P1-39` 完美 fork、`P1-49` 三件、`P1-55` LLM 兜底、
>   `P1-60` 错峰/drain、`P1-68` 规则表 —— 每行的触发/重估条件都写成**可复算的一条**（日志计数、事件载荷、
>   出现 ≥N 次某调用），而不是「将来需要时再说」。
> - **本次新裁一条**：`P1-50` 的「council 级聚合预算」**判不做**（`spec/budget.md` 的 2026-10-23 节）。
>   它此前只有结论没证据 —— 这次量了唯一消费方：85 份真日志里 `convene_council` 的**真调用 0 次**，
>   而字面命中 44 份**全部落在 `prompt/system`**（工具定义文本）里。**这条差点被骗**：不按事件 `type`
>   归类就会把「提示里有这个工具名」读成「用过这个工具」。
> - `P1-74` 的缺口列把「排低」写成了「零命中」（像是不做/没做）：实为 `spec/compat-sirius.md` 三态里的
>   **②排低（不是不做）**，触发条件在 `G9-12`。
>
> 数字**不变**：**59 / 24 / 2 / 0 = 85**（这 13 条的缺口件确实都还不存在，「判不做」≠「有了」）。
> 手法补两条：①**缺口列也是文档，会过期** —— 它比结论列更容易腐化，因为「尚未」这个语气会自动把裁定藏起来；
> 判过不做的，必须把「判不做 + 重估条件 + spec 指针」写在缺口列里，否则下一个人会重做。②**「零命中」这种
> 证据要标注它扫的是什么**：`convene_council` 的教训是命中位置本身有信息（`prompt/system` = 定义，不是调用）。

### 已实现（59 条）

| 条目 | 证据 |
|---|---|
| P1-01 编码探测与 charset | `net/charset.ts`（由 `read-file.ts`、`grep-glob.ts`、`web-fetch.ts` 消费）；grep 的 rg 补扫见 `69fbc1f2` |
| P1-02 edit 多级降级寻址 | `agent/tools/edit-core.ts` 的 `字符相似度` + `找最像的段`（四级寻址 + 点名「最像的是第 N-M 行」） |
| P1-03 超时转后台 + 三段式预算 + 命令语义表 | `tools/bash.ts` 的 `已转后台`；`agent/tool-result-budget.ts`；`agent/command-semantics.ts` 的 `interpretNonZeroExit` |
| P1-04 命令策略语言化 | `bash-rules.ts` 的 `{program, args, action}` token 规则 + deny 优先递归；理由随规则走 `规则描述(rule)`；预检 `daluo policy check`；**规则自带自证** `PermissionRule.examples` + `permission-rules.ts` 的 `校验规则自证` + `/permissions` 行上附注（`spec/policy.md` 的「规则自带自证」节，判据 14 条 / 变异 7/7） |
| P1-05 blocklist 解析真实程序 | `agent/policy.ts` 逐段/逐层 argv 递归（`bash -c`/`xargs`/`find -exec` 内层也扫）+ `agent/bash-command-scan.ts` |
| P1-06 审批决策缓存 | `authorization/session-grants.ts` + `policy.ts` 的会话授予（只对可会话记忆的 ask 生效） |
| P1-07 命令前缀推导 | `bash-rules.ts` 的 `tokenizeCommand` + `team/service.ts` 的 program 级匹配 |
| P1-08 规则遮蔽检测与拒绝熔断 | `agent/denial.ts`（计数 + `denialNudgeText` + `denialLoopActive`，3/20 两档）+ `agent/permission-rules.ts` 的 `遮蔽检测`（完全/部分遮蔽，`/permissions` 与 TUI 起手两处呈现） |
| P1-09 Guardian 审查质量 | `agent/guardian.ts` 的 `parseStructured` + `GUARDIAN_VERDICT` 闭集 + review 走 `opts.confirm` 真问 |
| P1-10 escalation 降档 | `agent/escalation.ts` + `authorization/ledger.ts`（撤销即回落，逐次从账本算） |
| P1-11 只读白名单可配 | `policy.ts:114-133` 的 `SAFE_READONLY_PROGRAMS` + `只读白名单()`（**只加不减**：内置九个删不掉）；配置面全链路 `permission.readOnlyPrograms` —— 键 `settings.ts:59`、schema `settings-schema.ts:111`、装配 `cli-shared.ts:488`；用例 `policy.test.ts:554`、`session-setup.test.ts:1090` |
| P1-12 LSP 超时如实标注 / 重启 | `lsp/manager.ts` 三态「诊断/超时/失败」+ `lsp/tools.ts` 死过一次重启一次再试 |
| P1-13 LSP 跨进程 typecheck 缓存 + 锁 | 缓存本体在 `scripts/typecheck.ts`：`tsc --incremental --tsBuildInfoFile node_modules/.cache/tsbuildinfo`（**跨进程共享**）+ `带锁运行` 防交错写坏（`G2-56`），`check:entries` 钉住「文档不许教人绕过」；实测全量 6.27s / 热 1.85s。「在 LSP/dispatch 里跑 typecheck」`spec/c3-lsp.md` 的 `G2-61` 判不做；「共享 LSP server 进程」判不做（上游也没有，本机 server 未装） |
| P1-14 工具两级预算 | `agent/tool-result-budget.ts` 的 `applyBatchAggregate`（A 级 50K / B 级 200K，取 `rawLen` 最大者先落盘） |
| P1-15 续读坐标 | `tools/read-file.ts` 的 `nextOffset`/`totalLines`/`totalTokens` + 接力 hint |
| P1-16 持久 PTY 作为工具面 | `agent/tools/terminal.ts`（open/send/signal/read/close/list）+ `terminal/pty.ts` |
| P1-17 结构化编辑/视图工具 | `str-replace-editor` 的三条命令由 `read_file`（view）/`write_file`（create）/`edit`+`multiedit`（str_replace）分别覆盖，`insert`（按行号）与 `undo_edit` **不做**（行号会漂；改回去就是一条 edit，用户面另有 `daluo rewind`/`session revert`）；`codesearch` 由 `grep`+`glob`+`repo_graph`+`session_search` 覆盖；`notebook-edit` **不做**（`.ipynb` 就是 JSON，`edit` 今天改得动 —— 实测 A/A2/B/C 四形态见 `spec/edit-tool.md` 的 2026-10-23 节），重估条件写在该节 |
| P1-19 重复调用告警 | `agent/repeat-reminder.ts` 的 `DEFAULT_THRESHOLDS [3,5,8]` + 参数预览限长 |
| P1-20 工具 schema 目录 + 完整度闸 | `cli/src/tools.ts` 的 `目录自工具们` + `tools-catalog.test.ts`（导出面 ≡ 装配面） |
| P1-21 溢出多形态识别 | `llm/error-classify.ts`（19 条措辞表 + `EMPTY_BODY_RE` + `OVERFLOW_STATUS`） |
| P1-22 类型化 API 错误分类 | `llm/error-classify.ts` 的 `LlmErrorCategory` 闭集 + `retryable/retryAfterMs/capacity` |
| P1-23 provider 接入前探测 | `llm/probe.ts`（列模型 → 最小补全 → 16×16 纯红 PNG 视觉真测 + 15s 截止） |
| P1-25 生成参数 + include_usage | `llm/client.ts` 的三级取参 + `llm/env.ts` 的 `DALUO_LLM_TEMPERATURE`/`MAX_TOKENS` |
| P1-28 token 计量 / charsPerToken | `session/token-meter.ts` + `llm/env.ts` 三级声明链（已随 `G7-20` 收口） |
| P1-31 压缩降级出声 + 规则摘要内容口径 | `session/compaction.ts` 的 `COMPACTION_WARN_MARK` + `ruleSummary` 回落；2026-10-21 另修了摘要**取错内容**（context 块未排除 / 只取头部 / 上次摘要嵌套，真实会话 6/6 次全是噪音）；保真核验仍不做 |
| P1-32 缓存断点 + 断裂归因 | `llm/cache-breakpoint.ts` + `agent/cache-break.ts` 的 `PromptFingerprint` 逐字段 |
| P1-33 命中率可观测 | `session/cache-observability.ts` 五类 finding（双 TTL 桶未做，注释已写明等消费方） |
| P1-35 静态/动态 system prompt 分块 + 模式指令走消息通道 | `agent/system-prompt.ts` 会话级指令与环境节分流（**会话内不变的**才进静态 system：core / 环境节 / 项目规范 / 按在场工具装配的模块，含静态的 `PLAN_PROMPT` 指引）+ 会变的（`date`、task 附注、动态上下文）走 `agent/context-block.ts`；**会变的模式状态不进 system**——`plan/mode` 只是 fold 自有字段（`session/fold.ts`），进模式后的提醒由 `session/scheduler/steps/plan-guard.ts` 的 nudge 文案走消息通道 |
| P1-36 工具定义字节稳定（动态文案只出现在 tool result） | 运行时归因：`agent/cache-break.ts` 的 `perToolHashes`（description/parameters 拆两半判）+ 静态闸 `scripts/check-tool-definitions.ts`（`check:tool-defs`，第 14 道闸）：`description`（工具级+参数级）里出现 `process`/`Date`/`os` 等环境量就红；禁「只在字符串/注释里提到」骗过 |
| P1-37 记忆 n-gram 检索 + 去重 | `search/gram.ts`（bigram + 单字）+ `search/derived-index.ts`（FTS5）+ `memory/essence-gate.ts` |
| P1-38 记忆注入硬预算 | `agent/tools/memory.ts` 的 `MAX_RECALL_HITS`/`MAX_RECALL_CONTENT_CHARS` + 四类 `memoryType` |
| P1-40 记忆写入安全区 | `memory/essence-gate.ts` 的 `transferableTo`（LLM 不可用 fail-closed）+ `memory/scrub.ts` |
| P1-41 记忆负面清单 | `agent/auto-memory.ts` 的 prompt 显式点名「事件性描述 / 这次改了什么 → reject」 |
| P1-44 派生索引物理形态 | `search/derived-index.ts` 的 `application_id DLS1` + `SCHEMA_VERSION` + 落 `.daluo/index/` |
| P1-45 召回面如实回显 | `agent/tools/session-search.ts` 的「只扫了最近 N 个 / 共 M 个」+ `session/search.ts` |
| P1-47 FTS 查询 OR-join | `search/derived-index.ts` 的 `exprs.join(' OR ')`（与 `scoreDocs` 口径一致） |
| P1-48 workflow 上游注入下游 | `agent/workflow/orchestrator.ts` 的 `ctx.upstream`（按声明依赖顺序） |
| P1-51 子代理并发可配 + 续跑 | `agent/async-agent.ts` 的 `maxConcurrent` + `SubagentLimitError` + `tools/agent-message.ts` |
| P1-52 子代理回传契约 | `agent/run-output.ts` 的 `RunOutput` 契约 + `team/service.ts` 的失败归一 + council 三类失败分开列 |
| P1-57 Team roster / task board / mailbox 持久化 | `team/service.ts` 三件套全经 `log.append` 落事件、从 `log.state.team` 读回投影 |
| P1-58 council 席位失败补偿 | `council/tools.ts` 三类失败可区分 + 法定人数按有效人次 + 单席重试一次 + `council_reconvene` |
| P1-59 ask 全生命周期 | `session/ask-channel.ts` 的 `DEFAULT_ASK_TIMEOUT_MS = 5min` + 到点按拒绝收尾留 `reason:'timeout'`；**遗留项收尾**：`session/stale-asks.ts` 的 `liveAsks`（读侧，过期不算在等）+ `closeStaleAsks`（写侧，`reason:'abandoned'`，runner 开头幂等闭合） |
| P1-61 fork/branch 产品面 | `session/branch-summary.ts`（确定性渲染 + 省略如实标注）+ `session/tree.ts` + `session/revert.ts` |
| P1-62 会话树 | `session/tree.ts`（`forkedFrom` 派生、坏日志成环降级为根并标 `cycle`） |
| P1-63 resume 跨项目/跨 worktree | `cli/src/resume.ts`（本地 → 同仓 worktree 直接续 → 别的项目给 `cd` 指路） |
| P1-66 文件变更订阅驱动 UI | `workspace/watch.ts`（一根一监听扇出多订阅者、各自 seq 游标+静默窗）+ `server/src/ui/page.js` 的 `/watch` SSE |
| P1-67 沙箱拒绝归因 | `agent/tools/sandbox.ts` 的 `看着像沙箱拒绝`（EPERM / sandbox-exec / bwrap 三类）+ `bash.ts` 消费 |
| P1-69 沙箱策略分层 / 网络独立成策略 | **形态已在 + 网络不做**（`spec/sandbox.md` 的 2026-10-23 节）：策略是结构化对象（`SandboxOptions { readOnly, readOnlyRoots, inner, proc }`）、profile 是**编译产物**（SBPL / bwrap args）—— 与上游 `SandboxPolicy` 枚举 → `seatbelt.rs`/`bwrap.rs` 同形；「网络独立成策略对象」上游也**没有**（`network_access` 只是 policy 里的一个字段），本仓差的那一个字段随 `G6-13` 的触发条件一起做 |
| P1-70 外部命令 hook（PreToolUse / PostToolUse） | `hooks/external.ts`（`normalizeHookConfigs` / `runPreToolUseHooks` / `runPostToolUseHooks`，真 spawn `/bin/sh -c`、stdin JSON、exit 2 = block、超时 SIGKILL、stdout 上限）+ `decision-points.ts` 的水位线（`dispatchPreExecute` 改 async：外部 hook → waterfall，`updated_input` 仍过 policy）+ `hooks.commands` 只留用户级（不进项目白名单）+ 三处接线（CLI / server 读设置，MCP 不接并写明理由）；**其余五个事件（SessionStart / UserPromptSubmit / Stop / SubagentStop / PreCompact）不做**，重估条件见 `spec/external-hooks.md` |
| P1-75 非交互输出工程化 | `cli/src/stdout-guard.ts`（NDJSON 守卫）+ `cli/src/output.ts` + `cli/src/exit-codes.ts` |
| P1-76 服务端队列语义 | `server/src/server.ts` 的 `placement: 'steering'\|'queued'` + 409 `busy` + `session/inbox.ts` |
| P1-78 静态门体系 | `package.json` 的 `check` 链（12 道）+ `check-source-budget.ts`（棘轮）+ `check-blind-spots.ts` |
| P1-79 关键技术域 ⟺ 真跑测试 | `scripts/real-path-registry.ts`（10 个域必须表态：真跑 / 条件真跑 / 只能mock+触发条件） + `scripts/check-real-paths.ts`（双向穷尽 + 证据文件存在 + 真跑信号命中，七类违规） |
| P1-80 事故复盘体例 | `spec/postmortem.md` 六段固定 + `postmortem/0001`、`0002`（已随 `G8-20`/`G10-11` 落地） |
| P1-81 「闸必须自证能失败」 | `scripts/check-gates.ts`（G1 三向穷尽 / G2 逐闸真跑必红 + 正控必绿）+ `gate-registry.ts` |
| P1-82 「模型可见 ⟺ 已记录」 | `agent/request-invariant.ts`（独立 `restore` + 全量重放重建再比对，fail loud；opt-in `DALUO_INVARIANTS=1`） |
| P1-84 全自动模式硬边界 | `agent/policy.ts` 的凭据类短名单（私钥族 / 云厂商 / `.env*` / `.netrc` / `.pem`）+ 禁命令清单 |
| P1-85 授权视图与会话级热切 | `cli/src/auth.ts`（已知对象 ∪ 账本键，含没表过态的）+ `authorization/ledger.ts` 的 `authorizationView` |
| P1-77 就绪探针与状态恢复 | `protocol/src/client.ts` 握手前置 + `/watch` 的 `ready` 帧 + SSE `Last-Event-ID` 续取（够不着报 `gap`）+ **页面的「一次拉回」**：`page.js` 的 `队列可能变了`（投递 + `inbox/queued\|edited\|removed\|requeued` 单点重取）+ `es.onopen` 是唯一的「连上就拉回」入口（首连与重连同一条路：`loadQueue()` + `探运行态(name)`）（判据 7 条 / 变异 5/5）；**startup-ready 判不做**（`/health` 的 `ready` 无读侧，重估条件见 `spec/b3-server.md`） |

### 部分实现（24 条）—— 主体在，缺这一两件

| 条目 | 已做 | 缺 |
|---|---|---|
| P1-18 工具协作式 deadline | `tool-dispatch.ts` 的 `runToolWithDeadline`（race + abort）+ `timeout-ladder.ts` 次序校验 | `TOOL_TIMEOUT` 环境作用域化 —— **判不做**（`spec/tool-registry.md` 的 2026-10-21 节）：78 份日志里 dispatch 级超时 **0** 次（`grep -ho '执行超时（[0-9]*ms）'` 零命中），真触发过超时的是 bash（`killed (timeout)` 4 次）⇒ 没有「按会话/项目改工具超时」的现场。**重估**：日志里 `执行超时（` 非零，或用户要求按会话/项目改工具超时 |
| P1-24 多协议适配层 | OpenAI 兼容单一协议 + `llm/probe.ts` | 第二协议 —— **单协议是选择，不是缺口**（`spec/llm-transport.md` 的「多协议适配层」节 + `G7-01`）：OpenAI 兼容面是生态最大公约数（云厂商/网关/本地运行时都给），成本不在「多一条 HTTP 路径」而在**每层双份**。**触发**：真接一个**只提供原生协议**的 provider（Anthropic Messages / Bedrock Converse）⇒ 那时加**一层**适配，先把协议分支从 client 里拆出去 |
| P1-26 本地模型发现 + keyring | `listModels` / `probe.ts` 端点发现 | 本地运行时**已能接**（`baseUrl` 可自由填 + `probe.ts` 端点发现；`spec/provider-probe.md` 的 2026-10-21 节已纠正「接不上」这个前提）；keyring **判不做**（凭据 0600 已挡跨用户读，收益依赖「同用户进程互不设防」）。**重估**：凭据进 dotfiles 同步，或出现多用户共享主机的部署形态 |
| P1-27 模型路由 + 能力卡 | `llm/env.ts` 能力位声明链（vision/charsPerToken/contextWindow） | 自动路由与「从工具调用序列反推任务类型」**判不做**（`spec/session-model.md` 的 2026-10-21 节 + `G7-17`/`G7-19`）：模型**按声明选**（会话/角色/席位各带 `model`），自动路由要先定义「什么算同一类任务」，错了还难查；能力卡的**有用那半已在**（能力位链 + 探测报告）。**触发**：真出现「同一批派活里不同任务类型该用不同模型」的实测，且路由规则**可审计**（谁按什么规则选的） |
| P1-29 压缩可配面 | `compaction-policy.ts` 集中常量 + `sessionCompactBudget` 收 `设置值`：阈值/保留轮数/保留 token/**摘要来源**五件都有设置键（`compaction.*`，设置 > env > 缺省；CLI/TUI 已接）；**项目级设置覆盖**（`<cwd>/.daluo/settings.json` + `可项目级键` 白名单 12 键，默认拒绝） | 压缩模型（摘要沿用会话模型）；~~`serve`/`mcp` 两入口仍只认 env~~ —— **2026-10-23 已收口**：`cli/src/compact-settings.ts` 一处读法，三入口同源（含项目级 `compaction.*`），判据 7 条 / 变异 3/3，见 `spec/compaction.md` 的同源节 |
| P1-34 分项 prompt 预算与定向截断 | 两层硬上限（`context-block.ts` 每块 4000 字符、`result-budget` 的工具结果统一预算）+ 整体阈值压缩；**「量」那一格 2026-10-22 已补**（`prompt/system.toolsChars` + `measureSessionTokens` 的分项 `overhead`，屏上同时印两半） | 分项配额表 + 定向截断 —— **2026-10-23 实测驳回（形态不对）**：静态开销上界 48.9k 字符 ≈ 24k tok，占峰值 prompt **2.8%**、占百 k 级会话 21.5%（上界），而它**不可裁**（砍工具定义 = 砍能力）；可裁的只有历史，历史已有整体压缩 ⇒ 正确形态是「按需装配」（capability 机制已在），不是运行时配额。数据与重估条件见 `spec/token-meter.md` 的 `G1-36` 实测结论 |
| P1-30 压缩尾部保留与边界 | `compaction.ts` 的 `keepMessages`/`keepTokens` 取小 + `shadowedToolCallIds` 记账 | 尾巴可寻址 **2026-10-21 已修**（`spec/compaction.md` 的「压缩边界给模型**一个坐标**」节：摘要里给可寻址坐标，模型能自己回看原文）；`boundary-archive.ts` **判不做**（把被折叠段落另存一份 = 同一份事实的第二份真相，压错不可回，见 `G1-34` 的触发条件） |
| P1-39 记忆提取复用主前缀缓存 | `auto-memory.ts` 复用 run 的 llm + 传「现有记忆防重复」 | 完美 fork **判不做**（`spec/a4-memory.md` 的 `G4-16` + 2026-10-21 演进节）：本仓提取是**小的专用调用**、根本不发主前缀，而「完美 fork」的前提正是「要发同一段前缀」（那是 0.1× **一个大数**）；原题的**账**已先落地（提取那次调用单列可见）。**重估**：提取成本在 `daluo usage` 里占大头 ⇒ 那时比「大前缀×0.1 vs 小提示×1」的总账 |
| P1-42 检索结果结构化回指 | `session/search.ts` 的 `renderHits`（`[role] file#seq — snippet`） | citation 块 **判不做**（`spec/session-search.md` 的 2026-10-21 节）：这个输出的消费方是**模型的文本**，`file#seq` 已能回指到 `--resume`，改结构化 JSON 只会让模型多读约一倍 token 去解析；**触发**：出现**程序化**消费方（TUI/server 把命中当结构化 citation 回前端） |
| P1-43 逃逸防御的 NFKC 那半 | symlink 与 `..`（`bash-escape.ts` 的 `canonicalize` + `isWithinDir`） | 路径侧 NFKC —— **判不做，且做了有害**（内核不做兼容归一、`canonicalize` 已取内核真答案；判定前归一反而造出「查的名字 ≠ 真实文件」的缝。**理由早已写在 `spec/policy.md` 的「路径判定按真身」节末（2026-10-21）**，本次是独立复推同一个结论；重估条件也挂在那节「有人新增路径归一化时」） |
| P1-46 检索 IDF 与时间衰减 | `search.ts` 的 ts 降序次级排序 + role 加权 | IDF **与**时间衰减 —— **两轮取证后均不做**：IDF 的契约障碍（现可解）之外还有真语料反例，衰减属产品判断。见 `spec/session-search.md` 两条演进节的重估条件 |
| P1-49 workflow 重试/journal/resume | 失败级联 skipped + 中断如实标注 + `workflow/start\|end` 可回放 | per-node 重试 / journal 缓存 / 精确 resume **均判不做**（`spec/workflow.md` 的「编排的**真实使用面**」节）：日志里 `workflow` 调用 **0** 次；且有方向性风险（同 DAG 自动复用 = 静默拿陈旧结果，显式 opt-in 又没人走）。**重估**：≥5 次 `workflow` 调用且 ≥1 次有 `workflow/start` 无 `workflow/end` ⇒ 那时给工具加**显式** `resumeFrom` |
| P1-50 编排预算闸 | `agent/budget.ts`（四维优雅停）+ member/并发/席位上限 | council 级聚合预算 **判不做**（`spec/budget.md` 的 2026-10-23 节）：席位上限 + 每席 `memberBudget` 两档已在，最坏花费 = N × 单席上限（装配期算得出）；议会**真调用 0 次** —— 85 份日志里 `convene_council` 只出现在 `prompt/system`（工具定义文本）里。**重估**：出现真议会调用（`prompt/system` **之外**的事件）且被嫌贵/慢 ⇒ 先看 `maxRounds: 1` 够不够 |
| P1-53 阶段间契约 | `llm/structured.ts` + `SeatContributionSchema` + `GUARDIAN_VERDICT`（单一源）+ **候选档位**（`仅整段`/`含围栏`）+ `结构化角色登记` 4 行 + 第 15 道闸 `check:structured` | **口径修正**：原「三层降级解析」描述错位——真缺陷是 council 手抄的第二份解析比共用实现**更宽**，两份答案分叉。现按角色风险面显式分档（安全闸 `仅整段`，council `含围栏`），「全文最外层 JSON」档取证后不做（fail-open） |
| P1-54 工具调用级 guard | schema 入参校验 + 规则链 + deny 优先 | 角色白名单**已在**（`tools/subagent.ts:48-88` 收窄成真工具集 + `runner.ts:669` 的 `restrict()`，`spec/subagent-roles.md` R9）；只剩 seat 一维，**判不做**（席位没有独立白名单的消费方，议会实测 0 次） |
| P1-55 确定性 host 校验 | `recheck-gate.ts`、`evidence-gate.ts`、`wave-gate.ts`、`false-green.ts`（零 LLM） | LLM 兜底**判不做**（`spec/workflow.md` 同节）：机械门误红样本为 **0**（`__evidence_missing__`/`__verify_not_reproduced__` 作事件载荷零命中），而「请 LLM 再审」这条职责已由独立验证子代理 `verify_work` 承担（真用过 32 次）；把确定性判定换成**可被说服的**判定，在误红为零时是纯代价。**重估**：出现 ≥1 次机械门误红 |
| P1-56 单轮 Arbiter | `council/plan.ts` 的 `aggregateCouncil`/`resolveConflictsWithRebuttals`；单轮档已是现成旋钮（`maxRounds: 1`，`council_compile_plan` 缺省就是 1） | 独立「便宜的单轮裁定点」**判不做**（`spec/council.md` 的 `G5-28` + 2026-10-23 复核节）：实测 86 份日志 / 1377 次工具调用里，**团队模式开着**的 44 份会话共 1118 次调用，议会 **0** 次、`subagent` 1 次 ⇒ 「议会太贵」这个前提没有现场；重估两档（议会真被用起来且嫌贵 ⇒ 走单轮档；需要「没有 team 的第二意见」⇒ 先看 `subagent`） |
| P1-60 并发执行器聚合抛错 | `tool-dispatch.ts` 的 `mapWithConcurrency`（有界保序，worker 不提前抛） | 启动错峰与显式 drain **判不做**（`spec/workflow.md` 的「缺的两半」+ `TODO.md` 的 `P1-60` 注）：`Promise.all` 给**每个** promise 都挂了处理器 ⇒「其余 worker 的拒绝变 unhandled」实测不成立；并发上限 10、启动是微秒级 ⇒ 没有启动风暴。判据改成**阳性对照**（`tool-dispatch-limits.test.ts` 让 4 个 worker 同时抛、断言进程级零 unhandled）。**重估**：出现「一次致命错把同批其它 node 产出也丢了」或「瞬时起满并发打爆上游限流」的实测 |
| P1-64 SQLite 事件序列索引 | `derived-index.ts` 的 FTS5 派生索引（可丢弃） | 事件**序列**索引 —— **实测不需要**，见下节「实测驳回」 |
| P1-65 增量投影缝与 watermark | `event-log.ts` 的 `foldEvent` + `shared-snapshot.ts`（结构共享 + 单调 revision） | fold 侧 watermark 持久缓存 —— **实测不需要**，见下节「实测驳回」 |
| P1-68 沙箱失败规则表达力 | 探针真跑生产 profile 并按退出码判可用（修掉「探针过、生产挂」的假可用） | 上游那张 `RunnerFailureRule` 规则表 **判不做**（`spec/sandbox.md` 的「沙箱失败规则的表达力」节）：三样已拆在两处表达（探针自定判负码 `UNSHARE_FENCE_FAILED`、`isProcMountFailure` 双正则同时命中且不命中就 fail-closed、真跑生产 profile 形状的产物），而规则表更难被证伪（「信息行」是主观的）。**触发**：真出现「某个 runner 的输出计数解析不出来、只能靠签名判」的实例 |
| P1-71 企业级集中配置与审计 | `settings/settings-schema.ts` + `ledger.ts` 的可审计决定（来源 + 时刻）；审计事实链已全在事件日志/账本里（`ask/requested`+`ask/answered`、`POLICY_DENY_CODE`、账本 `at`+`source`+`history`、`daluo auth ls`、`daluo log --export` 字节级导出、行级校验和） | 组织级策略层与审计**独立出口**均**判不做**（`spec/policy.md` 的 `G6-75`/`G6-36` + 2026-10-23 复核节）：缺的只是「跨会话按安全相关性过滤」这一层，而真实使用面是 86 份日志 / 4137 事件里 `ask` 仅 **3** 次、账本 **0** 条；两档各带重估条件 |
| P1-72 TUI 产品面 | `tui/mouse.ts`（SGR 1006 + 1000h）、`tui/theme.ts`、`tui/panels.ts`、**滚动回溯本体已在**（`screen.ts:120/657-671` 的 `scrollTop`/`follow`/`detachedTotal` + `app.ts:633-641` 滚轮与 `PgUp` 同源 + `panel.ts` 开窗 + `body-search.ts` 消息区搜索） | 分页 / 插件化 sidebar / 可配 keybind —— **判不做**（产品层暂停；sidebar 落点登记在 `spec/plugin-ui.md:114`，keybind 的上游形状是 `src/keybindings/` 13 个文件 + `/keybindings` 命令，属新功能不是修缺口） |
| P1-74 IDE/SDK 嵌入形态 | SDK 工厂 + 内存 session + 传输抽象分层 + **ACP 最小面（2026-11-20：`daluo acp` JSON-RPC over stdio）** | 契约层的 IDE 侧对接与 ACP 完整面（loadSession / fs / terminal / request_permission）—— **排低（不是不做）**（`spec/compat-sirius.md` 的三态登记 + `G9-12`）：本仓集成面是 **CLI + HTTP/SSE + MCP**，接 IDE 用 MCP 就够，不必再造一套协议 + 生成式客户端。**触发**：真出现「IDE 需要 MCP 表达不了的能力（细粒度 diff 应用、光标上下文）」的实例 ⇒ 先看 MCP 的扩展点 |

### 真未实现（2 条）

| 条目 | 现状 |
|---|---|
| P1-73 桌面端机制面 | 已落地：Web（`packages/web/` 21+ 组件）、内嵌终端（`/terminal*` + Dock）、GoalBar、**多会话标签（2026-11-20 会话页签条）**；仍缺：Cockpit / SideChat / Rewind（Web 侧）/ 语音 / 系统集成（electron/tauri） |
| P1-83 CI | `.github/` 已于 2026-11-10 删除；唯一自动闸是 `.husky/pre-commit`（CI 撤销是用户决定，非代码问题） |

### 待人工判断（0 条 + 1 条横切说明）

| 条目 | 拿不准的点 |
|---|---|
| P1-84/85 之外的「会话级热切」 | `session-grants` + `policy.ts` + `escalation.revoke` 都在，但「切档时重检**在跑中**的调用」这一缝没找到；`terminal.ts` 有会话钉档，判不了是否覆盖原意 |

### 实测驳回（2026-10-21）：两条「恢复慢」的前提不成立

`P1-64`/`P1-65` 的动机都写着「fold 是全量重放，会话多时恢复变慢 / 恢复成本的主要来源」。
**实测（本仓真实会话，`~/.daluo` 之外的 `.daluo/sessions/`）**：

| 会话文件 | 体积 | 事件数 | `JSON.parse` | `foldSession` |
|---|---|---|---|---|
| `s-1792399693122` | 2.97MB | 1587 | 8.2ms | **0.9ms** |
| `s-1792380188402` | 0.90MB | 258 | 2.3ms | 0.3ms |
| `s-1792385116632` | 0.56MB | 298 | 2.5ms | 0.2ms |

`foldSession` 是纯内存对象折叠，最大的会话也只 **0.9ms**；瓶颈（如果有）在 `JSON.parse`（8.2ms），
而那是**读日志本身**的成本，索引和 watermark 都省不掉它。

**结论**：这两条缺的那半**不做**。真需要优化恢复速度时，第一步该量的是「启动路径里除了 parse
和 fold 还花了什么」（进程启动、插件装载、settings 读取、索引重建），而不是给 fold 加缓存 ——
给真相层的折叠加缓存，失效判据写错的代价（读到旧状态）远大于 9ms。

（复现：上面那份临时脚本的思路是 `readFileSync` → 逐行 `JSON.parse`（**跳过首行 `{"$daluoFormat":1}` 格式头**）
→ `foldSession(events)`，各段 `performance.now()` 夹。）

### 怎么复现这份结论

复核是「对代码取证据」，不是对 `spec/` 取声称。抽查任一行的办法：
按证据列里的 `文件:符号` 直接 `rg`，能命中即为「在」。若要重核全族：
先用 `grep -cE '^\- \[ \] \*\*P1-' TODO.md` 取条目数，再按本表逐行核对 —— 与 `check:ledger`
的 P1 计数口径互不影响（ledger 只数 G / S / P0 三族的 `[x]`）。

---

## 为什么这样切

1. **先把“能不能信”做稳**  
   会话、日志、观测、工程门，是一切能力的地基。
2. **再做“省钱、省时间、少返工”**  
   上下文、工具语义、压缩、检索，是最直接的质量和成本杠杆。
3. **再做“会不会漂移”**  
   记忆、长期一致性、伏笔账本，决定能不能跑长任务。
4. **然后才是“能不能并行、能不能交付”**  
   编排和子代理要建立在前三层之上。
5. **安全和 provider 紧随其后**  
   越晚做，返工越大。
6. **产品壳最后补**  
   UI、桌面、IDE、SDK 都不该先于核心语义稳定。

---

## 7 条工作流

### 1. 执行与治理底座

- **源组**：G3 + G8 + G10
- **条目数**：97
- **目标**：让一次 run 的日志、恢复、观测和门禁都**可信**。

**第一批可开工**：
- `G3-07` 行级校验和 + 首批同步落盘 + 批写窗口 ✅（2026-09-21 已落；见 `spec/jsonl-store.md`）
- `G3-08` 原子写 + 崩溃残留 tmp 回收 ✅（2026-09-21 已落；见 `spec/atomic-file.md`）
- `G3-31` “先落盘，失败则内存与 seq 都不前进” ✅（2026-09-21 复核通过：`appendLines` fsync 成功后才推内存，失败回滚）
- `G8-04` 缓存指标观测 ✅（2026-09-21 已落；见 `spec/cache-observability.md`）
- `G10-08` 完整度门（扫 stub / 留口 / 待实现） ✅（2026-09-21 已落；见 `spec/completeness-gate.md`） · `G10-05` 源码预算棘轮（单文件体积，红线 800 + 点名巨石 ceiling 只降不升） ✅（2026-10-09 已落，`b222fe2`；见 `spec/source-budget.md`） · `G3-34` 单事件体积上限（默认 64 KiB 控制型 + 覆盖表 12 个载荷型 2 MiB，口径 = 落盘行字节） ✅（2026-10-09 已落，`5f47922`；见 `spec/event-size-limit.md`） · `G8-25` 崩溃修复的可观测性（旁路账本 `<sessionFile>.repairs` + `daluo log --repairs` + server 列表 `repaired: true`） ✅（2026-10-09 已落，`aabd254`；见 `spec/repair-observability.md`） · `G3-35` 没有第二真相（派生索引不被路径读取的机械守卫） ✅（2026-10-09 已落，`ca84b04`；见 `spec/no-second-truth.md`） · `G3-39` 会话真相 = 事件日志的端到端验收（只读 `replayFile` + 规范 `renderSession`；`daluo ls`/`usage` 不再改文件） ✅（2026-10-10 已落，`3682d6d`；见 `spec/session-replay.md`） · `G3-36` 进程内状态逐条声明豁免（模块级可变绑定注册表 + 双向穷尽守卫） ✅（2026-10-10 已落，`90b0622`；见 `spec/in-process-state.md`） · `G3-38` 损坏行 fail loud（读真相的路径注册表 + 双向穷尽守卫；`daluo ls`/`usage` 末行残行不再静默） ✅（2026-10-10 已落，`712e10c`；见 `spec/corruption-policy.md`） · `G3-32`+`G8-24` 记录器绝不抛（旁路写失败 → 降级 + 出声、绝不抛；写盘调用点分类表 + 双向穷尽守卫） ✅（2026-10-10 已落，`eb445d3`；见 `spec/side-channel-fail-safe.md`） · `G3-30`+`G3-09` JSONL 落盘纪律（一次 write + 一次 sync + 版本头单一来源 + 失败必 close + `JSONL_LOGS` 注册表与双向穷尽守卫） ✅（2026-10-12 已落，`7236b42`；见 `spec/jsonl-io-discipline.md`） · `G8-07`+`G8-08` `daluo doctor`（环境健康检查 + 日志落点，一条只读命令；六项三态、只 `fail` 影响退出码；零副作用） ✅（2026-10-12 已落，`f2e76c1`；见 `spec/doctor.md`） · `G10-04` 架构守卫测试（跨包依赖方向机械守卫：五条判定 P0–P4 + 棘轮 P5 + 内建自检 + 扫描面下限） ✅（2026-10-12 已落，`ad44ad9`；见 `spec/architecture-guard.md`；`G10-12` 同片 **2/3 落**） · `G10-13` 「规则必红过」机械化（闸的闸：注册表 6 条各带夹具构造器 + 四条判定 G1 三向穷尽 / G2 逐闸真跑红 / G3 退出码分档 / G4 注册表下限；零位移、6 个既有闸一字未动） ✅（2026-10-12 已落，`2503d35`；见 `spec/gate-red-proof.md`） · `G3-13` 影子 git 快照 · 并发不丢（按键串行 `byKey` + 打点失败出声；`tool-dispatch.ts` 一字未动） ✅（2026-10-12 已落，`8a6047b`；见 `spec/workspace-rewind.md` 硬约束④） · `G8-26` 会话日志导出的 CLI 薄壳（`daluo log --export`，字节原样 + 独立字节口） ✅（2026-10-13 已落，`e2f7877`；见 `spec/session-export.md` 演进） · `G10-19`+`G10-20` 测试盲区登记表（条件跳过点账本 + 双向穷尽闸：AST 抽 `skipIf`/`ctx.skip`、注释不算；未登记/僵尸/空表态/落点缺/冒烟当闸五类判违规） ✅（2026-10-13 已落；见 `spec/test-blind-spots.md`） · `G8-20`+`G10-11` 事故复盘体例（固定六段 + 时间线每条一个可机验证据标记 + 归档冻结；首篇 `postmortem/0001-*`） ✅（2026-10-13 已落；见 `spec/postmortem.md`） · `G8-10`+`G8-11`+`G8-23`+`G8-27`+`G8-29`+`G10-30`+`G10-32` 七条定论（形态不同 / 能力在；两处真 drift 更正） ✅（2026-10-13 第 25 批；见 `TODO.md`）

**完成判据**：
- 每次会话可恢复、可审计、可解释；
- 至少 3 条观测命令或指标出口；
- 新增门禁都能用“违规样本 → 变红”证明自己有效。

---

### 2. 上下文与工具经济

- **源组**：G1 + G2
- **条目数**：115
- **目标**：让模型**少读错、少重跑、少烧 token**。

**第一批可开工**：
- `G1-04` 缓存断裂归因 ✅（2026-09-21 已落；见 `spec/llm-transport.md` 演进节）
- `G1-26` token 预算来源分级 ✅（2026-09-21 已落；见 `spec/compaction.md` 与 `spec/streaming.md` 的演进节）
- `G1-32` reclaim 闸 ✅（2026-09-21 已落；见 `spec/compaction.md` 演进节）
- `G2-20` 命令退出码语义表 ✅（2026-09-21 已落；见 `spec/tools.md` Further Notes「退出码不是布尔」）
- `G2-32` 按 token 预算的读 + 精确续读坐标 ✅（2026-09-21 已落；见 `spec/result-budget.md` §6）

**完成判据**：
- 能回答“这次为什么没命中缓存”；
- 常见日志、测试、读文件场景不再盲目重跑；
- 工具结果预算、截断、续读都能被模型理解。

---

### 3. 记忆与长期一致性

- **源组**：G4
- **条目数**：50
- **目标**：让长期任务**不失忆、不漂移、不幻觉成事实**。

**第一批可开工（5/5 已落，2026-09-21~22；见 `spec/a4-memory.md` 与 `spec/agent-runner.md` 的演进节）**：
- `G4-01` 记忆准入闸 ✅（结构性硬闸：答不出「可迁移到哪」降级为拒；写路径只写 admitted；解析失败 fail-closed）
- `G4-04` invalidate-don't-delete ✅ **+ 授权轴**（`memory/authorization.ts`：按项目/全局可授权可撤销、缺省放行、撤销即三工具 + 自动提取一律拒；`daluo memory [ls|revoke|grant]` 是它的写入方；设置损坏 ⇒ fail-closed）
- `G4-19` 溯源即准入 ✅（`origin`＝依据什么：会话 id+seq 或用户要求；**无源拒写**；出处**随调用注入**，不是进程级单例）
- `G4-38` 未兑现承诺账本 ✅（纯状态机 plant/resolve/abandon/checkBroken；从 `todo/update` 日志推导；「轮」= 用户消息数；提醒走 `context/injected` 且**从日志去重**）
- `G4-40` 主观质量 → 可计算漂移指标 ✅（7 形态维零词表特征 → 归一化 → `1−余弦`；语言单列；基线固定首 N；读侧出口）

**完成判据**：
- 每条记忆都能溯源；
- 无源、低置信、过期信息不能进长期记忆；
- 长任务的关键承诺能被追踪到“已兑现 / 未兑现 / 断线”。

---

### 4. 编排与交付

- **源组**：G5
- **条目数**：60
- **目标**：让并行和多代理**真正能交付**，而不是多一层不确定性。

**第一批可开工**（⚠️ 本节的 `G5-xx` 是**路线图自己的编号**，与 `TODO.md` 的 G5 条目号**不同**；
落地时以 `TODO.md` 条目为准并回填 hash）：
- `G5-01` 子代理独立 worker 会话 —— **已落（2026-09-23；先勘察后收口，非照名目重造）**：三骨架**实测核验**（真 `AgentRunner` 跑一轮，比父/子两侧**请求体**与两侧**事件日志**）——①独立上下文窗口（子自带 `sessionId`/`logFile`/轮次预算，子的首次请求不含父对话）②独立工具集（工厂工具不在装配目录 ⇒ 单层防递归在请求体上可见）③只回最终结果（父的下一轮请求里只有子的最终 reply）。判据 +5（`core/test/agent/subagent-worker-session.test.ts`）、变异 4 条真红；三处未覆盖如实记（窗口尺寸不随子模型走 → 新登记 TODO `G5-57`；子代理无专属系统提示 → 与 TODO `G5-09` 同处；skills 不继承）。详见 `spec/a3-subagent.md` 演进节
- `G5-04` 子代理并发上限与槽位规则 —— **已落（`659941d`）**（默认 20 + env 可配 + 超限 fail loud + 终态释放槽位 + 只约束后台；判据 +8）
- `G5-12` worktree 隔离 —— **两半都落**：会话级（原语 `workspace/worktree.ts` + `daluo worktree` CLI，`d68473e`，判据 +16，见 `spec/workspace-worktree.md`）+ 子代理级（`isolation: 'worktree'`，`8c5cbdc`，`TODO.md` 的 `G5-07`，判据 +7，见 `spec/a3-subagent.md` 演进节）。**「两半」之外还有一处有意不做**：**Agent Team 成员**共享 cwd，隔离走**声明式 `writeScopes`**（任务级写作用域 + 重叠告警，2026-09-12 已落，`TODO.md:670`）——`spec/agent-team.md` 的 Out of Scope「**不做 worktree 隔离**」是**两家共识的决策**，不是欠账，别读成「还差一半」
- `G5-14` 交付验证硬门 + 假绿检测 —— **假绿那半已落（`92d7297`；`TODO.md` 的 `G5-48` + `P0-04` 部分，
  `spec/a2-plan-goal.md` A2b-7）**；硬门族**第一件「证据门」已落（2026-09-23，`402659f`）**：
  `workflow` node 执行后由主控读**子会话日志**（`EventLog.restore(logFile).snapshot()`，复用 `completion-guard`
  的 `inspectVerification`/`lastMutatedFiles` 同源表）机械提取证据——改过非文档文件却无**真通过**验证
  ⇒ node 判 `failed` + `subagent/report` 落 `__evidence_missing__` + 下游由 `runWorkflow` 既有级联 `skipped`
  （判据 +4、变异 4 条真红，见 `spec/workflow.md` 演进节）；**第二件「波间门」已落（2026-09-23，`8216457`）**：
  `WorkflowNodeSchema` 新增可选 `verify`（波 = **每轮批次**，不新增严格分波），波边界由**主控自己**经既有 bash
  工具**真跑**该波声明的命令（形状闸不匹配 ⇒ 留痕不执行、也不拦；`isGenuinePass` 判通过，与完成门/证据门同源），
  不过 ⇒ 余下未运行的 node 全 `skipped` 收尾；注入式 seam 落在 `runWorkflow`（调度器仍是纯函数）、末波不评估、
  自愈复评有界一次（判据 ★6、变异 6 条真红，见 `spec/workflow.md` 演进节）；同笔收口 `TODO.md` 的 `G5-52`
  「逐波验收」半；**第三件「复现门」已落（2026-09-23，`57a250f`）**：证据门只证明「worker 自己**跑过并通过**」
  ——本门拿证据门已算出的 `verifiedBy`（worker 自报通过的那条命令，天然验证形状、零新增提取）由**主控经既有
  bash 工具亲手再跑一遍**（执行器与波间门**同一份**注入），不可复现 ⇒ node 判 `failed` + 落
  `__verify_not_reproduced__` + 下游级联 `skipped`；挂在 **node 粒度** ⇒ 顺带覆盖波间门够不到的**末波**
  （单 node 工作流此前无任何主控侧执行门）；只读 node 不重跑（对齐上游 `worker-write-gate.ts:71-74`）、
  未注入执行器不跑不拦；有界修复一轮如实 defer（判据 ★6、变异 6 条真红 + kill-matrix 实测核对，
  见 `spec/workflow.md` 演进节）；余一件（归因交付门，依赖三本账 ⇒ 不可移植）未做
- `G5-15` 停顿 / 死锁治理 —— **看门狗续跑配额那一件已落**（`4c0da77`；`TODO.md` 的 `P0-03` 第三件：策略 + 子代理消费方，判据 +13、变异 6 条，见 `spec/stall-watchdog.md`）；**静默阈值按规模推导那一件也已落**（三桶封顶 + 重试窗 + 上界 + 可解释分项；判据 +8）；**超时开枪次序那一件也已落**（按链校验 + 严格晚于 + grace，顺带修掉「看门狗 120s == LLM 首字节 120s」的竞态；`920e604`，判据 +10，见 `spec/timeout-ladder.md`）；**其余一件（turn 心跳硬顶）也已落**（`spec/turn-heartbeat.md`；`P0-03` 四件齐）。CLI/TUI 侧接线仍未做

**完成判据**：
- 并行不会互相覆盖文件；
- 每个子代理有明确资源上限；
- “exit 0 但 0 测试跑过”能被识别为假绿。

> 第三条判据**已满足**（2026-09-22，`G5-48`）：`exit 0` 不再等于验过——`agent/false-green.ts`
> 的可审计模式表 + 事件级 `tool/result.falseGreen` + 完成门拒收并点名。

---

### 5. 权限与安全

- **源组**：G6（75 条）+ **S 批**（2026-09-22「安全边界横向实读（12 家 × 三面）」新增 7 条，见 `spec/compat-security.md`）
- **条目数**：75 + 7 = **82**
- **目标**：把“能力”和“边界”分开，**权限不靠猜**；并且让**授权本身成为对象**（可枚举、可撤销、有作用域、有来源）。

**第一批可开工**：
- `G6-12` 命令策略语言化
- `G6-20` 规则遮蔽检测
- `G6-32` 全自动模式下的硬边界
- `G6-38` per-command / whole-process 沙箱作用域
- `G6-68` 项目信任门

**S 批（安全边界实读，2026-09-22 登记；一句话结论：真正的分野不在「有没有闸」，而在「授权是不是一个可撤销、有作用域、有来源的对象」）**：

| 条目 | 一句话 | 参考 |
|---|---|---|
| `S-01` | **授权成为可枚举、可逐项撤销的对象**（合成 Tianshu 的聚合页 + pi 的三态 × 两作用域）✅ **已落（`spec/authorization.md`）** | `pi/core/trust-manager.ts:66-96`、`spec/compat-security.md` §1/§2.1 |
| `S-02` | ask 增 **`modify`（改后批准）**+ 选项由请求方给出 ✅ **已落（2026-09-23，`spec/permission-response.md`）** | `ZCode/.../zcode-protocol/index.ts:1385-1412`、`bootstrap/src/permission-options.ts:37-102` |
| `S-03` | **`riskLevel` 四档上到 wire**（请求方声明）✅ **已落（2026-09-24，`d64a4a3`，`spec/permission-response.md`）** | 同 `S-02` |
| `S-04` | bash 命令策略**结构化**：去壳 + 参数语义分类 + 高危根命令表（正对 `DEFAULT_FORBIDDEN` 5 条子串的浅点）✅ **已落（2026-09-24，`d4a7dba`，`spec/policy.md`）** | `ZCode/.../bash-command-permission-policy.ts:1-40` |
| `S-05` | 把 pi 的两句定性补进本仓文档 ✅ **已落（`c6aee1f`）** | `pi/docs/security.md:35,37` |
| `S-06` | 子代理权限的 **provenance 上 wire**（parent/child session + toolCallId）✅ **已落（2026-09-28，`41783b7`，`spec/permission-provenance.md`）** | `ZCode/.../zcode-protocol/index.ts:154-166` |
| `S-07` | **环境脱敏**：前台 `execFile` 与后台 `spawn` 原都不传 `env` ⇒ 子进程继承完整父环境；对齐 dsh 的 `scrubbedParentEnv()`（drop `*KEY*/*SECRET*/*TOKEN*/*PASSWORD*`）✅ **已落（`becadeb`）** | `F-dsh-sirius.md:167-174` |

**本批先做的两条**：`S-07`（**安全**且**小**：一次「不传 env」就是实打实的收口，判据可直测子进程看不到密钥）**已落**；
`S-01`（把授权收成对象——它同时是 `G4-04` 授权轴的**通用化**：记忆已是可授权对象，档位/规则还不是）**也已落**
（`spec/authorization.md`：通用账本三态 × 两作用域 × 来源 + 存量迁移 + `daluo auth` + 两个真消费方
（记忆工具面 / env 放行真进子进程）+ 会话内档位提升成为账本对象且可撤销；判据 52 条、变异 7 条全真红）。
**`S-02` 也已落**（2026-09-23，`spec/permission-response.md`）：ask 四态 + 选项由请求方声明 + 会话授予落
`S-01` 的账本（**第二个真写入方**：会话作用域不再是「档位提升」这一处单点特例）+ 改后批准重过 policy 且**有界**；
服务端 `/answer` 收 `optionId`/`modifiedInput`、新增 `/grants` 两条（可枚举 + 幂等撤销）；
判据 39 条、变异 19 条全真红。**踩到一条语义性回归**：`askPermission` 无条件挂上会把调用方**显式注入的 `askUser`
接缝静默顶掉**（症状是那个用例从断言失败变 30s 超时）⇒ 修成「显式优先逐字遵守」。
**`S-03` 也已落**（2026-09-24，`spec/permission-response.md` 演进节）：闭集 `low|medium|high|critical` 逐字对齐
参考 + 声明点收在 policy 的 `问()`（唯一一处，11 个 ask 生成点填档）+ **裸跑升一档**（无后端时批准即无约束
执行 ⇒ `critical` 唯一生产者）+ 两个真消费方（投影 `critical` 砍 `allow-session` / UI `data-risk` 分层）；
wire 五段只增不改、`askUser` 旧布尔路不带档；**不改 ask/allow 判定**（有意不抄参考的「按档判定」）。
判据 22 条 + 变异 6 条全真红。
**`S-04` 也已落**（2026-09-24，`d4a7dba`，`spec/policy.md` 演进节）：**实测**出「同一语义 20 种写法在缺省
`danger-full` 档下全是 `allow`」的三种形态（包装绕过 10 / 复合分段 6 / 内层不可见 4），新增
`agent/bash-command-scan.ts`（段 = `{raw, 层, program, 提权, 动态, 内层}`，包装链与内层深度上限 2），
**复用** `bash-escape.ts` 的段切分与段内分词（本片只加 `export`、**零位移**）；`policy.ts` 三处接线
（新增 `匹配规则段` 逐段/逐层/递归 + **deny 优先** · 档位 gate 改「**整条命令都干净**才算只读安全」·
禁命令子串门与逃逸门**逐字不动**）；**两条判定方向相反**：deny 侧放宽、allow 侧收紧。
判据 **59 条**（**先红 `39 failed | 20 passed`**）+ 变异 **9 条**全真红 + `kill-matrix` 实测核对。
**`S-06` 也已落**（2026-09-28，`41783b7`，`spec/permission-provenance.md`）：本片最重要的一步是**先实测缺口**
（真 `AgentRunner` + 脚本化 `LlmClient` + 真 policy `ask` 规则，探针与逐字输出在 `.scratch/s-06-2026-09-24/`）
——发现缺口比原记的**更大**：子代理不是「缺 provenance」，而是**根本没有权限通道**（命中 `ask` 静默 fail-safe
拒：父运行的 `askPermission` 被调用 **0 次**、主/子两个日志都没有 `ask/requested`），而 team peer 显式继承同一批
通道 ⇒ **能力面不对称**。收口：①`runSubagent` 显式继承 `askUser`/`askPermission`/`sessionGrants`（**对齐 peer
已有口径，不是新发明**）；②**请求来源**落事件（闭集三态 + `agentId`/`agentType?`/`description?`/`childSessionId`/
`parentSessionId`/`parentToolCallId?`，**请求方声明、没声明就不带**——同一段代码把「没声明来源」与「来源非法」
分成两种失败）；③四个派活工具（`subagent`/`workflow`/`spawn_teammate`/`wake_member`）标 `toolCallScoped` ⇒ dispatch
注入**本次调用**的 id；④UI 审批条来源徽章。判据 **10 条**（**先红 `5 failed | 4 passed`**）+ 变异 **17 条**全真红
+ `kill-matrix` 实测核对。**S 批 7/7 全落 ⇒ 工作流⑤ 可结。**

**完成判据**：
- 规则可自证、可解释、可预检；
- 未授信项目不能自动拿到完整能力面；
- 全自动模式仍有硬边界。

---

### 6. Provider 与模型工程

- **源组**：G7
- **条目数**：33
- **目标**：让多模型、多协议、多错误形态**不再靠手调**。

**第一批可开工**：
- `G7-03` 请求体生成参数 ✅ **已落（2026-09-28，`b8724df`，`spec/llm-transport.md` 演进节）**
- `G7-05` 类型化 API 错误分类 ✅ **已落（2026-09-28，`c00cc2b`，`spec/llm-errors.md`）**
- `G7-08` 溢出识别 + 不重试 ✅ **已落（2026-09-28，同笔）**
- `G7-10` provider-probe ✅ **已落（2026-09-29，`df1f1be`，`spec/provider-probe.md` 演进节）**
- `G7-20` token 计量与计价服务 ✅ **已落（2026-09-29，`9b71417`，`spec/token-meter.md` 演进节）**
  —— **合并片**：同笔收口 `G1-50` / `P1-28`（三条记录同一件事）

**另（不属本批，2026-09-28 勘察时纠正）**：`G7-04` 流式 `stream_options.include_usage` 已于 **2026-09-21 随 `G1-26`**
落地（`packages/core/src/llm/client.ts:637-641` + `env.ts` 的 `DALUO_LLM_STREAM_USAGE` 旋钮 +
`core/test/llm/streaming.test.ts`「★ 请求体带 `stream_options.include_usage`」判据）—— `TODO.md` 原记「现状：无」是
**陈旧漏勾**，本次一并纠正。

**首批第一片两条已落（2026-09-28，`c00cc2b`）**：**实测**出旧实现是 `status===400` 硬门 + 一条 5 支泛式正则 ⇒
**19 条真实措辞漏判 8 条**（`input token count … exceeds the maximum` / `maximum prompt length is N` /
`reduce the length of the messages` / `exceeds the limit of N` / `exceeded model token limit` /
`context_length_exceeded` / `request entity too large` / `model_context_window_exceeded`），
漏判即落到上抛分支 ⇒ **run 直接崩**而不是走「压缩后重试」；**413 完全不认**；
「判定溢出 ⇒ 不重试」只是「400 恰不在重试集合里」的**副作用**（改一行集合就能让它变成
「同一份超长上下文重发 N 次」，而**没有任何测试会红**）；分类是**状态码布尔**，重试循环 / 模型 fallback /
溢出恢复三处各自再认一遍，CLI 还在 `packages/cli/src/errors.ts` 按**类名 + 文案正则再猜一遍**
（流式 watchdog 那条 `LlmTimeoutError` 文案里**没有 timeout 字样**——真事故咬过的形状）。收口：
**单张分类表** `packages/core/src/llm/error-classify.ts`（`{category, retryable, retryAfterMs?, capacity}`）
+ **19 条正则** + `{400,413}` 状态门 + **空 body 特例** + **「溢出 ⇒ 不重试」显式表态且有判据**；
**类别闭集只收有真消费方的**，参考（codex / 天枢）里的 `Quota` / `CyberPolicy` / `Misalignment` /
`shouldReconnect` / `stripImages` **不发明**（Out of Scope 带重启条件）；CLI 消费分类结果
（`rate-limit` / `auth` 两档，**退出码不变**）。判据 19 条（**先红 `3 failed | 22 passed`**）+
变异 **15 条全真红** + `kill-matrix` 实测核对；`client.ts` / `abort.ts` / `request-step.ts` /
`streaming.test.ts` 四处接线**零位移**（前者 8 处 `file:line` 引用全部继续有效）。

**首批第二片 `G7-03` 已落（2026-09-28，`b8724df`）**：**实测**出请求组体只有
`{ model, messages, stream, tools?, stream_options? }`，全仓 `max_tokens` / `tool_choice` / `parallel_tool_calls`
**0 命中**、`temperature` 只出现在一条错误分类判据的字面量里 ⇒ **用户与上层都无法控制输出长度与温度**。
后果不是「少一个旋钮」，而是三处本该定型的调用在裸奔：压缩摘要（`request-step.ts`）传了 tools 却**只靠指令**约束
不调用（真调了 ⇒ 正文拿不到 ⇒ 回落 `ruleSummary`，**降级路径被当成正常路径**）、guardian（`guardian.ts:84`）
**一个 options 都不传**（安全门判定**不可复现**）、auto-memory 只传 signal（抽取长度无界）。收口：`complete` /
`completeStream` 的 options 加 `maxTokens?` / `temperature?` / `toolChoice?: 'none'|'auto'|'required'`（**按位显式接收**）；
**三级取** per-call > `LlmoConfig.generation` > 不发，**逐键**合并，**只写设过的键**（判「设没设」一律 `!== undefined`
—— `temperature: 0` 有意义）；摘要 `{toolChoice:'none'}` + guardian `{temperature:0}` 两条真消费方接线；
env 旋钮 + CLI `resolveLlmEnv`（**逐键枚举**，漏键即空壳）同步。`parallel_tool_calls` **不发明**（本仓
`tool-dispatch.ts:557` 自己就是有界并行）⇒ Out of Scope 带重启条件。判据 19 条（**先红 `13 failed | 3 passed`**，
通过的三条全是阴性对照）+ CLI 3 条 + 变异 **15 条全真红**（kill-matrix 实测核对）；`client.ts` / `guardian.ts`
**零位移**（被引用的 14 个行号逐行核对一字不差）。

**首批第三片 `G7-10` 已落（2026-09-29，`df1f1be`）**：**实测**出原状是「有（浅）」—— 只有
`LlmClient.listModels()`（`client.ts:295-322`）与它唯一的真消费方 `POST /provider/test`（UI「测连通」），
即**只探 `GET {baseUrl}/models`**；全仓 `src/` 里内置探针图与 `/v1?` 路径指引 **0 命中**。危害不是「少一次
探测」：**「列得出模型」≠「这把 key 能出话」** —— 网关/聚合站可以公开列模型而 key 无额度/未开通，型号名
写错也照样列得出来（清单可能几百条）⇒ 用户点「测试连接」看到「通」，保存后第一次真跑才发现不通；
「这个模型能不能看图」更是只能靠猜。收口：`packages/core/src/llm/probe.ts` 的 `probeProvider(llm, options)`，
**纯编排**走 `LlmClient` 公开面（不新增传输层）—— 清单 → **最小补全**（`max_tokens: 8` + `"hi"` +
`stream: true`）→ **视觉真测**（内置 16×16 纯红 PNG，**逐字取参考那张**且**独立解码复算为真**：PNG 魔数 /
79 字节 / IHDR 16×16 / 位深 8 / 色彩类型 2（真彩）/ 非隔行 / 解压 784 = (16×3+1)×16 / 像素集合
`{(255,0,0)}`）；报告字段 `models` / `modelsOk` / `completionOk` / `probedModel` / `latencyMs` /
`visionTested` / `visionAnswer` / `visionGroundTruth` / `errors`。**型号选取** = 点名 > 提供方声明的 >
清单里第一个启用的（三个都没有 ⇒ 跳过补全并**如实报原因**）；**只给 404 补人话**（「路径可能不对」+
「baseUrl 是不是少了 `/v1?`」）而**不引入分类维度**（`G7-05` 的闭集只收有**机器**消费方 —— 重试 / 等待 /
换模型 —— 的类别，「接入路径写错」是给人看的）。两个真消费方：`POST /provider/test` **破坏性升级**
（`ok = modelsOk && completionOk`；`server.ts` 接线**零位移** 11+/11−，53 处 `file:line` 引用继续有效）
与 UI 设置页（结果按报告**分解显示** + **每模型行加「视觉真测」行内动作** —— 型号由**点哪一行**决定，
草稿未保存也能测）。**与参考相反的口径正面登记**：参考判「非 SSE 200 = 失败 + 给缺 `/v1?` 指引」，
而本仓 `completeStream`（`client.ts:386-423`）**已有判据钉着**「网关不认 stream ⇒ 退回非流式解析让用户
照样拿到回复」⇒ 本片**算成功**（取舍写在 spec §边界，不为了对齐参考去打架）。判据：core `probe.test.ts`
**13 条**（含**解码核验常量本身**那条 —— 钉的是「这张图真的是 16×16 纯红」，不是「常量等于自己」）+
server `ui.test.ts`（**4 份逐字重复**的测连通用例收成 1 份 + 净 **65 → 64 条**）+ `ui-dsh-metrics.test.ts`
结构断言；变异 **10 条全真红**。⚠️ **如实记：M8 首版存活** —— 把 `ok = modelsOk && completionOk` 退回
`modelsOk` 时**0 红**（首版只测「两半都成」与「清单就失败」，成功用例里两半都真 ⇒ 区分不出来）；补上
「**只有一半成 ⇒ 不通**」那一格后才真红（教训：**合取式判定的判据必须覆盖「A 真 B 假」**）。
**顺带登记两处不在本片射程的缺陷**：`server.ts:2382` 起有一段 `/provider/test` **死代码**（路由
`path: '/provider'` 按**段精确匹配** ⇒ 永不执行；且与活块**逐字相同**）⇒ 另开一片；`spec/web-ui.md`
决策 64 那句「传输层只有文本 part、**没有图像输入**（无 `image_url`）」**当时就写错了**（`image_url`
part 一直在类型里，`client.ts:18`）⇒ 本片更正（当年真缺的是「产品请求要不要带图」的**声明位**，一直缺的是
「它到底会不会看图」的**实测** —— 能力**推导**归 `G7-19`，写进 Out of Scope）。

**首批第四片 `G7-20` 已落（2026-09-29，`9b71417`）—— 合并片（`≈ G1-50 ≈ P1-28`）**：**实测**出
「锚定重放」的两半在本仓早就存在，但**散在四处**（`context-budget.ts:162` 的来源分级锚点、`usage.ts` 的
`sumUsage` 累计、`token-estimator.ts` 的 EMA 自校准），而**缺三样**：① 没有任何一处能把「锚点 / 表层 / 总账」
**一起**交出来；② **「当前压力」口径**（UI 那边拿「最近一次请求的 `promptTokens`」当分子 ⇒ 锚点一失效就还是旧数）；
③ **UI 上看得见**（老会话没实测时 chip 干脆不画）。收口：`session/token-meter.ts` 的 `TokenMeasurement`
**单一快照**（`measureTokens` 单次折叠、**纯函数不改输入**；`measureSessionTokens` 读侧重构走
`foldToLlmMessages(foldSession(events))`）+ `charsPerToken` **三级声明链**（每模型表 > 提供方级 >
`DALUO_LLM_CHARS_PER_TOKEN`；缺省 4；坏值 **fail loud**；上限 64）+ **三个真消费方**（`GET /tokens` 新端点、
`daluo usage`「当前压力」行、Web UI 上下文 chip）。**两处零位移决策**：`GET /tokens` **排在校验表末尾**
（`git diff -U0` 只剩 import 与表末尾两处 hunk ⇒ `1436–3853` 区间引用**零位移**）；「日志不带工具定义全文」
这条理由**只写 spec、不写 `server.ts` 注释**（写进去就多一行、就会位移）。⚠️ **读侧「首条恒 system」是真坑**：
老日志没有 `prompt/system` 事件时首条仍是**空 system**，否则 `slice(1)` 会把首条真历史误排掉（变异 M7 专打这一格）。
判据：core `token-meter.test.ts` **19 条** + `env.test.ts` **22 条** + `provider-models.test.ts` **19 条** +
server `token-meter.test.ts` **4 条** + cli `usage.test.ts` **8 条**（5 → 8）；变异 **16 条全真红**
（本次补上 0 号**基线自检**）。⚠️ **如实记**：会话内 `npm run check` 那趟 `9 failed` = 7 条本机**嵌套 seatbelt**
环境项 + 1 条 `server.test.ts` 的 **409→404 前置 race**（HEAD 基线**同红同断言**）+ 2 条负载/broker 项；
而**同一工作树**的独立全量 `npx vitest run` 是 **`3581 passed | 7 skipped` / 0 failed / 43s** ⇒ 环境项，非本片回归。

**完成判据**：
- 请求参数可显式配置（✅ 2026-09-28，`b8724df`）；
- 每类错误都有类型化处理，而不是字符串猜；
- 新 provider 接入前能被统一探测和评分 —— **探测 ✅（2026-09-29，`df1f1be`）**；「评分」（多提供商行为对齐的 conformance scorecard）= `G7-11`，**未落**。

---

### 7. 产品壳与集成

- **源组**：G9
- **条目数**：55
- **目标**：把已经稳下来的能力**交到用户手里**。

**第一批可开工**：
- ✅ `G9-02` 结构化输出（**已落 2026-09-29，`676238d`**；`spec/cli-structured-output.md`：三档 `--output-format`，**流 ≡ 日志**，事件行复用存储层 `serializeEvent`；`RunOutput.sessionId` 必填）
- ✅ `G9-03` 退出码规范（**已落 2026-09-29，`1211397`**；`spec/b1-cli.md` §演进：输入错误 `42` / 轮数超限 `53` 单列，码表收成 `exit-codes.ts` 单一来源）
- ✅ `G9-06` 非交互 NDJSON 输出卫生守卫（**已落 2026-10-08，`9173287`**；`spec/cli-stdout-guard.md`：包 `process.stdout.write`，非 JSON 行改道 stderr 并打 `[stdout-guard]`；`text` 档不装）
- ✅ `G9-10` HTTP API 作为主集成面（**已落 2026-10-08，`3b47caf`，收口片**；serve / 认证 / SSE / 错误语义均已存在 ⇒ 补「**Bearer 走通真业务端点**」判据 + 校正陈旧记账；端点 **65 `any` + 2 `public`**；`spec/b3-server.md` §演进）
- ✅ `G9-14` SDK 工厂 + 内存 session + 事件订阅（**已落 2026-10-08，`7c399f1`**；`spec/embedding-sdk.md`：新 `session/log-ref.ts`（日志引用唯一处）+ `EventLog` 认内存标签（`restore` 分派 / `createInMemory` / `adoptInMemoryLog` / `append` 跳落盘）+ `writer-lock` no-op + 新 `session/agent-session.ts`（`createAgentSession` + 会话级 `subscribe`）；**零位移** `runner.ts`；策展面 +7 符号、快照 **355 → 362**；判据 20 条、变异 11/11 真红）

**非首批（已落）**：
- ✅ `G9-17` 会话树 / 分支 / 分支摘要（**已落 2026-10-08，`b54fdc7`**；`spec/session-tree.md`：把 `forkedFrom` 读成**跨会话血缘树**（`sessionTree`/`childrenOf`：**孤儿当 root**、环标 `cycle`、按 `file` 排）+ 新事件 `session/branch-summary`（`fork` 带**被放弃路径**，`fold` 折 `[分支摘要]`）+ CLI `children`/`tree`/`fork --summarize`；公开面 **362 → 366**；先红 20/36、变异 17/17 真红）
- ✅ `G9-16` 扩展面显式二分：事件只读观察 vs hook 可改执行（**已落 2026-10-08，`40e24bf`**；`spec/extension-surface.md`：两面的**载体本就在**（观察面 `snapshot()`/`onAppend`/`subscribe`/SSE；执行面 5 个 cordis 决策点），缺的是**声明与判据** —— probe 实测观察者与 `snapshot()[i]` 同引用、改一字段即改坏内存日志真相 ⇒ `append` 进日志即**深冻结** + `restore` 同走 + `snapshot()` 交出冻结拷贝 ⇒「只读」在**运行时**成立；**不改执行面**（决策点仍是唯一可变缝）；**零位移** `event-log.ts`（8 处行号引用一字未动）；公开面 **不变（仍 366）**；先红 6/10、变异 8/8 真红）
- ✅ `G9-15` 分层包 + 传输抽象（**已落 2026-10-08，`11d839b`**；`spec/framed-transport.md`：新包 `@daluo/protocol`（零依赖）—— 4 字节大端长度前缀 + 增量 `FrameDecoder`（超上限**读载荷前**就拒 / `end()` 半个帧即抛 / 失败粘住 / 一 push 可吐多帧）+ 传输三张脸（客户端与载体**同款工厂**）+ JSON 消息（**流式与非流式同一条路**）+ 传输中立客户端 + `attachFramedCarrier`（双向字节流 ↔ **任意** `(Request)=>Promise<Response>`）；**不改 `@daluo/server` 一行源码**；**线格式只有一个组合点** `encodeFramedMessage`；判据 29 条（先红 27）、变异 13/13 真红）

**完成判据**：
- 能被脚本、CI、IDE、SDK 稳定消费；
- 非交互路径不再把 UI 噪声混进 stdout；
- 集成面有明确契约和错误语义。

---

## 怎么开工（固定节奏）

1. **一次只选一个工作流**  
   不要跨主题并行。
2. **从“第一批可开工”里挑 1–3 条**  
   每条都要求能在一个小片里闭环。
3. **同一次提交里做齐四件事**  
   - 实现
   - spec
   - 测试
   - 变异验证
4. **完成后再勾 `TODO.md`**  
   不留“后续接”。
5. **每完成 10–20 条，回看一次路线图**  
   重新排下一批，避免机械刷清单。

---

## 不要做

- 不要把这 485 条重新抄一遍。
- 不要跳过变异验证。
- 不要把“功能名有了”当成“能力有了”。
- 不要为了 UI 先牺牲核心语义。
- 不要让 roadmap 变成第二份 TODO 清单。
