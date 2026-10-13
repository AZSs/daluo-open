# Agent Parity Roadmap

## 这份文件是什么

把 `TODO.md` 里的对标差距（**485 条全量 + 2026-09-22 新增的 S 批 7 条**），按主题收敛成 **7 条可执行工作流**。

- `TODO.md` 保留原始明细和勾选状态。
- 这份文件只做两件事：
  1. 告诉你**该先做哪一块**；
  2. 给每一块**第一批可开工的具体条目**。
- 不复制全部 485 条，避免两份清单漂移。

## 当前基线

- 总条目：**495**（487 条全量差距 + 2026-09-22 新增的 **S 批 7 条**安全边界实读待办 + 2026-09-23 新增的 `G5-57`）
- 已完成：**85**（64 + `S-05` + `S-07` + **`S-01` 授权对象化（通用账本 + `daluo auth` + 两个真消费方 + 档位提升可撤销）** + **`S-02` 改后批准 + 选项由请求方给出（ask 四态 + 会话授予落账本 + 改后重检）** + **`S-03` `riskLevel` 四档上 wire（请求方声明 + 裸跑升档 + `critical` 砍会话档 + UI 分层）** + **`S-04` bash 命令「段 + 去壳」分析（包装 / 复合 / 内层三种绕过收口）** + **`S-06` 子代理权限的 provenance 上 wire（通道继承 + 来源闭集三态 + `toolCallScoped` + UI 来源徽章）** + `G5-48` 假绿检测 + `G5-04` 子代理并发上限 + `G3-26` worktree 隔离原语与 CLI + `G5-07` 子代理隔离 + `P0-13` 两半齐 + **`P0-03` 停顿/死锁治理四件套齐** + **`G5-01` 子代理独立 worker 会话（三骨架**实测核验**后收口，非重造）** + **`G7-05` 类型化 API 错误分类**（单张分类表 + 三个消费位改读投影；类别闭集只收有消费方的） + **`G7-08` 上下文溢出多形态识别**（19 条正则 + `{400,413}` 门 + 空 body 特例）+ 判定溢出则不重试 + **`G7-03` 请求体生成参数**（`maxTokens`/`temperature`/`toolChoice` 三级取、**只写设过的键**；三处真消费方接线） + **`G7-04` 流式 `stream_options.include_usage`**（2026-09-21 随 `G1-26` 落，原记账漏勾，2026-09-28 纠正） + **`G7-10` provider-probe 接入前探测**（`spec/provider-probe.md`，`df1f1be`：清单 → 最小补全 → **视觉真测**三步，**「列得出模型」≠「这把 key 能出话」**） + **`G7-20` 重放感知的 token 计量与计价服务**（`spec/token-meter.md`，`9b71417`：**一份** `TokenMeasurement` 单一快照（`{ logRevision, baseline: 'usage'|'estimated', surfaceDeltaTokens（**有符号**）, totalTokens, surfaceTokens, nodes[] }`）+ `charsPerToken` 三级声明链（每模型表 > 提供方级 > `DALUO_LLM_CHARS_PER_TOKEN`，缺省 4，坏值 fail loud）+ **三个真消费方**（`GET /tokens` 新端点 / `daluo usage` 的「当前压力」行 / Web UI 上下文 chip「**分子优先实测、其次快照**」）；**合并收口**了与它重复的 `G1-50`、`P1-28` —— 三条记录同一件事，只造一份实现） + **`G9-03` 退出码规范化**（`spec/b1-cli.md`，`1211397`：码表收成**单一来源** `EXIT`（`ok` 0 / `error` 1 / `config` 3 / `corrupt` 4 / `input` 42 / `turnLimit` 53 / `interrupted` 130）；输入错误 **`2` → `42`**、轮数超限 **`1` → `53`** 单列；55 处源码 + 41 条测试断言 + 5 处注释；**零位移**守住 `spec/llm-errors.md:16` 引用的 `b1-cli.md:42-46`） + **`G9-02` 结构化输出**（`spec/cli-structured-output.md`，`676238d`：三档 `--output-format` `text|json|stream-json`，`text` 缺省**行为逐字不变**；**流 ≡ 日志**——`stream-json` 的事件行复用存储层的 `serializeEvent`，与日志那一行**逐字相同**（含 `$sha256`，唯一例外是首行版本头）；接缝 `EventLog.onAppend` → `RunInput.onEvent` → 写行，只流**本次进程新写入**的事件；结构化两档 `日志:` 与模型增量**都改走 stderr**；`result` 字段 snake_case 且 `is_error` 与退出码**同源**；**破坏性变更唯一一处** = `RunOutput.sessionId` **必填**（6 个测试替身 31 处补字段，`api-surface.json` 未变）；判据 **24 条**、变异 **9 条全真红**） + **`G9-06` 非交互 stdout 卫生守卫**（`spec/cli-stdout-guard.md`，`9173287`：包 `process.stdout.write`，逐行判定，**JSON 对象**逐字透传、非 JSON 行改道 stderr 并打 `[stdout-guard]`；`text` 档不装 ⇒ 人读输出逐字不变；判据 **11 条**、变异 **10 条全真红**） + **`G9-10` HTTP API 主集成面**（`3b47caf` 2026-10-08，**收口片**：serve / 认证（cookie + Bearer 双通道）/ SSE / 错误语义**都已落地且有判据** ⇒ 只把事实收拢成契约 + 补一条「**Bearer 走通真业务端点拿真数据**」判据 + 一次校正陈旧记账；端点档位 **65 `any` + 2 `public`**、两通道同口径、401 自带 Bearer 指路；判据 **18 条**、变异 **8 条全真红**，**无先红**） + **`G9-14` 可嵌入的最小面（工厂 + 内存 session + 会话级订阅）**（`spec/embedding-sdk.md`，`7c399f1` 2026-10-08：新 `session/log-ref.ts`（日志引用唯一处）+ `EventLog` 认内存标签（`restore` 分派 / `createInMemory` / `adoptInMemoryLog` / `append` 跳落盘）+ `writer-lock` no-op + 新 `session/agent-session.ts`（`createAgentSession` 同步工厂 + 会话级 `subscribe`，订一次跨多次 run）；**零位移** `runner.ts` 一字未动；策展面 +7 符号、快照 **355 → 362**；判据 **20 条**（先红 **8/8**）、变异 **11/11 全真红**） + **`G9-17` 会话树 / 分支 / 分支摘要**（`spec/session-tree.md`，`b54fdc7` 2026-10-08：`forkedFrom` 读成**跨会话血缘树**（`sessionTree`/`childrenOf`：**孤儿当 root**、环标 `cycle`、按 `file` 排）+ 新事件 `session/branch-summary`（`fork` 带**被放弃路径**、`fold` 折 `[分支摘要]`）+ CLI `children`/`tree`/`fork --summarize` + UI 过程行带出处；公开面 **362 → 366**；先红 **20/36**、变异 **17/17 全真红**） + **`G9-16` 扩展面显式二分**（`spec/extension-surface.md`，`40e24bf` 2026-10-08：**「事件只读观察」从编译期 `readonly` 变成运行时事实** —— 勘察实测两个面的**载体都在**（观察面 `snapshot()`/`onAppend`/`subscribe`/SSE；执行面 5 个 cordis 决策点），缺的是**声明与判据**；probe 实测观察者拿到的与 `snapshot()[i]` **同引用**、改一个字段即改坏内存日志真相（磁盘是另一份 ⇒ 静默分叉）、快照数组还能 `push` ⇒ `append` 进日志即**深冻结** + `restore` 同走一遍 + `snapshot()` 交出冻结拷贝；**不改执行面**（决策点仍是唯一可变缝）；**零位移** `event-log.ts`（8 处行号引用一字未动）；公开面 **不变（仍 366）**；先红 **6/10**、变异 **8/8 全真红**） + **`G9-15` 分层包 + 传输抽象**（`spec/framed-transport.md`，`11d839b` 2026-10-08：新包 **`@daluo/protocol`**（零依赖）—— 4 字节**大端**长度前缀 + 增量 `FrameDecoder`（一帧跨多次 push / 一 push 多帧 / 三终态 / **失败粘住** / 超上限**读载荷前**就拒 / `end()` 半个帧即抛）、传输三张脸（`ByteTransport`/`ByteTransportHandlers`/`ByteTransportFactory`，客户端与载体**同款工厂**）、JSON 消息（`hello`/`request`/`cancel` ↔ `hello`/`hello_error`/`response_start`/`chunk`/`end`/`fail`，**流式与非流式同一条路**）、传输中立客户端（`fetch`/`stream` 自动等握手）、`attachFramedCarrier`（双向字节流 ↔ **任意** `(Request)=>Promise<Response>`）；**不改 `@daluo/server` 一行源码**（`createDaluoFetch` 一字未动 ⇒ 既有 `server.ts:<行号>` 引用零风险）；**载荷用 JSON、不自造 CBOR**（与上游有意不同：编码与分帧正交，无消费方不铺空壳）；**线格式只有一个组合点** `encodeFramedMessage`（开发中实测踩过漏 `encodeFrame` ⇒ 对端把 `{"ty` 当长度、握手刚开口就断开）；判据 **29 条**（分帧 10 / 消息 6 / 客户端 10 / 端到端 3——**真消费方**：真会话 → 载体 → 客户端，全程分帧字节），先红 **27**、变异 **13/13 真红**；顺带收紧 `scripts/check-docs-site.ts` 的「引用不在基准」口径 + 补自测）；`TODO.md` 的对应段实时可查） + **`G3-10` 反向 JSONL 扫描器 + `daluo log` 尾部检视**（`spec/session-log-inspect.md`，`7537e34` 2026-10-09：`readTailEvents` 从文件尾按 64 KiB 反向块读、攒够 n 条即停 ⇒ **开销与 n 成正比、与文件大小无关**；真消费方 `daluo log`（`--lines` 非法 ⇒ 42、显式会话不存在 ⇒ 42、损坏 ⇒ 4）；**同源 `P0-28` 合并收口**；判据 **23 条**、先红 **17**、变异 **20/20 真红**；core `jsonl.ts` 走**文末追加**保住既有 `file:line` 零位移） + **`G10-05` 源码预算棘轮**（`spec/source-budget.md`，`b222fe2` 2026-10-09：单文件体积**第一次有机械闸** —— 账本 `scripts/source-budget.json`（红线 800 + 本仓实测 6 个点名巨石 ceiling）+ 闸 `scripts/check-source-budget.ts`（P1 新巨石 / P2 超 ceiling / P3 静默上调（**对照 `HEAD` 那一版账本** = 棘轮语义）/ P4 可收紧只提示；退出码 0/1/2；`--tighten` 只降不增）；受检面写成 glob ⇒ 新包默认入面、**不提供受检面开关**；接进 `npm run check`（`check:budget`）；**零位移**（6 个巨石一行未动）；判据 **11 条**、变异 **15/15 真红**） + **`G3-34` 单事件体积上限（按事件类型可覆盖）+ 事件入队前 JSON 快照**（`spec/event-size-limit.md`，`5f47922` 2026-10-09：事件**第一次有体积纪律** —— 口径 = 落盘那一行的内容字节（`serializeEvent` 去末尾换行、含 `$sha256`）；两档 = 默认 **64 KiB（控制型）+ 覆盖表 12 个载荷型 2 MiB**（依据 52 个真实日志实测：全仓最大单事件 31373 B / 控制型实测 max 978 B）；`EventTooLargeError` 如实带 type+bytes+limit；唯一判定点覆盖**文件档 + 内存档 + 批量 fork 路径**；**不给用户配置开关**（那本身就是绕过口）；判据 **13 条**、变异 **17/17 真红**；零位移 + **`G8-07`+`G8-08` `daluo doctor`（环境健康检查 + 日志落点）**（`spec/doctor.md`，`f2e76c1` 2026-10-12：一条只读命令两节输出；六项三态、只 `fail` 影响退出码（`EXIT.error`=1、不新增码位）；`{ create: false }` ⇒ 零副作用；落点覆盖 `JSONL_LOGS` 每种 kind；判据 14 条、变异 12/12 真红） + **`G10-04` 架构边界闸（跨包依赖方向机械守卫：五条判定 P0–P4 + 棘轮 P5）**（`spec/architecture-guard.md`，`ad44ad9` 2026-10-12：`scripts/check-architecture.ts` + 策略 `scripts/architecture-policy.json`；说明符抽取复用 `code-graph.ts` 的编译器级 `extractFile`（注释是 trivia ⇒ 剥注释由结构保证）；内建自检 + 扫描面下限 + 退出码 0/1/2；**零源码位移**；判据 14 条、变异 12/12 真红；`G10-12` 同片 **2/3 落**） + **`G10-13` 「规则必红过」机械化（闸的闸）**（`spec/gate-red-proof.md`，`2503d35` 2026-10-12：**「新增闸必须证明自己有效」从各自记得变成可机械复核** —— 注册表 `scripts/gate-registry.ts`（6 条，每条带**夹具构造器** `造夹具(根, 注入违规)`）+ 闸的闸 `scripts/check-gates.ts` 四条判定 G1 三向穷尽 / **G2 ★ 逐闸真跑红**（真子进程 + 断言真实退出码；同形合法夹具必 `0` 正控）/ G3 退出码分档 / G4 注册表下限；退出码 0/1/2 + 内建自检；**6 个既有闸一字未动**（零位移，只新增 4 文件 + `package.json` 两处）；判据 18 条（第一节先红 **12/14**、后补 4 格）、变异 **15/15 真红**））
- 待做：**410**（= 495 − 85。**已完成数的口径**：`TODO.md` 里已勾选的条目 —— **G 族 64 + S 批 7 + P0 族 14 = 85**（2026-10-12 复核，可随时照此法重算；数字变了要连 §下一步 一起改）。⚠️ **P1 族不计入**：`TODO.md` 的 85 条 P1 条目**无一勾选**，本口径只认 G / S / P0 三族 —— `P1-28` 虽已随 `G7-20` 落地，仍按惯例**不勾**、只写注记）
- 注（2026-09-23）：`TODO.md` 的 `G5-47` 是**硬门族四件合集**，已落下第一件「**证据门**」（`402659f`）、第二件「**波间门**」（`8216457`）与第三件「**复现门**」（`57a250f`）但该条目**未勾选**（标 **3/4 落**）⇒ **已完成数不因它而变**（该合集仍未勾选；当前基线照上为 **85 / 410**）。同理 **`G10-12`（三件合集）落 2/3**（第三件「锁定唯一构造点」如实不做）⇒ 也**不勾选**、口径不变。别照「多了几个 hash 就该 +1」反推——**只有 `TODO.md` 里打勾的条目才计入已完成数**。

### 七条工作流的总数与归属口径

工作流条目数必须覆盖当前 `TODO.md` 的全部 495 条；其中 **④ G5 是 57 条**，包含新增的 `G5-57`，不能仍写成 56 条。按主题分组重算如下：

| 工作流 | 条目数 | 组成 |
|---|---:|---|
| ① 执行与治理底座 | 108 | G3 40 + G8 30 + G10 38 |
| ② 上下文与工具经济 | 112 | G1 50 + G2 62 |
| ③ 记忆与长期一致性 | 50 | G4 50 |
| ④ 编排与交付 | 57 | G5 57（含 `G5-57`） |
| ⑤ 权限与安全 | 82 | G6 75 + S 批 7 |
| ⑥ Provider 与模型工程 | 31 | G7 31 |
| ⑦ 产品壳与集成 | 55 | G9 55 |
| **合计** | **495** | |

① 的 **24 / 108** 是归属去重后的完成数，不是直接把三个族的勾选数相加：G3 + G8 + G10 的已勾选项原始合计为 28；扣除跨 P0 合并、不得重复计数的 `G3-02`、`G3-04`、`G3-12`，再将工作树隔离 `G3-26` 归入工作流④，得到 **28 - 3 - 1 = 24**。该去重规则是工作流视图专用规则，不能替代 85/495 的权威总条目口径。

### 待办回填审计

- `G3-22` 仍未勾选，但 `G9-17` 已实现同名的会话树、分支与分支摘要能力（见 `spec/session-tree.md`）。在补齐「由 G9-17 合并覆盖」的验收映射前，暂不把它计入 82。
- `G3-37` 的单调 seq、`since` 重放、订阅退订和按 requestId 解答机制均能在现有实现中找到，但尚缺一份覆盖四个子语义的完整端到端验收记录；暂不勾选、不计入 82。

因此当前结论保持不变：七条工作流中，①仍是唯一尚未达到可结/实质收口状态的主工作流；下一片默认继续从①取，先完成上述两条待办的证据归属审计。

**新增并已落（2026-10-13）**：`G7-31` = `G8-30`（成本**观测**）的执行半边 —— **成本预算 `maxCost`（花超就停）**（`c07d67e`，`spec/budget.md` 演进节）：接进既有机制（第四个维度，turns→tokens→**cost**→time），定价表复用 `spec/pricing.md` 的 `pricingFromSettings`；⚠️ 勘察标出的那个静默失效陷阱**已按设计落成 fail loud** —— **设了 `maxCost` 却没有当前模型的定价 ⇒ 装配期抛**（否则成本恒 0、拦截永不触发）。⑥ 的条目数 30 → **31**。

**新增一条（2026-10-13）**：`G8-30` = `G8-26` 拆出的**成本半边**。勘察发现**前置缺口** —— 日志不记「缺省模型」（`session/model-changed` 只在显式切换时写，`server.ts:1868` 是唯一写入点）⇒ 成本**算不出**，硬算会把费用记到错模型上。依赖顺序 = ① 模型身份进日志 → ② 定价表配置（来源**已定：用户配置**，依据 `spec/budget.md:151`）→ ③ 成本聚合；① 的条目数由 107 → **108**。**三段已齐 ⇒ 已勾选（基线 85 / 410）**：段 1 `message/assistant.model`（`c42e8cd`，`spec/session-model.md` 演进节 —— 落法与原计划不同：原拟「会话开始写 `session/model-changed`」，勘察后否决，那会把会话模型**钉死** = 行为变更，改用事件字段）；段 2+3 定价表用户配置 + `daluo usage` 成本列与跨会话费用合计（`e9919b6`，新 `spec/pricing.md`：**没配 ⇒ 整块不出现**、**无定价如实单列不进合计**、缓存命中是 prompt 子集、`reasoningTokens` 不重复计价）。

### 本轮（2026-09-21 ~ 29）已收口的工作流

| 工作流 | 状态 | 落地的条目 |
|---|---|---|
| ② 上下文与工具经济 | 首批 **5/5** | `G1-04` 缓存断裂归因 · `G1-26` token 预算来源分级 · `G1-32` reclaim 闸 · `G2-20` 命令退出码语义表 · `G2-32` 按预算读 + 续读坐标 |
| ③ 记忆与长期一致性 | 首批 **5/5** | `G4-01` 知识准入闸 · `G4-04` invalidate-don't-delete **+ 授权轴**（可授权/可撤销 + `daluo memory` 写入方） · `G4-19` 溯源即准入 · `G4-38` 未兑现承诺账本 · `G4-40` 风格漂移指标 |
| ① 执行与治理底座 | 首批 5/5（早前）**+ 续片十四落** | `G3-07`/`G3-08`/`G3-31`/`G8-04`/`G10-08` · **`G3-10` 反向 JSONL 扫描器 + `daluo log` 尾部检视**（`7537e34`；同源 `P0-28` 合并收口） · **`G10-05` 源码预算棘轮**（`b222fe2`；红线 800 + 6 个点名巨石 ceiling 只降不升） · **`G3-34` 单事件体积上限**（`5f47922`；默认 64 KiB（控制型）+ 覆盖表 12 个载荷型 2 MiB；同源 `P0-29` 合并收口） · **`G8-25` 崩溃修复可观测性**（`aabd254`；旁路账本 `<sessionFile>.repairs` + `daluo log --repairs` + server 列表 `repaired: true`；部分同源 `G3-30`） · **`G3-35` 没有第二真相**（`ca84b04`；派生索引不被真相路径读取的机械守卫，`spec/no-second-truth.md`） · **`G3-39` 会话真相 = 事件日志的端到端验收**（`3682d6d`；只读 `replayFile` + 规范 `renderSession`；`daluo ls`/`usage` 不再改文件） · **`G3-36` 进程内状态逐条声明豁免**（`90b0622`；模块级可变绑定收成可枚举注册表 + 每次 `npm test` 双向穷尽守卫，`spec/in-process-state.md`） · **`G3-38` 损坏行 fail loud**（`712e10c`；读真相的路径 × 损坏策略收成可枚举注册表 + 双向穷尽守卫，`spec/corruption-policy.md`） · **`G3-32`+`G8-24` 记录器绝不抛**（`eb445d3`；旁路写失败**降级 + 出声、绝不抛**，写盘调用点分类表 9 文件 / 11 调用点 + 双向穷尽守卫，`spec/side-channel-fail-safe.md`） · **`G3-30`+`G3-09` JSONL 落盘纪律**（`7236b42`；三种真相日志的落盘/读取纪律收成「**一次 write + 一次 sync**」+ 版本头单一来源 + 失败必 close + `JSONL_LOGS` 注册表与双向穷尽守卫，`spec/jsonl-io-discipline.md`） · **`G8-07`+`G8-08` `daluo doctor`**（`f2e76c1`；环境健康 + 日志落点一条只读命令，六项三态、只 `fail` 影响退出码、零副作用） · **`G10-04` 架构边界闸**（`ad44ad9`；跨包依赖方向第一次有机械守卫 —— P0–P4 五条判定 + **对照 `HEAD`** 的棘轮 P5 + 内建自检 + 扫描面下限；说明符抽取复用 `code-graph.ts` 的编译器级 `extractFile`（剥注释由结构保证）；**零源码位移**；`G10-12` 同片 **2/3 落**、第三件如实不做） · **`G10-13` 闸的闸（「规则必红过」机械化：注册表 6 条各带夹具构造器 + 逐闸真跑断言退出码）**（`2503d35`；`spec/gate-red-proof.md`：新闸漏登记 / 登记了不在 `check` 链 / 声明的违规码与真跑不符 —— 三条都当场红；**零位移**、6 个既有闸一字未动；判据 18 条、变异 15/15 真红） · **`G3-13` 影子 git 快照 · 并发不丢**（`8a6047b`；`spec/workspace-rewind.md` 硬约束④：同一 workspace **并发打点会丢快照**（6 并发 `ok 1 / fail 5`，全死在 `git init` 模板拷贝竞态）＋失败**全无声** ⇒ 按键串行 `keyed-serial.ts`（**排队而非拒绝**）＋打点失败出声 `sideChannelWarn`；判据 +7、变异 8/8 真红；`tool-dispatch.ts` 一字未动） |
| ⑤ 权限与安全（S 批） | **7/7** | `S-05` 边界级别文档 · `S-07` 子进程环境脱敏（前台/后台同一份实现） · **`S-01` 授权对象化**（通用账本三态 × 两作用域 × 来源 + 存量迁移 + `daluo auth` + 两个真消费方 + 档位提升可撤销） · **`S-02` 改后批准 + 选项由请求方给出**（ask 四态「一次/本会话/拒/改后批准」+ 选项表由 policy 声明 + 会话授予落 S-01 账本且可枚举可撤销 + 改后重检有界） · **`S-03` `riskLevel` 四档上 wire**（请求方声明 + 裸跑升一档 + `critical` 砍会话档 + UI `data-risk` 分层） · **`S-04` bash 命令「段 + 去壳」分析**（去壳 + 参数语义分类 + 高危根命令表；包装 / 复合 / 内层三种绕过收口） · **`S-06` 子代理权限的 provenance 上 wire**（通道继承 + 来源闭集三态 + `toolCallScoped` + UI 来源徽章） |
| ④ 编排与交付（G5） | 首批 **4 全落 + 1 半落**（余硬门族**一件**，不可移植） | `G5-01` 子代理独立 worker 会话**三骨架实测核验后收口**（独立上下文窗口 / 独立工具集 / 只回最终结果；判据 +5、变异 4 条真红，见 `spec/a3-subagent.md` 演进节） · `G5-04` 子代理并发上限与槽位规则（`659941d`，判据 +8） · `G5-12` worktree 隔离**两半都落**（会话级原语 + CLI `d68473e`；子代理级 `8c5cbdc` = TODO `G5-07`） · `G5-15` 停顿/死锁治理**四件齐**（`4c0da77` + 静默阈值按规模推导 + `920e604` 超时开枪次序 + turn 心跳硬顶；CLI/TUI 接线未做） · `G5-14` 仅**假绿半落**（`92d7297` = TODO `G5-48`）；硬门族 `G5-47` **3/4 落** —— **证据门**（`402659f`：`workflow` node 改过文件却无真通过验证 ⇒ 判 `failed` + 落 `__evidence_missing__` + 下游级联 `skipped`）+ **波间门**（`8216457`：node 声明可选 `verify` ⇒ 主控在波边界真跑该波命令，不过 ⇒ 余下 node 全 `skipped`）+ **复现门**（`57a250f`：主控拿 worker 自报通过的命令亲手再跑一遍，不可复现 ⇒ node `failed`，挂 node 粒度 ⇒ 覆盖末波），余一件（归因交付门，依赖三本账 ⇒ 不可移植） |
| ⑥ Provider 与模型工程 | 首批 **5/5** ✅ 本工作流可结 | `G7-05` 类型化 API 错误分类（**一张分类表**产出 `{category,retryable,retryAfterMs?,capacity}`，三个消费位改读投影；类别**闭集只收有消费方的 9 类**；CLI 不再猜文案、退出码不变） · `G7-08` 上下文溢出**多形态识别**（**19 条正则** + `{400,413}` 门 + 空 body 特例；「判定溢出 ⇒ 不重试」**首次有判据**）—— 前两者**合成一片**（`spec/llm-errors.md`，`c00cc2b`） · **`G7-03` 请求体生成参数**（`maxTokens`/`temperature`/`toolChoice` **能显式配置**；**三级取** per-call > 配置级 > 不发、**逐键**合并、**只写设过的键**；摘要/guardian 两条真消费方接线；`spec/llm-transport.md`，`b8724df`） · **`G7-10` provider-probe 接入前探测**（**清单 → 最小补全 → 视觉真测**三步；只给 404 补人话（**不引入分类维度**）；两个真消费方（`POST /provider/test` 破坏性升级 + UI 报告分解显示与每模型行「视觉真测」动作）；**「列得出模型」≠「这把 key 能出话」**；`spec/provider-probe.md`，`df1f1be`） · **`G7-20` 重放感知的 token 计量与计价服务**（`spec/token-meter.md`，`9b71417`：**一份** `TokenMeasurement` 单一快照 + `charsPerToken` 三级声明链 + **三个真消费方**（`GET /tokens` / `daluo usage`「当前压力」行 / Web UI 上下文 chip）；**合并收口** `G1-50` / `P1-28`） |

**两轮独立自审（只读对照设计）的产出**：工作流②③ 共 8 笔过了自审轮，抓到 3 严重 + 十余中/轻，
全部逐条处置或**如实登记**（未治项带证据指针，进 `TODO.md` 的「自审追加差距」节）。
自审发现的**共性教训**（值得带进后面几个工作流）：
①「判据看着有、其实没打到改动上」（`M-AY` 首版 0 红、`M-BD` 首版 0 红）⇒ 变异必须打在**真路径**上；
②「同一工作树的并发写」会污染提交归因（当天三次）⇒ 已立规（见 `CLAUDE.md` 开发规范）；
③「快照/投影不该比日志更少见」（复活留痕、裁决留痕）⇒ 审计面要跟日志对齐。

### 下一步（我的推荐顺序）

> ⚠️ **编号**：本节的 `G5-xx` 是**路线图自己的编号**（与 §4「第一批可开工」同一套），**与 `TODO.md` 的 G5
> 条目号不是一回事**——同一串数字在两个文件里指不同条目（例：路线图的 `G5-12` 是 worktree 隔离，
> `TODO.md` 的 `G5-12` 是「内置子代理设计动机成文」）。本节点名 `TODO.md` 的条目时一律写成「TODO `Gx-nn`」。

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
5. **工作流⑦ 产品壳与集成 —— 首批 5/5 全落**（`1211397` 2026-09-29；`676238d` + `9173287` + `3b47caf` + `7c399f1` 2026-10-08）：`G9-03` ✅ **退出码规范化**（码表收成单一来源 `EXIT`；输入错误 **`2` → `42`**、轮数超限 **`1` → `53`** 单列）—— 直接满足 ⑦ 完成判据第三条「集成面有明确契约和错误语义」；`G9-02` ✅ **结构化输出**（`--output-format text|json|stream-json`；`stream-json` 的事件行与日志**逐字相同**，结构化两档 stdout 不再混 UI 噪声）—— 满足第二条；`G9-06` ✅ **NDJSON stdout 卫生守卫**（`spec/cli-stdout-guard.md`，`9173287`：包 `process.stdout.write`，**JSON 对象**逐字透传、非 JSON 行改道 stderr 并打 `[stdout-guard]`；`text` 档不装 ⇒ 人读输出逐字不变）—— 更严地满足第二条「非交互路径不再把 UI 噪声混进 stdout」（自家 `core`/`server` 已无 `console.log`，守卫兜的是**外部依赖库**）。`G9-10` ✅ **HTTP API 主集成面**（`spec/b3-server.md` §演进，`3b47caf`：**收口片** —— serve / 认证 / SSE / 错误语义**都已落地且有判据**，本轮只补一条此前无判据的性质（**Bearer 走通真业务端点拿真数据** —— 此前只有 miss 分支 404 与声明式假路由覆盖）+ 校正四处陈旧记账（`b3-server.md:44/48` 与 `web-transport.md:377` 的「SSE 仍 Out of Scope」已过期；三处「58 条端点」→ **65**；`D§18.1`「表尾 if 链」已归零），端点档位 **65 `any` + 2 `public`**、两通道同口径、401 自带 Bearer 指路；判据 18 条、变异 8 条真红、**无先红**）—— 满足第一条「能被脚本 / CI / IDE / SDK 稳定消费」；`G9-14` ✅ **可嵌入的最小面**（`spec/embedding-sdk.md`，`7c399f1`：新 `session/log-ref.ts`（日志引用唯一处）+ `EventLog` 认内存标签（`restore` 分派 / `createInMemory` / `adoptInMemoryLog` / `append` 跳落盘）+ `writer-lock` no-op + 新 `session/agent-session.ts`（`createAgentSession` 同步工厂 + 会话级 `subscribe`，订一次跨多次 run，订阅者抛错不影响 run）；**不复制装配**（`llm` / `decision` / `tools` 由调用方给）；**零位移** `runner.ts`；策展面 +7 符号、快照 **355 → 362**；判据 20 条（先红 **8/8**）、变异 11/11 真红）—— 把「**进程内**嵌入」补齐（前三片管的是**进程外**消费：非交互 / 结构化输出 / HTTP API）⇒ **⑦ 首批 5/5 全落**；余下 `G9-15`（分层包 + 传输抽象）/ `G9-16`（扩展面二分）不属首批。**非首批已落 `G9-17`**（`spec/session-tree.md`，`b54fdc7` 2026-10-08：会话树 + 分支摘要 —— `forkedFrom` 读成**跨会话血缘树** + `fork` 带**被放弃路径** + CLI `children`/`tree`/`fork --summarize`；公开面 **362 → 366**；先红 20/36、变异 17/17 真红）。**`G9-16` 扩展面显式二分已落**（`spec/extension-surface.md`，`40e24bf`：`append` 进日志即**深冻结** + `restore` 同走 + `snapshot()` 交出冻结拷贝 ⇒ 「只读观察」在**运行时**成立，而决策点仍是唯一可变缝；判据 10 条（**先红 6**）、变异 **8/8 真红**）。**当前基线 62 / 431**（G 族 **41 → 44**）。**`G9-15` 分层包 + 传输抽象已落**（`spec/framed-transport.md`，`11d839b` 2026-10-08：新包 `@daluo/protocol`（分帧 / 传输 seam / 消息 / 客户端 / 载体适配器）—— 「node:http 只是其中一个适配器」从说法变成**第二种载体 + 一个真客户端**；**不改 `@daluo/server` 一行源码**；载荷用 JSON、不自造 CBOR（与上游有意不同：编码与分帧正交，无消费方不铺空壳）；判据 29 条（先红 **27**）、变异 **13/13 全真红**）⇒ **⑦ 全部落完（首批 5/5 + 非首批 3/3），可结**。**开工前一律先勘察**（`G9-03` 实测原状是「有（浅）」、`G9-02` 实测是「无」、`G9-14` 实测「契约深 / 运行时可嵌入面为零」等，**历次都与 `TODO.md` 记的「不确定 / 有（浅）」不符**）。 ⇒ **下一片重排回 ①（第一层地基）**：**`G3-10` 反向 JSONL 扫描器 + `daluo log` 尾部检视** 已落（`spec/session-log-inspect.md`，`7537e34` 2026-10-09；同源 `P0-28` **合并收口**；`readTailEvents` 反向块读 ⇒ 开销与 n 成正比、与文件大小无关；判据 23 条、变异 20/20 真红）。**`G10-05` 源码预算棘轮** 已落（`spec/source-budget.md`，`b222fe2` 2026-10-09：单文件体积**第一次有机械闸** —— 红线 800 + 本仓实测 6 个点名巨石 ceiling 只降不升（**对照 `HEAD` 那一版账本** = 棘轮语义）+ note 流水；接入 `npm run check` 的 `check:budget`；**零位移**；判据 11 条、变异 15/15 真红）。**`G3-34` 单事件体积上限** 已落（`spec/event-size-limit.md`，`5f47922` 2026-10-09：默认 64 KiB（控制型）+ 覆盖表 12 个载荷型 2 MiB；同源 `P0-29` 合并收口；判据 13 条、变异 17/17 真红）。**`G8-25` 崩溃修复的可观测性** 已落（`spec/repair-observability.md`，`aabd254` 2026-10-09：修复动作**第一次留下可查的账** —— 旁路账本 `<sessionFile>.repairs` + `daluo log --repairs` + server 列表 `repaired: true`；**部分同源 `G3-30`**；判据 13 条、变异 20/20 真红）。**`G3-39` 会话真相 = 事件日志的端到端验收** 已落（`spec/session-replay.md`，`3682d6d` 2026-10-10：只读 `replayFile`（`loadEventsDetailed` + `foldSession` 唯一组合点，不修文件 / 不建身份 / 不落盘）+ 规范转写 `renderSession`；**只读命令第一次真的不改文件** —— `daluo ls`（`ls.ts:69`）/ `daluo usage`（`usage.ts:39`）由 `EventLog.restore` 改走 `replayFile`（此前列个目录就把每个崩溃过的会话截断 + 写修复账）；判据 14 条、变异 6/6 真红）。**`G3-36` 进程内状态逐条声明豁免** 已落（`spec/in-process-state.md`，`90b0622` 2026-10-10：`CLAUDE.md:34` 的「进程内运行态必须声明」从**散文自觉**变成「**可枚举的注册表 + 每次 `npm test` 都跑的守卫**」—— 模块级可变绑定 **19 条 / 9 文件**逐条登记 + **双向穷尽**（检测器实测 ⇄ 注册表）+ 三条防塌陷自证 + 检测器自证；检测器只认**可变**、不可变常量查表不报；类 / 实例字段不在射程；判据 8 条、变异 7/7 真红）。**`G3-38` 损坏行 fail loud** 已落（`spec/corruption-policy.md`，`712e10c` 2026-10-10：「一条损坏的真相必须让使用者知道」从**逐点自觉**变成「**可枚举的注册表 + 每次 `npm test` 都跑的守卫**」—— **17 条 / 17 文件**读真相路径逐条声明 `policy`（遇到损坏怎么办）× `notice`（使用者怎么知道）+ **双向穷尽** + 条目保真 + 三条防塌陷自证 + 检测器自证；**修掉一处真静默洞**：`replayFile.truncated` 在 `daluo ls` / `daluo usage` 被丢弃 ⇒ 现在印 `[torn-tail]`；`server.ts` 17 处 `onTruncated: () => undefined` 有意不改、只如实登记；判据 16 条、变异 17/17 真红）。**`G3-32`+`G8-24` 记录器绝不抛** 已落（`spec/side-channel-fail-safe.md`，`eb445d3` 2026-10-10：「旁路写失败该怎样」从**三种写法并存（且两种是错的）**变成「**一条 seam（`safeSideChannel`）+ 一张写盘调用点分类表（`WRITE_SITES`，9 文件 / 11 调用点，四档 role）+ 每次 `npm test` 都跑的双向穷尽守卫**」—— **修掉两处真问题**：① `recordRepair` 的 `throw` 会打崩 `EventLog.restore`（旁路害主流程）；② `tool-result-budget` 的两处落盘 + 一处 `mkdir` 降级**静默**（兜底对了、但使用者不知道）。判据 17 条、变异 10/10 真红）。**`G3-30`+`G3-09` JSONL 落盘纪律** 已落（`spec/jsonl-io-discipline.md`，`7236b42` 2026-10-12：三种真相日志的落盘/读取纪律从**两处漂移实现**收成「**一次 write + 一次 sync**」（版本头与 torn-tail 分隔换行并入同一 payload）+ 版本头生成**单一来源**（`jsonl.ts` 导出 `versionHeaderLine()`）+ 失败必 `close`（`stat()` 挪进 `try`）+ `JSONL_LOGS` 注册表（三种真相日志 × 七个纪律点）与**双向穷尽守卫**；`G3-09` 的回滚/容忍边界由新增判据钉住（**无先红、红由变异证**）；**同源 `P0-27` 四细节全收口 ⇒ 一并勾选**；判据 24 条、变异 10/10 真红）。**`G8-07`+`G8-08` `daluo doctor`** 已落（`spec/doctor.md`，`f2e76c1` 2026-10-12：与 `G8-08` 合成一片 —— **环境健康检查 + 日志落点**收成**一条只读命令**；**环境健康**六项（node / 配置根 / 会话目录 / 设置 / 凭证 / 沙箱）三态 `ok|warn|fail`、**只有 `fail` 影响退出码**（`EXIT.error`=1、**不新增码位**；未配凭证 / 无沙箱是 `warn`），**放凭证引导之前**；**日志落点**逐行给五种真相 / 状态文件的路径与存在性并**机械覆盖 `JSONL_LOGS` 每种 kind**（双向穷尽）；**零副作用** —— 路径 getter 加只读档 `{ create: false }`（缺省 `true` = 现状逐字不变）⇒ 检查命令绝不建目录、存在性判定不自我实现；`G8-08` 的「检视」半早由 `G3-10` 落地（`daluo log`），本片补「落点」半；**零位移** `run.ts`（doctor 并进 `log` 的 `if` ⇒ 仍 369 行、既有 7 处行号引用一字未动）+ `project-paths.ts` 行内等量替换；判据 14 条（先红 **12/14**）、变异 **12/12 真红**）。**`G10-04` 架构边界闸已落**（`spec/architecture-guard.md`，`ad44ad9` 2026-10-12：**跨包依赖方向**第一次有机械守卫 —— `scripts/check-architecture.ts` + 策略 `scripts/architecture-policy.json`；五条判定 P0 未声明层 / P1 层序越界（只能严格下行）/ P2 成环 / P3 未公开的深导入 / P4 禁用依赖 + 棘轮 P5 策略被无声松动（**对照 `HEAD` 那一版**）；说明符抽取**复用** `code-graph.ts:91` 的编译器级 `extractFile`（注释是 trivia ⇒ 「剥注释」由结构保证，实测 `packages/core/src/index.ts:2` 注释里就写着 `@daluo/core`）；退出码 0/1/2 + 内建自检 + 扫描面下限；**零源码位移**；`G10-12` **2/3 落**（第三件「锁定唯一构造点」如实不做）；判据 14 条、变异 12/12 真红）。**`G10-13` 「规则必红过」机械化已落**（`spec/gate-red-proof.md`，`2503d35` 2026-10-12：把工作流①的**第三条完成判据**（「新增门禁都能用『违规样本 → 变红』证明自己有效」）从**承诺**变成**每次 `npm run check` 都跑的可复核事实** —— 注册表 `scripts/gate-registry.ts`（6 条 = 6 个闸，每条带「脚本 / npm 脚本 / 违规退出码 / 失效退出码 / 夹具构造器」）+ 闸的闸 `scripts/check-gates.ts`（四条判定：G1 三向穷尽 ⇄ **G2 ★ 逐闸真跑红**（真子进程断言真实退出码 + 同形合法夹具必 0 的正控）⇄ G3 退出码分档 ⇄ G4 注册表下限 6；退出码 0/1/2 + 内建自检；接进 `npm run check` 的 `check:gates`）；**6 个既有闸一字未动**（它们被三个 spec **按行号**引用 ⇒ 零位移，只新增 4 文件 + `package.json` 两处）；判据 18 条、变异 15/15 真红）。**`G8-26` 会话日志导出的 CLI 薄壳已落**（`spec/session-export.md` 演进，`e2f7877` 2026-10-13：`daluo log [<会话文件>] --export` —— **字节原样回吐**（`readFile` → 独立字节口 `io.outBytes`；`Buffer.equals` 判据，丢首行格式头当场红）+ 导出档 stdout **只许有字节**（表头/渲染/提示不混入；无会话走 stderr + 退出码 42）+ `--repairs`/`--export`/`--lines` 三者互斥 + 复用会话名解析门与「缺省取最近会话」；**零位移** `run.ts`（仍 369 行、7 处引用未动），`log.ts` 位移的那条引用已同步更正；判据 5 条。**聚合半边经复核早已落地**（`daluo usage` 无参即列全会话并打 `合计：…` 行）；上游的成本/定价聚合按既有裁定不做）。**`G8-30` 三段齐已落**（2026-10-13，`c42e8cd`+`e9919b6`）：①`message/assistant.model` 记**当轮实际用的模型**（`spec/session-model.md` 演进；可选字段 ⇒ 旧日志零迁移；纯描述，不进 fold/回传；落法**改判**——原拟会话开始写 `session/model-changed`，那会把会话模型钉死 = 行为变更，勘察后否决）→ ②`pricing.models`/`pricing.currency` **用户配置**定价表（`spec/budget.md:151` 的既有前提）→ ③`daluo usage` **成本列 + 跨会话费用合计**（新 `spec/pricing.md`：没配整块不出现、无定价如实单列不进合计、缓存命中是 prompt 子集、`reasoningTokens` 不重复计价；坏配置出声降级）。判据 core 8 + CLI 4，真跑核对 `费用 1.64 USD`。**`G7-31` 成本预算（`maxCost` 花超就停）已落**（2026-10-13，`c07d67e`）：既有预算机制加**第四维**（turns → tokens → **cost** → time），`request-step` 在既有 usage 累计点旁按 `usageCost(price, request.model)` 记账；ENV `DALUO_SESSION_MAX_COST`；**设了 maxCost 却没有当前模型定价 ⇒ 装配期 fail loud**（否则成本恒 0、上限永不触发 = 本仓最忌讳的静默失效）；接线 CLI run/chat/tui + mcp；判据 5+1 条（含「超限后不再发下一轮」）。`spec/budget.md` 演进节。**当前基线 85 / 410**（G 族 **63 → 64**）。

**本节自己也是会过期的**：`G5-12`/`G5-15` 落地后，本节曾长期停在「余下三条按判据强度排序：…」——
照它挑活会挑到已完成的条目。**落地时除了勾 `TODO.md`，必须回头改本节**（2026-09-23 才发现）。
这也是 §4 逐条状态行要带 hash 的原因：hash 在，就能当场判出本节是否过期。

### 主题分布

| 主题 | 源组 | 条目数 |
|---|---:|---:|
| 上下文与提示词工程 | G1 | 50 |
| 工具面 | G2 | 62 |
| 会话与持久化 | G3 | 40 |
| 记忆与检索 | G4 | 50 |
| 编排与多代理 | G5 | 57 |
| 权限 / 沙箱 / 安全 / 审批 | G6 | 75 |
| 模型与 provider 工程化 | G7 | 30 |
| 可观测性与调试 | G8 | 29 |
| 产品壳与集成 | G9 | 55 |
| 工程基建 | G10 | 38 |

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
- **条目数**：107
- **目标**：让一次 run 的日志、恢复、观测和门禁都**可信**。

**第一批可开工**：
- `G3-07` 行级校验和 + 首批同步落盘 + 批写窗口 ✅（2026-09-21 已落；见 `spec/jsonl-store.md`）
- `G3-08` 原子写 + 崩溃残留 tmp 回收 ✅（2026-09-21 已落；见 `spec/atomic-file.md`）
- `G3-31` “先落盘，失败则内存与 seq 都不前进” ✅（2026-09-21 复核通过：`appendLines` fsync 成功后才推内存，失败回滚）
- `G8-04` 缓存指标观测 ✅（2026-09-21 已落；见 `spec/cache-observability.md`）
- `G10-08` 完整度门（扫 stub / 留口 / 待实现） ✅（2026-09-21 已落；见 `spec/completeness-gate.md`） · `G10-05` 源码预算棘轮（单文件体积，红线 800 + 点名巨石 ceiling 只降不升） ✅（2026-10-09 已落，`b222fe2`；见 `spec/source-budget.md`） · `G3-34` 单事件体积上限（默认 64 KiB 控制型 + 覆盖表 12 个载荷型 2 MiB，口径 = 落盘行字节） ✅（2026-10-09 已落，`5f47922`；见 `spec/event-size-limit.md`） · `G8-25` 崩溃修复的可观测性（旁路账本 `<sessionFile>.repairs` + `daluo log --repairs` + server 列表 `repaired: true`） ✅（2026-10-09 已落，`aabd254`；见 `spec/repair-observability.md`） · `G3-35` 没有第二真相（派生索引不被路径读取的机械守卫） ✅（2026-10-09 已落，`ca84b04`；见 `spec/no-second-truth.md`） · `G3-39` 会话真相 = 事件日志的端到端验收（只读 `replayFile` + 规范 `renderSession`；`daluo ls`/`usage` 不再改文件） ✅（2026-10-10 已落，`3682d6d`；见 `spec/session-replay.md`） · `G3-36` 进程内状态逐条声明豁免（模块级可变绑定注册表 + 双向穷尽守卫） ✅（2026-10-10 已落，`90b0622`；见 `spec/in-process-state.md`） · `G3-38` 损坏行 fail loud（读真相的路径注册表 + 双向穷尽守卫；`daluo ls`/`usage` 末行残行不再静默） ✅（2026-10-10 已落，`712e10c`；见 `spec/corruption-policy.md`） · `G3-32`+`G8-24` 记录器绝不抛（旁路写失败 → 降级 + 出声、绝不抛；写盘调用点分类表 + 双向穷尽守卫） ✅（2026-10-10 已落，`eb445d3`；见 `spec/side-channel-fail-safe.md`） · `G3-30`+`G3-09` JSONL 落盘纪律（一次 write + 一次 sync + 版本头单一来源 + 失败必 close + `JSONL_LOGS` 注册表与双向穷尽守卫） ✅（2026-10-12 已落，`7236b42`；见 `spec/jsonl-io-discipline.md`） · `G8-07`+`G8-08` `daluo doctor`（环境健康检查 + 日志落点，一条只读命令；六项三态、只 `fail` 影响退出码；零副作用） ✅（2026-10-12 已落，`f2e76c1`；见 `spec/doctor.md`） · `G10-04` 架构守卫测试（跨包依赖方向机械守卫：五条判定 P0–P4 + 棘轮 P5 + 内建自检 + 扫描面下限） ✅（2026-10-12 已落，`ad44ad9`；见 `spec/architecture-guard.md`；`G10-12` 同片 **2/3 落**） · `G10-13` 「规则必红过」机械化（闸的闸：注册表 6 条各带夹具构造器 + 四条判定 G1 三向穷尽 / G2 逐闸真跑红 / G3 退出码分档 / G4 注册表下限；零位移、6 个既有闸一字未动） ✅（2026-10-12 已落，`2503d35`；见 `spec/gate-red-proof.md`） · `G3-13` 影子 git 快照 · 并发不丢（按键串行 `byKey` + 打点失败出声；`tool-dispatch.ts` 一字未动） ✅（2026-10-12 已落，`8a6047b`；见 `spec/workspace-rewind.md` 硬约束④） · `G8-26` 会话日志导出的 CLI 薄壳（`daluo log --export`，字节原样 + 独立字节口） ✅（2026-10-13 已落，`e2f7877`；见 `spec/session-export.md` 演进）

**完成判据**：
- 每次会话可恢复、可审计、可解释；
- 至少 3 条观测命令或指标出口；
- 新增门禁都能用“违规样本 → 变红”证明自己有效。

---

### 2. 上下文与工具经济

- **源组**：G1 + G2
- **条目数**：112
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
- **条目数**：57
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
- **条目数**：30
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
`tool-dispatch.ts:557` 自己就是有界并行）⇒ Out of Scope 带重启条件。判据 16 条（**先红 `13 failed | 3 passed`**，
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
