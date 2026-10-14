# Agent Parity Roadmap

## 这份文件是什么

把 `TODO.md` 里的对标差距（**509 条 G1–G10（2026-09-21 那次「485 条全量」经各轮增删后的现存量）+ S 批 7 条**），按主题收敛成 **7 条可执行工作流**。

- `TODO.md` 保留原始明细和勾选状态。
- 这份文件只做两件事：
  1. 告诉你**该先做哪一块**；
  2. 给每一块**第一批可开工的具体条目**。
- 不复制全部 509 条，避免两份清单漂移。

## 当前基线

- 总条目：**516** = **509 条 G1–G10 主题视图**（= 2026-09-21 那次「485 条全量差距」+ 2026-09-23 的 `G5-57` − 2026-10-13 移出的 `G3-27`/`G3-29` + 2026-10-14 的 `G10-38`/`G10-39` 与 dsh 第二刀 5 条 + Tianshu 深读 2 条 + ZCode 首读 3 条 + codex 深读 3 条 + sirius/vega 1 条 + claudecode 6 条 + opencode 3 条；口径 = 该节条目行数）+ 2026-09-22 新增的 **S 批 7 条**安全边界实读待办
- 已完成：**181**（90 + `S-05` + `S-07` + **`S-01` 授权对象化（通用账本 + `daluo auth` + 两个真消费方 + 档位提升可撤销）** + **`S-02` 改后批准 + 选项由请求方给出（ask 四态 + 会话授予落账本 + 改后重检）** + **`S-03` `riskLevel` 四档上 wire（请求方声明 + 裸跑升档 + `critical` 砍会话档 + UI 分层）** + **`S-04` bash 命令「段 + 去壳」分析（包装 / 复合 / 内层三种绕过收口）** + **`S-06` 子代理权限的 provenance 上 wire（通道继承 + 来源闭集三态 + `toolCallScoped` + UI 来源徽章）** + `G5-48` 假绿检测 + `G5-04` 子代理并发上限 + `G3-26` worktree 隔离原语与 CLI + `G5-07` 子代理隔离 + `P0-13` 两半齐 + **`P0-03` 停顿/死锁治理四件套齐** + **`G5-01` 子代理独立 worker 会话（三骨架**实测核验**后收口，非重造）** + **`G7-05` 类型化 API 错误分类**（单张分类表 + 三个消费位改读投影；类别闭集只收有消费方的） + **`G7-08` 上下文溢出多形态识别**（19 条正则 + `{400,413}` 门 + 空 body 特例）+ 判定溢出则不重试 + **`G7-03` 请求体生成参数**（`maxTokens`/`temperature`/`toolChoice` 三级取、**只写设过的键**；三处真消费方接线） + **`G7-04` 流式 `stream_options.include_usage`**（2026-09-21 随 `G1-26` 落，原记账漏勾，2026-09-28 纠正） + **`G7-10` provider-probe 接入前探测**（`spec/provider-probe.md`，`df1f1be`：清单 → 最小补全 → **视觉真测**三步，**「列得出模型」≠「这把 key 能出话」**） + **`G7-20` 重放感知的 token 计量与计价服务**（`spec/token-meter.md`，`9b71417`：**一份** `TokenMeasurement` 单一快照（`{ logRevision, baseline: 'usage'|'estimated', surfaceDeltaTokens（**有符号**）, totalTokens, surfaceTokens, nodes[] }`）+ `charsPerToken` 三级声明链（每模型表 > 提供方级 > `DALUO_LLM_CHARS_PER_TOKEN`，缺省 4，坏值 fail loud）+ **三个真消费方**（`GET /tokens` 新端点 / `daluo usage` 的「当前压力」行 / Web UI 上下文 chip「**分子优先实测、其次快照**」）；**合并收口**了与它重复的 `G1-50`、`P1-28` —— 三条记录同一件事，只造一份实现） + **`G9-03` 退出码规范化**（`spec/b1-cli.md`，`1211397`：码表收成**单一来源** `EXIT`（`ok` 0 / `error` 1 / `config` 3 / `corrupt` 4 / `input` 42 / `turnLimit` 53 / `interrupted` 130）；输入错误 **`2` → `42`**、轮数超限 **`1` → `53`** 单列；55 处源码 + 41 条测试断言 + 5 处注释；**零位移**守住 `spec/llm-errors.md:16` 引用的 `b1-cli.md:42-46`） + **`G9-02` 结构化输出**（`spec/cli-structured-output.md`，`676238d`：三档 `--output-format` `text|json|stream-json`，`text` 缺省**行为逐字不变**；**流 ≡ 日志**——`stream-json` 的事件行复用存储层的 `serializeEvent`，与日志那一行**逐字相同**（含 `$sha256`，唯一例外是首行版本头）；接缝 `EventLog.onAppend` → `RunInput.onEvent` → 写行，只流**本次进程新写入**的事件；结构化两档 `日志:` 与模型增量**都改走 stderr**；`result` 字段 snake_case 且 `is_error` 与退出码**同源**；**破坏性变更唯一一处** = `RunOutput.sessionId` **必填**（6 个测试替身 31 处补字段，`api-surface.json` 未变）；判据 **24 条**、变异 **9 条全真红**） + **`G9-06` 非交互 stdout 卫生守卫**（`spec/cli-stdout-guard.md`，`9173287`：包 `process.stdout.write`，逐行判定，**JSON 对象**逐字透传、非 JSON 行改道 stderr 并打 `[stdout-guard]`；`text` 档不装 ⇒ 人读输出逐字不变；判据 **11 条**、变异 **10 条全真红**） + **`G9-10` HTTP API 主集成面**（`3b47caf` 2026-10-08，**收口片**：serve / 认证（cookie + Bearer 双通道）/ SSE / 错误语义**都已落地且有判据** ⇒ 只把事实收拢成契约 + 补一条「**Bearer 走通真业务端点拿真数据**」判据 + 一次校正陈旧记账；端点档位 **65 `any` + 2 `public`**、两通道同口径、401 自带 Bearer 指路；判据 **18 条**、变异 **8 条全真红**，**无先红**） + **`G9-14` 可嵌入的最小面（工厂 + 内存 session + 会话级订阅）**（`spec/embedding-sdk.md`，`7c399f1` 2026-10-08：新 `session/log-ref.ts`（日志引用唯一处）+ `EventLog` 认内存标签（`restore` 分派 / `createInMemory` / `adoptInMemoryLog` / `append` 跳落盘）+ `writer-lock` no-op + 新 `session/agent-session.ts`（`createAgentSession` 同步工厂 + 会话级 `subscribe`，订一次跨多次 run）；**零位移** `runner.ts` 一字未动；策展面 +7 符号、快照 **355 → 362**；判据 **20 条**（先红 **8/8**）、变异 **11/11 全真红**） + **`G9-17` 会话树 / 分支 / 分支摘要**（`spec/session-tree.md`，`b54fdc7` 2026-10-08：`forkedFrom` 读成**跨会话血缘树**（`sessionTree`/`childrenOf`：**孤儿当 root**、环标 `cycle`、按 `file` 排）+ 新事件 `session/branch-summary`（`fork` 带**被放弃路径**、`fold` 折 `[分支摘要]`）+ CLI `children`/`tree`/`fork --summarize` + UI 过程行带出处；公开面 **362 → 366**；先红 **20/36**、变异 **17/17 全真红**） + **`G9-16` 扩展面显式二分**（`spec/extension-surface.md`，`40e24bf` 2026-10-08：**「事件只读观察」从编译期 `readonly` 变成运行时事实** —— 勘察实测两个面的**载体都在**（观察面 `snapshot()`/`onAppend`/`subscribe`/SSE；执行面 5 个 cordis 决策点），缺的是**声明与判据**；probe 实测观察者拿到的与 `snapshot()[i]` **同引用**、改一个字段即改坏内存日志真相（磁盘是另一份 ⇒ 静默分叉）、快照数组还能 `push` ⇒ `append` 进日志即**深冻结** + `restore` 同走一遍 + `snapshot()` 交出冻结拷贝；**不改执行面**（决策点仍是唯一可变缝）；**零位移** `event-log.ts`（8 处行号引用一字未动）；公开面 **不变（仍 366）**；先红 **6/10**、变异 **8/8 全真红**） + **`G9-15` 分层包 + 传输抽象**（`spec/framed-transport.md`，`11d839b` 2026-10-08：新包 **`@daluo/protocol`**（零依赖）—— 4 字节**大端**长度前缀 + 增量 `FrameDecoder`（一帧跨多次 push / 一 push 多帧 / 三终态 / **失败粘住** / 超上限**读载荷前**就拒 / `end()` 半个帧即抛）、传输三张脸（`ByteTransport`/`ByteTransportHandlers`/`ByteTransportFactory`，客户端与载体**同款工厂**）、JSON 消息（`hello`/`request`/`cancel` ↔ `hello`/`hello_error`/`response_start`/`chunk`/`end`/`fail`，**流式与非流式同一条路**）、传输中立客户端（`fetch`/`stream` 自动等握手）、`attachFramedCarrier`（双向字节流 ↔ **任意** `(Request)=>Promise<Response>`）；**不改 `@daluo/server` 一行源码**（`createDaluoFetch` 一字未动 ⇒ 既有 `server.ts:<行号>` 引用零风险）；**载荷用 JSON、不自造 CBOR**（与上游有意不同：编码与分帧正交，无消费方不铺空壳）；**线格式只有一个组合点** `encodeFramedMessage`（开发中实测踩过漏 `encodeFrame` ⇒ 对端把 `{"ty` 当长度、握手刚开口就断开）；判据 **29 条**（分帧 10 / 消息 6 / 客户端 10 / 端到端 3——**真消费方**：真会话 → 载体 → 客户端，全程分帧字节），先红 **27**、变异 **13/13 真红**；顺带收紧 `scripts/check-docs-site.ts` 的「引用不在基准」口径 + 补自测）；`TODO.md` 的对应段实时可查） + **`G3-10` 反向 JSONL 扫描器 + `daluo log` 尾部检视**（`spec/session-log-inspect.md`，`7537e34` 2026-10-09：`readTailEvents` 从文件尾按 64 KiB 反向块读、攒够 n 条即停 ⇒ **开销与 n 成正比、与文件大小无关**；真消费方 `daluo log`（`--lines` 非法 ⇒ 42、显式会话不存在 ⇒ 42、损坏 ⇒ 4）；**同源 `P0-28` 合并收口**；判据 **23 条**、先红 **17**、变异 **20/20 真红**；core `jsonl.ts` 走**文末追加**保住既有 `file:line` 零位移） + **`G10-05` 源码预算棘轮**（`spec/source-budget.md`，`b222fe2` 2026-10-09：单文件体积**第一次有机械闸** —— 账本 `scripts/source-budget.json`（红线 800 + 本仓实测 6 个点名巨石 ceiling）+ 闸 `scripts/check-source-budget.ts`（P1 新巨石 / P2 超 ceiling / P3 静默上调（**对照 `HEAD` 那一版账本** = 棘轮语义）/ P4 可收紧只提示；退出码 0/1/2；`--tighten` 只降不增）；受检面写成 glob ⇒ 新包默认入面、**不提供受检面开关**；接进 `npm run check`（`check:budget`）；**零位移**（6 个巨石一行未动）；判据 **11 条**、变异 **15/15 真红**） + **`G3-34` 单事件体积上限（按事件类型可覆盖）+ 事件入队前 JSON 快照**（`spec/event-size-limit.md`，`5f47922` 2026-10-09：事件**第一次有体积纪律** —— 口径 = 落盘那一行的内容字节（`serializeEvent` 去末尾换行、含 `$sha256`）；两档 = 默认 **64 KiB（控制型）+ 覆盖表 12 个载荷型 2 MiB**（依据 52 个真实日志实测：全仓最大单事件 31373 B / 控制型实测 max 978 B）；`EventTooLargeError` 如实带 type+bytes+limit；唯一判定点覆盖**文件档 + 内存档 + 批量 fork 路径**；**不给用户配置开关**（那本身就是绕过口）；判据 **13 条**、变异 **17/17 真红**；零位移 + **`G8-07`+`G8-08` `daluo doctor`（环境健康检查 + 日志落点）**（`spec/doctor.md`，`f2e76c1` 2026-10-12：一条只读命令两节输出；六项三态、只 `fail` 影响退出码（`EXIT.error`=1、不新增码位）；`{ create: false }` ⇒ 零副作用；落点覆盖 `JSONL_LOGS` 每种 kind；判据 14 条、变异 12/12 真红） + **`G10-04` 架构边界闸（跨包依赖方向机械守卫：五条判定 P0–P4 + 棘轮 P5）**（`spec/architecture-guard.md`，`ad44ad9` 2026-10-12：`scripts/check-architecture.ts` + 策略 `scripts/architecture-policy.json`；说明符抽取复用 `code-graph.ts` 的编译器级 `extractFile`（注释是 trivia ⇒ 剥注释由结构保证）；内建自检 + 扫描面下限 + 退出码 0/1/2；**零源码位移**；判据 14 条、变异 12/12 真红；`G10-12` 同片 **2/3 落**） + **`G10-13` 「规则必红过」机械化（闸的闸）**（`spec/gate-red-proof.md`，`2503d35` 2026-10-12：**「新增闸必须证明自己有效」从各自记得变成可机械复核** —— 注册表 `scripts/gate-registry.ts`（6 条，每条带**夹具构造器** `造夹具(根, 注入违规)`）+ 闸的闸 `scripts/check-gates.ts` 四条判定 G1 三向穷尽 / **G2 ★ 逐闸真跑红**（真子进程 + 断言真实退出码；同形合法夹具必 `0` 正控）/ G3 退出码分档 / G4 注册表下限；退出码 0/1/2 + 内建自检；**6 个既有闸一字未动**（零位移，只新增 4 文件 + `package.json` 两处）；判据 18 条（第一节先红 **12/14**、后补 4 格）、变异 **15/15 真红**） + **`G3-19` 续跑一致性自检**（`spec/session-lifecycle.md` 演进节，2026-10-13：**链不允许静默少一段**—— 三条腿逐条查清：**中间丢行**走 `seq` 逐条连续性（早已 fail loud）、**末行写一半**走 `onTruncated`（早已落）、**「比代码新」的条目被跳过**此前**只接在 `daluo log` 上**、续跑路径**静默丢一段链** ⇒ 补 `RunInput.onIgnored` + **五入口同源接线**（run/chat/tui/mcp-agent/server）+ 一道**引用**结构门；判据 core 4 + CLI 真子进程 e2e 1，变异 M1/M2/M3 各 1 红；**边界如实记**：按行边界的静默尾截断本仓**检测不到**（需外部期望计数 = 第二真相）——那是架构边界，不是缺口） + **`G3-14` 消息级回退**（2026-10-13，`spec/workspace-rewind.md` 演进「第五片」：真缺口是**两条时间线说不出一一对应**（`rewind to <hash>` 是 hash 寻址、`fork --at` 只动对话）⇒ ① 打点把**会话位置**写进快照 label（`#seq=<承载该批 tool-call 的 assistant seq>`，`CheckpointInfo.seq` 零迁移解析）；② `revertToMessage` + `daluo session revert --to <seq>`：**文件 + 对话一起回到那条消息**（对齐规则 = `seq > toSeq` 里**最早**那条快照——快照打在变更**之前**；没有后继 ⇒ 文件不动 + 如实说明）；`unrevert`/`cleanup` **给理由不做**（源不销毁 / 物理回收走 compaction）；判据 core 8 + CLI 4，变异 M1/M2/M3/M4 全真红（两格是被变异逼出来的）；同片收口 `G3-15` 的「代码 + 对话一并回退」那一格） + **`G3-16` 把「没跑完的调用」摆到人类面前**（2026-10-13，`spec/session-lifecycle.md` 演进：**勘察推翻了「现状：无」** —— 模型侧那半早就有（P0-5 闭合 + 原参数留在请求里），缺的是人类面 ⇒ `CloseInterruptedTurnResult.calls`（原样参数）+ 提示逐条摊出（参数**有界**、超限如实标）+ `RunInput.onInterruptedTurn`（只在真闭合时回调）**五入口同源接线** + 回退侧 `reproposed`（配合 `G3-14`）；**本仓不自己执行工具**（执行路径唯一，重跑由模型执行）；判据 core 7 + CLI 1 + 引用门 5，变异 M1/M2/M3/M4 全真红） + **`G3-06` 外部会话导入**（2026-10-13，`spec/external-import.md`：**双源解析 + 去重 + resync + 分源统计** —— 只映射对话骨架，映射不了的**按类型计数如实报出**；去重/resync 靠 `session/imported` 的**源身份 + 游标 digest**，先校验后副作用（不过 ⇒ 目标一字节不动），源没变则 0 新增且逐字节不变；入口 `daluo session import --from claude|codex --into`；判据 core 10 + CLI 4，变异 M1/M2/M3/M4 全真红；真样本人工复核：Codex 12 MB ⇒ 映射 1743/跳过 3835、Claude ⇒ 映射 603/跳过 1262 且折出请求 `{user:24,assistant:311,tool:268}`） + **`G3-15` 最后一格「摘要到此」**（2026-10-13，`spec/session-tree.md` 演进：`daluo session summarize <源> --to <seq>` —— 源 `[1..to]` 摘成摘要、`[to+1..]` 原样复制，产物是新会话（源逐字节不动）；落法**复用既有事件**：created + `compaction/summary`（`keepMessages: 0` ⇒ 投影恰好只有摘要）+ 复制后段；前缀 tool-call 进 `shadowedToolCallIds`、出处落 `summarizedSource`（可选字段零迁移）、摘要文本与被放弃路径**共用渲染器**；**五种粒度至此全落**；判据 core 6 + CLI 2，变异 M1/M2/M3/M4 全真红） + **`G3-17` 第三格「代价可见」**（2026-10-13，`spec/workspace-rewind.md` 演进第六片：`snapshotCost` 现算「快照条数 + 影子仓库字节」（永不抛、没提交就 ok:false + 理由），`daluo rewind ls` 尾部摆出这两个数与**关停出口**（`DALUO_SNAPSHOT=off`），usage 同步写清；**不做刷屏式提示**（取舍写在 spec 里）；判据 core 2 + CLI 1，变异 M1/M2/M3 全真红；三种子能力 **3/3** ⇒ `G3-17` 已勾） + **`G3-33` 冻结的线上契约 + 只增不改棘轮**（2026-10-13，`spec/framed-transport.md` 演进节：新 `scripts/protocol-surface.ts` 把契约面冻成「类型成员 + 常量值（**含常量算术**）+ 值侧签名」快照（`packages/protocol/surface.json`），**棘轮对着 `HEAD` 那一版比** —— 删导出 / 改 kind / 成员消失或改签名 / 常量值变 / 值侧签名变 / **加必填成员** 一律红、无豁免通道；新增只有**可选**才算可加；另钉「协议包不 import 内部实现（源码扫描 + exports 只有根 + 零 deps）」；「全量 payload 不进通道用 seq 回查」**如实定论为有意不同**（事件通道逐条带 payload、seq 的用途是续读与回查，既有三条判据指出、不重复造）；判据 5 条（含**闸自证**），变异 M1/M2/M3/M4 全真红） + **`G3-03` + `G3-22` + `G3-37` 三条收口（2026-10-13，验收映射补齐 ⇒ 勾）**：`G3-03` **三件都有等价物**（纯 fold 单元 = `foldEvent` 的增量投影；变更通知 = `AgentSession.subscribe` + `RunInput.onEvent` + SSE `id=seq`；per-session 水位 = `EventLog.lastSeq` + 派生索引**文件级指纹**（没变就跳过重投影，C3 只落后不超前）+ SSE `since` 游标），**粒度差异与触发条件如实记**（今天最重的重复投影路径 `GET /tokens` 只在首屏/换会话触发 ⇒ 现在做 seq 级持久化水位 = 没有消费方的优化）；`G3-22` 由 `G9-17` 合并覆盖（tree.test.ts 8 条 + CLI children/tree/`--summarize` 4 条）；`G3-37` 的**四个子语义各补验收映射**（单调 seq / `since` 重放 / 订阅退订与异常隔离 / 审批按 requestId 双向解 —— 五个判据文件**真跑 56 条全绿**） + **`G3-23` 四件齐**（2026-10-13）**：① 排序键改创建时间（`createdAtMs` 取首事件 ts、服务端与页面同一把键、并列按文件名码点序；判据「★ 活跃不让列表跳」**改动前实测红**）② 隔离根占用一览（`daluo worktree ls --usage`：逐个占用 + 合计 + 清理出口，缺省 `ls` 不量、`--usage` 配别的子命令 ⇒ 42；目录字节统计抽成 `dir-size.ts` 与快照代价**共用一份**）③ 来源徽标 = 已有等价物（工作区名 + 归档 + labels + forkedFrom）④ 临时会话分组 = 非本仓形态（agent 内部成员会话不进人类列表）；项目分组顺序 = 本仓有意不同（用户可排 + 活动根置顶）） + **`G3-28` 线程跨端续接 = 已具备（等价物）⇒ 勾**（线程 id = 会话日志文件名 / `sessionId`，**四个入口共享同一份日志**；判据 `server.test.ts:134/146/148/160`——「会话落 `.daluo/sessions`（同 CLI 约定）」「带 `logFile` 续跑同 session 历史」；**口径收窄**：上游含「跨设备经云端同步」，那半边与 `G3-27` 是同一件事、不在本仓形态内） + **`G10-10` 无 key 录制会话回放 + 所有权约定**（2026-10-13，`spec/session-replay.md` 演进节：一份**冻结的真日志夹具**（真 runner + 脚本化 LLM 跑出来的一次带工具往返的会话；ts 取真实时钟 ⇒ 重录必得不同字节，故是冻结件）+ 4 条判据（sha 冻结 / 零迁移可读 / 重放 ≡ 当时（含动态上下文块与两次调用的原参数）/ 规范化重序列化 ≡ 磁盘）+ 所有权约定（夹具放读它的判据旁边、owner = 读它的判据、重录要显式更新 sha）；**不做真 provider 的录制**（要先花真 key），判据价值在「冻住一份真会话，证明将来的改动没把老日志读坏/折坏」；变异 M1/M2 全真红） + **`G10-22` 关键域真闭环（七域逐条定论）**（2026-10-13：**补 3 个真闭环** —— guardian（真装配 + 真 runner + 真 write_file：approve 真执行 / deny 一个字节没写 / 形状不对也不放行）、TUI（`tuiOnce` 真会话 ⇒ 会话头 + 工具行 + 回复 + 日志落盘；**顺带修真缺陷：headless 此前不画工具行**）、skills-fs（磁盘技能 → 真 provider → 真 runner 候选 → 真调 skill 工具 → 正文进结果 → 落日志）；**其余四域已有真闭环**（council e2e / plan 真 runner + E2E / auto-memory 真 runner / computer-use「真 dispatch + 假 driver」，**真实 GUI 不在 CI 射程**为如实边界）；判据 +5，变异 M1/M2 全真红） + **`G10-25` 元教训「边界用可表达的类型写出来」已落**（2026-10-13，`spec/policy.md` 演进节：在本仓找到**同形真缺口** —— 「拒绝熔断」的计数靠 `权限拒绝：` 这个**渲染前缀**（正常结果碰巧以它开头就被算成又被拒了一次）⇒ 拒绝结果升成结构载荷 `{error(人读，逐字不变), code:'policy-denied', reason}`（**零 schema 变更**），识别**有结构就以结构为准**、`reason` 从结构读；前缀职责收窄成「人读 + **老日志兜底**」（老日志的误判边界如实记）；判据 4 条（含真 policy + 真 bash + 真 runner 的真闭环），变异 M1/M2/M3 全真红） + **`G10-31` 默认关闭的面登记表**（2026-10-13，`spec/config-guard.md` 演进节：新 `scripts/optin-registry.ts` 逐条登记 9 个默认关闭的面（**开了才有什么 / 消费方 / 证据档位闭集 / 触发条件**），旋钮侧**双向穷尽**且靠 `config-registry` 的新结构化字段 `默认关的子系统?: true`（不靠 `缺省` 文案猜，正是 `G10-25` 的纪律）；弱证据必须给触发条件、落点必须存在；全局边界如实记「本仓尚未发布 ⇒ 全是只有测试证据」并留一条摩擦力（出现「生产已验证」判据就红）；**闸边界也如实记**（非旋钮面手列，机械能拦的一半是旋钮侧）；判据 6 条，变异 M1/M2/M3 全真红） + **`G10-19`/`G10-20` 测试盲区登记表**（2026-10-13，新 `spec/test-blind-spots.md`：`scripts/blind-spot-registry.ts` 登记 **6 条**盲区（凭证门 / 沙箱内核后端 / Windows 平台 / POSIX 终端与 PTY / 外部工具 git / 运行时环境能力），每条写清**挡住什么 / 为什么此刻挡 / 触发条件 / 落点**；`scripts/check-blind-spots.ts` 用 **AST** 抽 `skipIf(...)` 与 `ctx.skip()`（注释里提到的不算）做**双向穷尽**（P1 未登记 / P2 僵尸认领）+ P3 空表态 / P4 落点不存在 / **P5 冒烟不许当闸**；挂进 `check` 链 + 闸注册表（**下限 7 → 8**）；受检面 **373 测试文件 / 37 个条件跳过点 / 11 种形态**；判据 9 条，变异 M1/M1b/M2/M3 真红） + **`G8-20`/`G10-11` 事故复盘体例**（2026-10-13，新 `spec/postmortem.md`：固定六段（Executive summary / Impact / Timeline / Root cause / Guardrails added / Lessons）+ **时间线每条恰带一个可机验证据标记**（`log <path>#<seq>` / `commit <sha>` / `file <path>:<line>` / `证据缺失: <理由>`）+ 归档冻结（原文不改写、证据日志随篇入库）；首篇 `postmortem/0001-compaction-window-zero-writes.md`（2026-09-15 压缩窗口事故：旧缺省 64k ⇒ 阈值 31k ⇒ 200 轮跑满、写文件 0 次），时间线 8 条全可机验；守卫 `scripts/postmortem-corpus.ts` + 判据 `core/test/scripts/postmortems.test.ts` 8 条；变异 M1 删段 / M2 去标记 / M3 改 hash / M4 加第二标记 —— 各 1 红；体例进 `CLAUDE.md` 提交前清单第 5 条） + **第 25 批 ① 收口片**（2026-10-13：七条定论 —— `G8-10`/`G8-11`/`G8-29`（形态不同、能力在）、`G8-23`（前端无第二份 fold 实测 + 更正一条错注记）、`G8-27`（同族三件已落）、`G10-30`（重复实现实测不成立 + 修掉一处 spec drift）、`G10-32`（定本仓口径：5 命名点 + `context/injected`，可枚举可观测）；`G8-19`/`G10-16` 写清档位（Eval 族排低 / 无发布需求延迟）；余下 11 条全是**有意排低**） + **第 26 批 ② 首批**（2026-10-13：② 第一轮勘察 —— 勾 6 条假待做（`G1-20` 熔断 / `G1-22` 20k 水位 / `G1-24` 规则摘要兜底 / `G1-27` charsPerToken 三级声明链 / `G1-48` 防抖 = 跨轮冷却（冷却期间零摘要调用）/ `G1-49` 占用可视化三出口）；顺带更正一处记账笔误） + **第 27 批 ② 缓存/前缀面**（2026-10-13：勾 6（`G1-05` 断裂归因清单 / `G1-09` 逐条缓存读计数（写 N/A） / `G1-11` 模式指令走消息通道 / `G1-12` 窗口与保留条数可配（含 UI 字段） / `G1-21` 压缩尾保留 + seq 可寻址 / `G1-47` 跨压缩点恢复）+ 注记 1 真缺口（`G1-03` 显式缓存断点——本仓全仓 0 处 `cache_control`，实测 Anthropic 路径 11k token 命中 0）） + **第 28 批 ② 工具面**（2026-10-13：勾 6（`G2-01` read 四护栏 / `G2-06` 正则方言（明文 + 记档）/ `G2-09` edit 三态 + read-first / `G2-22` doom_loop（3 次提醒、12 次硬停）/ `G2-24` 超限落盘 + stub / `G2-28` `[3,5,8]` 告警链）+ 注记 1 真缺口（`G2-21` 只读白名单只有程序级、无参数级排除）） + **第 29 批 ② 工件层/预算**（2026-10-13：勾 4（`G1-38` 每块各有上限并如实截断 / `G2-19` 统一预算 + 50/50 头尾 + 64 MiB 杀进程 / `G2-33` spill + exact-unknown 对应物 / `G2-35` 2000 预览 + `<persisted-output>` + 唯一命名）；注记 3 真缺口（`G2-34`+`P0-05` 缺工件完整性校验 / `G2-36` 同源 / `G1-42` 排低但有实测证据）） + **第 30 批 ② 首次「真实现」**（2026-10-14：`G1-43` 压缩降级路径主动披露 —— `summarySource` 四态闭集（把「降级」与「常规规则兜底」分成两个值）+ 真降级出声、常规路径不吵 + `--debug` 多一类；TDD 判据 6+1 条、变异 4 条全真红） + **第 31 批 ① 最后一条 G10 收口**（2026-10-14：`G10-09` 按用户拍板「**不引** coverage/jscpd/publint」收窄成自写半边 —— 模块卫生闸（幽灵/僵尸依赖 + 孤儿模块 + 入口存在，`check-module-hygiene`），**上线当天抓出并修掉两处真问题**：cli 的 `@daluo/server` 幽灵依赖、core 的 `@daluo/cosmokit` 僵尸依赖） + **第 32 批 上游复盘**（2026-10-14：把 `myproject/` 下的兄弟项目重新对照了一遍 —— dsh **2572** 提交、pi 469、wave-agent 116、kimi-code 61、ZCode 4；**新增 `G10-38`**（配置的机器可读 schema：dsh `#4705`；本仓实测零命中）+ **三条补证注记**（`G4-33` 共享 agents 根 / `G4-46` 插件安装与来源 / `G7-18` 按档调采样），并**如实记一处有意分叉**（dsh 工具面中途可变 vs 本仓会话初冻结））
- 待做：**331**（= 493 − 162。⚠️ **更正（2026-10-13 第 26 批）**：上一版曾写 **342** —— 那是把「本片 +8」误当「+7」的笔误（正确：131 + 7 = 138、350 − 7 = **343**；本片按 481 − 144 = **337** 重算）。**已完成数的口径**：`TODO.md` 里已勾选的条目 —— **G 族 141 + S 批 7 + P0 族 14 = 162**（2026-10-13 复核，可随时照此法重算；数字变了要连 §下一步 一起改）。⚠️ **P1 族不计入**：`TODO.md` 的 85 条 P1 条目**无一勾选**，本口径只认 G / S / P0 三族 —— `P1-28` 虽已随 `G7-20` 落地，仍按惯例**不勾**、只写注记）
- 注（2026-09-23）：`TODO.md` 的 `G5-47` 是**硬门族四件合集**，已落下第一件「**证据门**」（`402659f`）、第二件「**波间门**」（`8216457`）与第三件「**复现门**」（`57a250f`）但该条目**未勾选**（标 **3/4 落**）⇒ **已完成数不因它而变**（该合集仍未勾选；当前基线照上为 **181 / 335**）。同理 **`G10-12`（三件合集）落 2/3**（第三件「锁定唯一构造点」如实不做）⇒ 也**不勾选**、口径不变。别照「多了几个 hash 就该 +1」反推——**只有 `TODO.md` 里打勾的条目才计入已完成数**。

### 七条工作流的总数与归属口径

工作流条目数必须覆盖当前 `TODO.md` 的全部 516 条（509 条 G1–G10 + S 批 7 条）；其中 **④ G5 是 60 条**，包含新增的 `G5-57`，不能仍写成 56 条。按主题分组重算如下：

| 工作流 | 条目数 | 组成 |
|---|---:|---|
| ① 执行与治理底座 | 106 | G3 41 + G8 32 + G10 33 |
| ② 上下文与工具经济 | 126 | G1 57 + G2 69 |
| ③ 记忆与长期一致性 | 51 | G4 51 |
| ④ 编排与交付 | 60 | G5 60（含 `G5-57`） |
| ⑤ 权限与安全 | 82 | G6 75 + S 批 7 |
| ⑥ Provider 与模型工程 | 34 | G7 34 |
| ⑦ 产品壳与集成 | 57 | G9 57 |
| **合计** | **516** | |

① 的 **78 / 106** 是归属去重后的完成数，不是直接把三个族的勾选数相加：G3 + G8 + G10 的已勾选项原始合计为 82；扣除跨 P0 合并、不得重复计数的 `G3-02`、`G3-04`、`G3-12`，再将工作树隔离 `G3-26` 归入工作流④，得到 **82 - 3 - 1 = 78**。该去重规则是工作流视图专用规则，不能替代 181/516 的权威总条目口径。

### 待办回填审计

- `G3-22` ~~仍未勾选~~ ⇒ **已收口（2026-10-13）**：`G9-17` 实现了同名的会话树/分支/分支摘要能力（`spec/session-tree.md`），**验收映射已补齐并勾选** —— `core/test/session/tree.test.ts` 8 条（三层树归位 / 孤儿当 root / 环不死循环 / 自环 / 空输入 / 排序不随输入顺序漂 / `forkedFrom` 带出 / children）+ `cli/test/session.test.ts` 的 `children`、`tree`、`fork --summarize`、锚点为末条不硬安空摘要、不带 `--summarize` 行为不变。
- `G3-37` ~~尚缺一份覆盖四个子语义的完整端到端验收记录~~ ⇒ **已收口（2026-10-13）**：四个子语义**逐条补上验收映射**并**真跑**（`memory-log.test.ts:73` 单调 seq 拒收 / `storage/forward-compat.test.ts:88` 跳过 ignorable 后仍单调 / `jsonl-tail.test.ts:176` 窗口内非递增即拒 · `server/test/events.test.ts:167` 从 `since` 重放再跟随 · `agent/agent-session.test.ts:142/158` 订阅者抛错不影响 run、退订后不再收到 · `ask-channel.test.ts:94/153` 未知或已应答 id 拒 + 选项落事件，`server/test/answer.test.ts` 重复应答 409）。五个判据文件 56 条全绿。

**① 未勾条目审计（2026-10-13，只读取证一次；当时 **80** 条未勾：G3 23 / G8 23 / G10 34）+ 收口（同日，`TODO-archive/2026-10.md` 逐条留痕：勾 9、移出 2 ⇒ 余 **69**）**——本仓纪律是「开工前一律先勘察」，而 `现状` 字段历次都被证伪，故先做一轮**分类**，同片收口（逐条补「由谁覆盖」→ 勾选 / 移出）：
  ⚠️ **更正（同一轮的自我纠错）**：首次抽取用的正则要求标题里不含 `*`，**漏了 `G8-09`（调试入口）与 `G10-07`（60 个 verify-* 静态门）两条**——即当时真数是 **80** 而非 78。**这两条本轮从未勘察过**，如实登记在「未勘察」里，不再假装覆盖。
- **已证实「假待做」（机制早已落地、只是没勾）**：
  - `G3-21` 会话 fork/branch —— `forkSession` + `daluo session fork [--at <seq>] [--summarize]` + `session/branch-summary.ts` 全在（且 `G9-17` 已勾）。
  - `G8-22` 已知问题集中索引 —— `TODO.md` 本身就是（2026-09-23 还专门重排成「只放活跃项」）。
  - `G10-01`/`G10-17`/`G10-18` 测试规模 / 分布 / 非 mock 比例 —— 实测 **261 源码 / 355 测试**文件、**52.7k / 71.7k 行**（测试行数是源码 1.36×），远超「测试≈源码 1:1」；这三条本是**对上游读数的描述**。
  - `G10-29` 巨石文件账本化 —— `scripts/source-budget.json`（红线 800 + 点名巨石 ceiling 只降不升 + `notes` 留痕）+ `scripts/check-source-budget.ts` 是它的完整实现。
  - `G10-06`/`G10-37` 文档索引校验 / 索引与内容脱节 —— `scripts/check-docs-site.ts`（738 行：本地链接存在性、`X.ts:NN` 引用真实性、**摘录与出处相符**、图内文字几何）。
  - `G10-27` 「模型可见 ⟺ 已记录」+ 运行时不变量断言 —— `agent/request-invariant.ts` 的 `assertRequestRebuildable` + `DALUO_INVARIANTS=1` 三入口接线（缺省关）。
- **已证实「有意不做」（不是待办，是被裁定掉的）**：
  - `G10-03` CI 工作流 —— `.github/workflows/` 只有 `pages.yml`，且 TODO 原文自述「**CI 已撤销（用户决定）**」⇒ 挂成待办是误导。
  - `G10-14` lint 配置钉定 —— 全仓**没有** lint 配置/脚本（不是「有脚本没配置」那个上游形态）；本仓以 typecheck + 6 道闸 + erasable 检查替代。
- **`G3-40` 已落（2026-10-13，纯文档契约）**：真缺口是「**没说清谁对什么负责**」——上游要的是免责声明，而 daluo 早有**向前兼容承诺**（`session-event.md:87-88`）。补法不是抄免责，而是写清**对内**向前兼容 + **对外不承诺第三方直接解析 JSONL**（对外契约走 SDK / CLI 结构化输出 / HTTP API 三处）。
- **`G10-07` 已收窄并已落（2026-10-13，`spec/config-guard.md`）**：按「路线不同（**不是**「无」）」的定论收窄成**配置合法性门**并落地 —— `scripts/config-registry.ts`（40 个旋钮登记）+ `scripts/check-config.ts`（双向穷尽 + 排除表守卫 + 落点存在 + 内建自检 + 扫描面下限；字面量与 `env.X` 两种读法都抓），已进闸的闸（现 **7** 条，逐条真跑红）；**规模路线维持不追 60 个**。原定论摘要：：daluo 有 **8 个 `check:*` + 2 个 `verify:*`**，且**每条闸必须自证会红**（`check:gates`/`G10-13`）——上游「60 个」是**数量**指标。逐类别映射后**真没覆盖的只剩「配置合法性门」**（settings/env 坏值只有运行时 fail loud）；JSDoc/目录新鲜度已拆到 `G7-30`；i18n N/A。
- **第 8 批：开工 `G8-28`（会话侧栏三态分明）已落（2026-10-13，`spec/web-ui.md` 演进节）**：**审计里最后一条未定论也结案了** —— 侧栏拉取前是**空白**（"还在拉"与"卡住了"分不开）且 `loadSessions()` **没有 `.catch`**（失败无提示无出口）⇒ 改成三态：① 拉取前画「正在加载会话…」② 失败画原因 + **重试** ③ 拉完真没有 = 如实空态。判据 1 条含**顺序断言**；`page.js` 巨石 +14 行按闸正路入账。
- **第 9 批：`G3-19` 续跑一致性自检已落（2026-10-13，`spec/session-lifecycle.md` 演进节）**：上游 `G#25` 的原话是「用流里 checkpoint 的 `messageCount` 与重建链上位置比对，检测**链被截断**」，`TODO.md` 一直记「现状：无」。**勘察后落法与原计划不同**（同 `G8-30` 的先例）：不复刻 `messageCount` —— 本仓的 `seq` **逐条**且连续性**逐条**判（`jsonl.ts` 审计 B10，早已 fail loud），比稀疏 checkpoint 的计数**更强**；叠一份「期望计数」等于给「会话真相 = 事件日志」开**第二真相**。真正缺的只有一条：**「比代码新」的条目被跳过**（`ignorable` 信封，P0-6）此前**只接在 `daluo log` 上**，`AgentRunner` 只透传 `onTruncated`/`onAppend` ⇒ **续跑遇到它链少一段而一声不吭**（与 P0-6 原话「跳过必须报告，不许静默」直接冲突）。落法 = `RunInput.onIgnored` + 透传（主 run / 成员会话）+ **五入口同源接线**（run/chat → stderr ⚠；tui → stderr；mcp-agent → MCP warning 通知；server → `console.warn`）+ `entry-wiring` 的**引用**门。判据 core 4（先红 1：onIgnored 未接线；另 3 条本就成立）+ CLI 真子进程 e2e 1；变异 M1 去 runner 透传 ⇒ core 1 红、M2 去 tui 接线 ⇒ 引用门 1 红、M3 去 run.ts 接线 ⇒ e2e 1 红。**① 51 / 96**。
- **第 10 批：`G3-14` 消息级回退已落（2026-10-13，`spec/workspace-rewind.md` 演进「第五片」）**：上游要的是**消息粒度**的 revert/unrevert/cleanup。勘察后**落法与上游不同**（同 `G8-30`/`G3-19` 的先例）：本仓的真缺口不是「回不到文件态」（`rewind` 第一片就有），而是**两条时间线说不出一一对应** —— `rewind to <hash>` 是 hash 寻址（用户说不出哪条消息配哪个 hash）、`fork --at <seq>` 只动对话。落法 = ① 打点把**会话位置**写进快照 label（`#seq=<承载该批 tool-call 的 assistant seq>`，`tool-dispatch.ts` 里那个 seq **同一个值两处用**：快照 label + 工具执行回执的「出处」）；`CheckpointInfo.seq` 从 label 解析、**旧快照无后缀 ⇒ undefined（零迁移）**；`daluo rewind ls` 有位置才显示。② `core/session/revert.ts` 的 `revertToMessage` + `daluo session revert <日志> --to <seq>`：**文件 + 对话一起回到那条消息**（对齐规则 = `seq > toSeq` 里**最早**那条快照 —— 快照打在**变更之前**；没有后继 ⇒ 没有文件类工具改过文件 ⇒ **文件不动 + 如实说明**）。**与上游三处有意不同**（附理由）：不做原地销毁（append-only = 前缀 fork 成新会话、源逐字节不动）⇒ **`unrevert` 不需要**（没有东西被销毁）；**`cleanup` 不做**（物理回收走 compaction / reclaim）。**先校验、后副作用**：越界/不在回合边界 ⇒ 一个字节都不动。判据 core 8 + CLI 4（真 runner + 真影子 git）；变异 **M1 取最新而非最早 ⇒ 1 红 / M2 不写位置 ⇒ 5 红 / M3 跳过边界校验 ⇒ 1 红 / M4 dispatch 不传 seq ⇒ 4 红**；同片收口 `G3-15` 的「代码 + 对话一并回退成一条命令」那一格（`G3-15` 只余「摘要到此」）。**① 52 / 96**。
- **第 11 批：`G3-16`「重新提议原工具调用」已落（2026-10-13，`spec/session-lifecycle.md` 演进）**：上游（gemini `/restore`）要的是「还原后把原调用重新摆出来，让你选**重跑 / 修改 / 忽略**」，`TODO.md` 记「现状：无」。**勘察只说对一半**：**模型侧那半早就有**（P0-5 把悬空调用闭合为「结果未知」+ 注入中断提示，而那条 assistant 消息含 `tool_calls` **与原参数**、本来就留在请求里 ⇒ 模型自己就能重跑/改参数）；**缺的是人类面** —— 用户看不见「上一轮哪次调用没跑完、参数是什么」（**进程崩溃**时更糟：用户根本不在场）。落法：`CloseInterruptedTurnResult.calls`（id/名/**参数原样**，单一来源 = fold 的 `toolCalls`）+ `interruptedTurnNotice` 逐条摊出（参数**有界** 240 字符、超限**如实标截断**）+ `RunInput.onInterruptedTurn`（**只在真闭合过时**回调）**五入口同源接线** + 回退侧 `reproposed`（用快照的会话位置回查）。**边界（如实记）**：**本仓不自己执行工具**——执行路径唯一（dispatch + 权限闸 + 决策点 + 结果预算），「重跑」由模型在既有工具循环里执行，CLI 负责让这个选择对用户真实存在。判据 core 7（含真 runner）+ CLI 1 + 引用门 5；变异 **M1 不返回 calls ⇒ 3 红 / M2 参数不截断 ⇒ 1 红 / M3 runner 不回调 ⇒ 1 红 / M4 revert 不填 reproposed ⇒ 2 红**。**① 53 / 96**。
- **第 12 批：`G3-06` 外部会话导入已落（2026-10-13，`spec/external-import.md`）**：上游（sirius 的`external-import.ts` + `claude-import.ts` + `codex-import.ts`）要的是**双源扫描 / 去重 / resync / 分源统计**；本仓此前**一条导入路径都没有**（换 harness 的迁移成本全落在用户头上）。落法三条纪律：① **保真而不假装完整** —— 只映射对话骨架，映射不了的**按类型计数如实报出**（`thinking`/`reasoning`/`attachment`/事件类…；本仓没有的能力不编假事件），同一格不重复计数；② **去重 + resync 靠源身份 + 游标** —— 每次导入落 `session/imported`（文件/格式/源会话 id/条目数/**digest**），fold last-wins；resync 校验「目标是不是导入来的 / 源一致 / **已导入前缀 digest 未变** / 没被截短」，全过才只补新增；**先校验后副作用**（不过 ⇒ 目标一字节不动），源没变 ⇒ **0 新增 + 逐字节不变**；③ 入口 `daluo session import <源> [--from claude|codex] [--into <目标>]`（自动识别、缺值 ⇒ 42、`run.ts` 零位移）。判据 core 10 + CLI 4；变异 **M1 去 digest 校验 ⇒ 1 红 / M2 resync 不按游标切 ⇒ 2 红 / M3 Claude 孤儿结果不查 ⇒ 1 红 / M4 Codex 不映射 function_call_output ⇒ 1 红**。**真样本人工复核**（只读、不进仓）：Codex 12 MB rollout ⇒ 映射 1743/跳过 3835；Claude 会话 ⇒ 映射 603/跳过 1262，导入产物 1.0 MB、折出请求 `{user:24, assistant:311, tool:268}`。**边界**：外部格式会变 ⇒ 不认识的条目计数跳过（尽力保真、不承诺等价）；附件/权限/外部快照/压缩摘要/token 账不导入；不做多源合并；**不自动扫用户目录**。**① 54 / 96**。
- **第 13 批：`G3-15` 最后一格「摘要到此」已落（2026-10-13，`spec/session-tree.md` 演进）**：上游的两种摘要**是反向的** —— *Summarize from here*（后面那段摘成摘要带过来）与 *Summarize up to here*（前面那段摘成摘要、之后照旧）。本仓的 `fork --at --summarize` 落的是前者，**后者一直缺**（长会话最常用的那格）。落法**不新造事件类型**：新会话 = `session/created` + `compaction/summary`（**`keepMessages: 0`** —— 此刻还没有消息，投影恰好只有摘要）+ 逐条复制源 `[to+1..]`（重写 sessionId/seq）⇒ 新会话 fold = `[前文摘要] + 之后的原文`；前缀 tool-call 进 `shadowedToolCallIds`（与既有压缩同款），`--to` 必须落**回合边界**，出处落 `summarizedSource`（可选字段 ⇒ 零迁移），摘要文本与被放弃路径**共用同一份渲染器**（只换区间与省略说明），空摘要 ⇒ 拒；**源逐字节不动**。判据 core 6 + CLI 2；变异 **M1 后段不重写 seq ⇒ 3 红 / M2 shadowed 留空 ⇒ 1 红 / M3 去掉边界校验 ⇒ 1 红 / M4 前缀区间取反 ⇒ 2 红**。**五种粒度至此全落 ⇒ `G3-15` 已勾**。**① 55 / 96**。
- **第 14 批：`G3-17` 第三格「代价可见」已落（2026-10-13，`spec/workspace-rewind.md` 演进第六片）**：上游那句（cline）本身就是**文档提示**「大仓里 checkpoint 可能占可观存储并拖慢」；本仓连可见面都没有（开关与纪律只写在 spec/注释里）。落法 = `snapshotCost` **现算**「快照条数（`git rev-list --count HEAD`）+ 影子仓库字节（目录递归求和）」——**永不抛**，还没提交 ⇒ `ok:false` + 理由（**不假装「0 条所以没代价」**）；`daluo rewind ls` 尾部把这两个数与**关停出口**（`DALUO_SNAPSHOT=off`）摆出来，usage 同步写清。**取舍如实记**：不做「每次打点都提示」（打点每批文件类工具都发生 ⇒ 刷屏；且首次提示要进程内一次性标记，得按 `G3-36` 登记进程内状态，为一个提示不值得）。判据 core 2 + CLI 1；变异 **M1 条数恒 0 / M2 字节恒 0 / M3 删掉关停出口 ⇒ 各 1 红**。**`G3-17` 3/3 全落 ⇒ 已勾**。**① 56 / 96**。
- **第 15 批：`G3-33` 冻结的线上契约 + 只增不改棘轮已落（2026-10-13，`spec/framed-transport.md` 演进节）**：契约面（零依赖、`exports` 只公开根）早就在，但**没有任何判据盯着它有没有被改坏** —— `core/api-surface.json` 那份管「策展面有没有变」（改名/增删只是留一次 diff），**不是**「删字段算不算破坏」。落法：新 `scripts/protocol-surface.ts` 把契约冻成快照（类型**成员表**（联合记各成分）/ 常量**值**（含常量算术 —— 只认字面量的话把帧上限从 16 MiB 改小在快照里看不出来）/ 值侧签名），**棘轮对着 `HEAD` 那一版比**（改代码 + 顺手更新快照绕不过去）；破坏性 = 删导出 / 改 kind / 成员消失或改签名 / 常量值变 / 值侧签名变 / **加必填成员**（「增」必须是向后兼容地增）⇒ 红、无豁免；另钉「不 import 内部实现」。第四句「全量 payload 不进通道用 seq 回查」**如实定论为有意不同**：事件通道逐条带 payload（UI 要直接渲染），seq 的用途是续读与回查（既有三条判据，不重复造）。判据 5 条（含**闸自证**：五类破坏各命中、加可选不误报）；变异 **M1 快照漂移 / M2 删导出 / M3 改小帧上限 / M4 加必填字段 ⇒ 各 1 红**（后两条只有这张判据能拦）。一处**口径自纠**如实记：初版「新成员一律 additive」会放行「加必填字段」，已改成只有**可选**才算可加。**① 57 / 96**。
- **第 16 批：① 三条收口（`G3-03` / `G3-22` / `G3-37`，2026-10-13）**：`G3-03`（增量投影缝）**三件都有等价物** —— 纯 fold 单元 = `foldEvent`（`EventLog.append` 走增量投影）、变更通知 = `AgentSession.subscribe`（+ `RunInput.onEvent` + SSE `id=seq`）、per-session 水位 = `EventLog.lastSeq` + 派生索引的**文件级指纹**（没变就跳过该会话的重投影；C3「只落后不超前」）+ SSE 的 `since` 游标；**粒度差异与触发条件如实记**（本仓水位是文件级指纹 + seq 游标，不是「到 seq N 的持久化偏移」；要做的条件是**真出现同进程高频重复投影**——实测最重的 `GET /tokens` 只在首屏/换会话触发，是冷路径，现在做 = 没有消费方的优化）。`G3-22`（会话树 + 分支摘要）由 `G9-17` 合并覆盖，**验收映射补齐**（tree 8 条 + CLI 4 条）。`G3-37`（单调 seq / `since` 重放 / 订阅退订与异常隔离 / 审批按 requestId 双向解）**四个子语义各补映射**，五个判据文件**真跑 56 条全绿**。⇒ 三者一起勾；**① 60 / 96**（`G3` 族未勾从 7 条降到 4 条：`G3-23`/`G3-27`/`G3-28`/`G3-29`）。
- **第 17 批：`G3-23` 四件齐（2026-10-13）**：① **排序键改创建时间**（上游那条「列表不再随会话活跃上下跳动」）——行新增 `createdAtMs`（首事件 ts 权威、读不到回落文件名 `s-<ts>.jsonl`），服务端 `sessionSummaries` 与页面 `flatRows` **同一把键**（创建时间倒序 + 并列按文件名码点序 ⇒ 确定性），`lastActiveMs` 仍显示但不再当排序键，手工顺序仍最高优先；新判据「★ 活跃不让列表跳」**改动前实测红**（旧行为给 a,c,b）。② **隔离根占用一览**：`daluo worktree ls --usage`（逐个占用 + 合计 + 清理出口；**缺省 ls 不量**、`--usage` 配别的子命令 ⇒ 42；如实写明「对象库与父仓共享、不计入」）；目录字节统计与字节格式化抽成共用件（`dir-size.ts`）。③ 来源徽标 = 已有等价物；④ 临时会话分组 = 非本仓形态（agent 内部成员会话不进人类列表）；项目分组顺序 = 本仓有意不同。判据 core 3 + CLI 2（含「缺省 ls 不量」的**正控**），变异 M1/M2/M3 全真红。**① 61 / 96**（`G3` 族未勾只剩 `G3-27/28/29`）。
- **第 18 批：`G3-27`/`G3-28`/`G3-29` 三条定论（2026-10-13）**：**移出 2**（`G3-27` 云端会话分享 + 可见性控制：本仓**没有云端/分享面的任何代码**，服务端**刻意只绑 loopback**（对外开端口等于把 RCE 交给网络），等价能力是 `log --export` + `session import`；`G3-29` 多人协作：本仓的「多人」是 **agent 团队**（成员是 agent 不是人），没有人脸席位/实时同步/媒体面）—— 两条**原文逐字**留在 `TODO-archive/2026-10.md`，并写了**触发条件**（真要出托管/多人形态时）。**勾 1**：`G3-28` 线程跨端续接 = **已具备等价物** —— 线程 id = 会话日志文件名 / `sessionId`，四个入口（run/chat/tui/mcp）与 web 服务**共享同一份日志**，判据 `server.test.ts:134/146/148/160` 钉着「会话落 `.daluo/sessions`（同 CLI 约定）」与「带 `logFile` 续跑同 session 历史」；口径收窄：跨设备（云同步）那半边不在本仓形态内。**① 的 G3 族至此清零未勾**（① 62 / 94，余下是 G8 的②排低一族与 G10 的若干）。
- **第 19 批：`G10-10` 无 key 录制会话回放 + 所有权约定（2026-10-13）**：上游（dsh `session-snapshot` + `test:snapshot` + `snapshots/AGENTS.md`）两件事，本仓**不引框架**地落成：① **一份冻结的真日志夹具**（`core/test/fixtures/session-recorded-v1.jsonl`，由 `scripts/record-session-fixture.ts` 用真 runner + 脚本化 LLM 跑出来的带工具往返会话；工作区路径固定成中性临时路径）② **4 条判据**：夹具 sha256 冻结 / 零迁移可读（restore + 事件序列与 seq 链）/**重放 ≡ 当时**（折出请求含用户原话、动态上下文块、两次工具调用的原参数，调用都有配对结果）/ **规范化重序列化 ≡ 磁盘正文** ③ **所有权约定**：夹具放读它的判据旁边、owner = 读它的判据、重录要显式更新 sha（上游那句「顶层目录留给会话驱动用例、其他期望输出归 owner-local」的等价物 = **就近原则**）。**边界**：不做真 provider 的录制（要先花真 key）；价值在「冻住一份真会话，证明将来的改动没把老日志读坏/折坏」。变异 **M1 改夹具一字节 ⇒ 4 条全红 / M2 `renderSession` 丢掉行校验和 ⇒ 对账那条红**。**① 63 / 94**。
- **第 20 批：`G10-22` 关键域真闭环（2026-10-13）**：七域逐条查「有没有**真闭环**判据」——**补 3 个**：① **guardian**（真 `assembleDecisionContext` 装配 + 真 runner + 真 `write_file`：approve 真执行 / deny **一个字节没写** / 形状不对（review）**也不放行**；fixture 被当场纠正一次：写已存在文件会被 write_file 自己的 read-first 门先拦，guardian 根本轮不到 ⇒ 改成写新文件）② **TUI**（`tuiOnce` 真装配 + 真 runner + 本进程 mock LLM ⇒ 会话头/工具行/回复/日志落盘；**顺带修真缺陷**：`runOpts` 没传 `onToolCall` ⇒ headless 从来不画工具行，已改成推进同一份模型）③ **skills-fs**（磁盘 `.daluo/skills/<name>/SKILL.md` → 真 provider → 真 runner 候选（名字+描述进请求、正文不进）→ 真调 `skill` → **磁盘正文回到工具结果** → 落日志）。**其余四域已有真闭环**（council e2e / plan 真 runner + E2E / auto-memory 真 runner / computer-use「真 dispatch + 假 driver」，**真实 GUI 不在 CI 射程**）。判据 +5；变异 **M1 guardian 不拦 ⇒ 3 红 / M2 TUI 不画工具行 ⇒ 1 红**。**① 64 / 94**。
- **第 21 批：`G10-25` 元教训「边界用可表达的类型写出来」已落（2026-10-13）**：上游那条（事故 0004 的根因是结果类型**只能表达「一袋子子串」**，修法把规则升成结构 `RunnerFailureRule`）在本仓找到**同形真缺口** —— 拒绝熔断的计数靠`权限拒绝：` 这个**渲染前缀**（正常结果碰巧以它开头 ⇒ 被算成「又被拒了一次」，换来假的熔断提醒）。落法：拒绝结果带结构化载荷 `{error（人读文案，逐字不变）, code: 'policy-denied', reason}`（`tool/result.output` 是 `unknown` ⇒ **零 schema 变更**；`recovery.ts` 的 `{error, code}` 是既有先例）；识别**有结构就以结构为准**、`reason` 从结构读；前缀职责收窄成「人读 + **老日志兜底**」，老日志的误判边界如实记。判据 4 条（撞前缀不算 / 文案无关 / 零迁移 / **真 policy + 真 bash + 真 runner 的真闭环**）；变异 **M1 忽略结构 ⇒ 2 红 / M2 原因只切文案 ⇒ 1 红 / M3 不回传结构 ⇒ 1 红**。**同类已具备**：类型化错误分类闭集、`ToolOutcome` 判别联合 + `exitSemantics`/`falseGreen` 与 `output` 分开、worktree 具名错误码闭集。**① 65 / 94**。
- **第 22 批：`G10-31` 默认关闭的面：登记表 + 双向穷尽（2026-10-13）**：上游那条（多域只有 mock、真 SDK 从未跑通）在本仓的形态 = 默认关闭的面存在、**但「谁在用、证据到什么档位、等到什么才补」一处都没写**。落法**不是**「把默认打开」也不是「删掉」，而是把账做实：新 `scripts/optin-registry.ts` 登记 **9 条**（6 个旋钮 + `daluo mcp` / `createAgentSession` / `serve 对外模式`），每条写清 **开了才有什么 / 消费方 / 证据档位（闭集：生产已验证·只有测试证据·只有 mock）/ 触发条件**；弱证据**必须**给触发条件、落点**必须**存在。旋钮侧**双向穷尽**靠 `config-registry` 的新字段 `默认关的子系统?: true`（**不靠 `缺省` 文案猜** —— 那是 `G10-25` 那条元教训；两片相邻落地、同一条纪律）。**全局边界如实记**：本仓尚未发布（`G10-16` 裁定）⇒ 生产证据都还不存在，统一压在「只有测试证据」，并留一条摩擦力（出现「生产已验证」判据就红）。**闸边界如实记**：非旋钮面（CLI/包面）手列，删一条不会被机械拦住（显式编辑可被 review 看见）；机械能拦的一半是旋钮侧双向穷尽。判据 6 条；变异 **M1 摘掉标记 ⇒ 2 红 / M2 删一条登记 ⇒ 3 红 / M3 去掉触发条件 ⇒ 1 红**。**① 66 / 94**。
- **第 23 批：`G10-19` / `G10-20` 测试盲区：登记表 + 双向穷尽闸（2026-10-13）**：上游两条（四内核后端只跑一套 / 冒烟 key-gated 且不稳不能当闸）在本仓的形态 = **条件跳过点没有任何记账**（加一行 `skipIf` 是阻力最小的「让测试先绿」手段，加完之后没有东西提醒你它不跑了）。**本机补不了**（win32 要有 Windows、`bwrap` 要有允许 userns 的 Linux、真 LLM 冒烟要有 key）⇒ 落法**不是**补 runner / 引 devDeps，而是**把账做实**：新 `scripts/blind-spot-registry.ts` 登记 **6 条**盲区（凭证门 `!hasKey` 11 处 / 沙箱内核后端 `seatbelt`·`bwrap`·`unshare` / Windows 平台 / POSIX 终端与 PTY / 外部工具 `git` / 运行时环境能力 `ctx.skip()` 4 处），每条写清 **挡住什么 / 为什么此刻挡 / 触发条件 / 落点**；新 `scripts/check-blind-spots.ts` 用 **AST** 抽条件跳过点（注释里大量提到 `skipIf` ⇒ 正则必误报）做**双向穷尽**：P1 未登记 ⇒ 红、P2 僵尸认领 ⇒ 红，外加 P3 空表态 / P4 落点不存在 / **P5 冒烟不许当闸**（`check` 链里出现 `smoke` ⇒ 红；`npm test` 含冒烟但无 key 自跳过**不算**）；接进 `check` 链（`check:blind-spots`）与闸注册表（**注册表下限 7 → 8**，`spec/gate-red-proof.md` 同步），`check:gates` 每次真跑它。受检面 **373 测试文件 / 37 个条件跳过点 / 11 种形态**双向穷尽；判据 9 条；变异 **M1 摘掉认领 ⇒ 1 红 / M1b 改写法 ⇒ 2 红 / M2 新站点 ⇒ 1 红 / M3 清空触发条件 ⇒ 1 红**。**边界如实记**：不新增平台覆盖、P5 今天恒真（回退守卫）、对账粒度是形态级不是站点级。**① 68 / 94**。
- **第 24 批：`G8-20` / `G10-11` 事故复盘体例：失败叙事第一次成为可查文体（2026-10-13）**：上游那条（`Agent Notes` 2,206 篇 + `postmortem` 4 篇）在本仓的形态 = **有 `spec/`、有 `TODO.md`、有归档，唯独没有「失败叙事」** —— 事故的根因与教训散在 spec 的演进节与注释里（P2-3 的原话：「唯独缺『失败叙事』这一种可查文体」）。落法：新 `spec/postmortem.md`（固定六段 + **时间线每条恰带一个可机验证据标记**：`log <path>#<seq>` / `commit <sha>` / `file <path>:<line>` / `证据缺失: <理由>`；归档后**原文不改写**，证据日志拷进 `postmortem/logs/` 随篇入库）+ 首篇 `postmortem/0001-compaction-window-zero-writes.md`（2026-09-15 压缩窗口事故：旧缺省窗口 64k ⇒ 触发阈值只 31k ⇒ 200 轮跑满、写文件 0 次；时间线 8 条**全部指向真提交或真文件行**）+ 守卫 `scripts/postmortem-corpus.ts` 与判据 `core/test/scripts/postmortems.test.ts`（8 条）+ 体例进 `CLAUDE.md` 提交前清单（第 5 条）。**如实边界**：本仓**不检测**「发生了一次事故」（那要人的判定）⇒ 体例保证的是「**一旦写了**就不腐烂」，不是「一定会写」；早期真跑的原始日志未留档 ⇒ 体例**允许**「证据缺失」但**必须写理由**（硬要求 seq 只会逼人编一个）；历史事故**不批量追写**（把回忆当证据正是本仓禁止的）。变异 **M1 删段 ⇒ 1 红 / M2 去标记 ⇒ 1 红 / M3 改 hash ⇒ 1 红 / M4 加第二标记 ⇒ 1 红**。**① 70 / 94**。
- **第 25 批：① 收口片 —— 20 条悬项逐条定论（2026-10-13）**：① 余下 20 条按**证据**分三类落定。**勾 7**：`G8-10`（自省面 = web UI + `/page` + 轨迹视图，非上游 15.6k 独立 inspector）、`G8-11`（不变量注册表**按关注点**而非按包，等价物 = `IN_PROCESS_STATE` 等五张注册表 + 每条闸的扫描面下限）、`G8-23`（前端**实测 0 处** fold + `renderSession` **本来就是验证面**，`spec/session-replay.md:75/144` 明写不做产品出口 ⇒ **旧注记「零生产调用点 = 缺口」被更正**）、`G8-27`（假绿的三个同族 `G5-48`/`G10-13`/`G10-19+20` 全落）、`G8-29`（推理追踪在：思维链落日志 + `spec/trajectory.md`；缺的是上游的独立包形态）、`G10-30`（**实测证伪**「4 套文件锁」，并**真修掉一处同形 drift** —— `spec/decision-points.md` 的「消费现状」还停在 v1 的 `before/tool`，与 `hooks/decision-points.ts:71-84` 的**五个命名点**不符）、`G10-32`（定本仓口径 = **5 个命名决策点**（`Events` augmentation 单一来源）+ **`context/injected`**（落日志、可折出）⇒ 可枚举 + 可观测，上游「75 hook」规模不成立）。**注记不勾 2**：`G8-19`（归入 Eval 一族排低 —— 脱敏能力有两个真消费方，但「语料库」是上游 eval 的输入形态）、`G10-16`（按 `spec/tech-stack.md:147` 的裁定延迟到首次发布）。**保持未勾 11**：Telemetry/Eval 一族（`G8-01/02/03/06/12/13/14/15/16/18` + `G8-19`），全部登记「**② 优先排低（不是不做）**」。**如实记**：本批**没有新增能力**，价值在**把账做准**（7 条从「疑似待做」变成「可核实的已完成」；1 条错注记被更正；2 条写清档位）。⇒ **① 的三条完成判据全满足**（会话可恢复·可审计·可解释 / ≥3 个观测出口 / 每条闸自证会红）⇒ **① 实质收口**；唯一未决 = `G10-09`（是否引 devDeps：coverage / jscpd / publint，**待用户拍板、不阻塞 ②**）。**① 77 / 94**。
- **第 26 批：② 首批 —— 压缩/缓存面六条定论（2026-10-13）**：② 共 **101** 条未勾（G1 45 + G2 56），标签里 **54 条自称「无」** —— 最可能藏假待做，故按 ① 的教训**先勘察**。首批取压缩/缓存那一簇，**六条全是假待做**：`G1-20` **压缩连续失败熔断** = ① `summarize` 失败/为空回落 `ruleSummary`（确定性、**永不失败**）+ ② 闸拒绝后**跨轮冷却** ⇒ 不会连续失败（**如实记**：解冻靠「规模增长」而非「失败计数」，本仓没有计数器式熔断器）；`G1-22` **预留水位在**（`RunInput.compact` 的 `reserveOutputTokens` 缺省 20k，阈值 = `窗口 − 预留 20k − buffer 13k`；**依据沿用上游 p99.99，本仓没重测**——如实记）；`G1-24` `ruleSummary` 是 `summarize` 失败/为空时的**确定性兜底**（质量如实记为「浅」：首尾截断；**有意**取舍 = 压缩绝不成为会话新故障点）；`G1-27` `charsPerToken` **三级声明链**（每模型 > 提供方 > `DALUO_LLM_CHARS_PER_TOKEN`，缺省 4、坏值 fail loud）⇒ 取原文「tokenizer **或** 按 provider 声明」的**后者**，**不引 tokenizer**；`G1-48` **防抖** = `reclaimCooldown`（门槛 = 上次拒绝规模 + 绝对地板；检查在**调 `summarize` 之前** ⇒ 冷却期间**零摘要调用**）+ reclaim 闸（回收 ≤ 0 或低于地板不提交）；`G1-49` **占用可视化三出口**（`GET /tokens` + `daluo usage` 「当前压力」行 + UI chip；**命中比例**走缓存诊断行）——**没有** `/context` 斜杠命令与 footer 百分比，如实记形态差。六条各带真判据文件（`context-budget`/`continue`/`compaction`/`token-meter`/`reclaim-cooldown`/`reclaim-gate`/`compaction-reclaim-visibility`）。**本批如实记：没有新增能力，价值在把账做准。** **顺带更正一处记账笔误**（上一版把「+7」写成「+8」⇒ 待做 342 应为 343）。**② 下一批**：继续扫「自称『无』」那批（G1 余 39 + G2 56），优先缓存断点/压缩阶梯/工具面经济三簇。**② 17 / 112**。
- **第 27 批：② 第二批 —— 缓存/前缀面（2026-10-13）**：继续扫「自称『无』」那批。**勾 6**：`G1-05` **缓存失效清单**以「**断裂归因**」形态在（`prompt/cache-break` 事件 + `agent/cache-break.ts` 单一来源文案 + `daluo usage` 只在真断过时多打一行「cache 断裂：#12 工具 schema 变了；#18 静态 system 变了」）；`G1-09` **逐条缓存计数**（每条 `message/assistant.usage.cachedTokens` 落日志 + `daluo run --debug` 逐条打 `prompt N (cache M)`）——**如实收窄**：只有**读**，没有 `cache_creation`（本仓不做显式断点，见 `G1-03`）；`G1-11` **模式/状态指令走消息通道**（plan-guard 的 `[system 纠正]` 提醒是真 `message/user`（`steps/plan-guard.ts:142/158`）+ 动态块进日志（`spec/system-prompt.md` 决策 7）+ 判据「system 不含指令、块前置 user」（`spec/a2-plan-goal.md:278`））；`G1-12` **触发阈值可配**（`DALUO_LLM_CONTEXT_WINDOW_TOKENS` + `DALUO_SESSION_KEEP_MESSAGES` + 每模型 `contextWindowTokens`，**UI 字段**在 Web 设置面板 `page.js:2805`）；`G1-21` **压缩尾保留 + 可寻址**（`keepMessages`/`shadowedToolCallIds` + 切割点是真 seq ⇒ `session fork --at <摘要前>`）；`G1-47` **跨压缩点恢复**（压缩只 append ⇒ `fork --at 摘要前` 与 `session revert --to-message` 都能从存储数据重建历史）。**注记 1 真缺口**：`G1-03` **显式缓存断点** —— `rg -c cache_control packages/*/src` **无输出**，全靠 provider 自动缓存；**代价已实测记档**（Anthropic 系 10952 prompt tokens **命中 0**，`spec/llm-transport.md:189`），触发条件 = 接 Anthropic 系端点或命中率成成本瓶颈。**② 23 / 112**。
- **第 28 批：② 第三批 —— 工具面（2026-10-13）**：**勾 6**：`G2-01` **read 四护栏**（整读 256 KB / 单次 5000 行 / null-byte 嗅探 / 单次输出 100k 字符，**每条都是可行动引导**，`read-file.ts:102/111/138`）；`G2-06` **正则方言**（rg 在场用 ripgrep、缺席走纯 Node 兜底；**不做全等价**，改为**编译失败给明文 error + 已知分叉逐条记档**：不读 `.gitignore`、看不见 symlink 内文件）；`G2-09` **edit 三态 + read-first**（old==new 拒 / 0 次 not found / >1 次 ambiguous，`edit-core.ts:26` + `spec/edit-tool.md:18/55-56`）；`G2-22` **doom_loop**（形态按本仓决策收窄：**第 3 次是 advisory 提醒不是 ask**，连续 **12** 次相同调用才硬停 `repeat-loop`；理由是「先给自纠机会、零误伤」+ 非交互场景无 ask 通道）；`G2-24` **阅读上限取舍**（第三条路：**超限落盘 + `persisted-output` stub**，工具不再各自截断——bash `capOutput` 贴片已移除）；`G2-28` **重复告警链**（阈值 `[3,5,8]` 逐级升级 / 提醒体积受限 / 检测键 = 深层 key-sort 的规范化参数）。**注记 1 真缺口**：`G2-21` **参数级永久排除** —— 本仓只有**程序级**白名单（`SAFE_READONLY_PROGRAMS` 9 个程序），**没有任何危险参数表**（`-x/--exec/-S/-F` 那类会改变只读程序语义的参数没被单独拦）。**② 29 / 112**。
- **第 29 批：② 第四批 —— 工件层 / 预算 / 冻结块上限（2026-10-13）**：**勾 4**：`G1-38` **每块各自有上限**（动态上下文块 **4000** 字符/块、项目规范文件 **40000**/份、记忆每会话累计上限；超限**如实截断**并指路 `read_file`——spec 明写「**静默截断是这一族里最坑的失败形态**」）；`G2-19` **bash 输出预算**（本仓把「成功/失败三段式」换成 **dispatch 统一预算** A 级 50k + B 级批聚合；截断是 **head+tail 50/50**，注释写明「结论与报错几乎总在末尾」；`maxBuffer = 64 MiB` 超了杀子进程）；`G2-33` **spill + exact/unknown**（落盘成功 = 有文件引用可续读；落盘失败/无根 ⇒ **内联省略**且明说「完整输出未落盘…不要从部分输出推断整体」+ 标不可再压；权限拒绝是**结构载荷**故不会被折进 truncated）；`G2-35` **2000 字符预览 + `<persisted-output>` 包装**（幂等靠 **`<toolCallId>.txt` 唯一命名**，不用 `wx`——如实记）。**注记 3 条真缺口**：`G2-34`/`P0-05`（**同一件事**：落盘/摘要/回读三格在，**缺工件完整性校验**——`writeFile` 无 hash，读回不校验）、`G2-36`（与上一格同源）、`G1-42`（MCP 延迟加载：**已登记排低且带实测证据**——300 次调用 / 40+ 工具 / 0 次选错）。**② 33 / 112**。
- **第 30 批：② 首次「真实现」—— `G1-43` 压缩降级路径主动披露（2026-10-14）**：前四批是**清账**（把「自称无」的假待做逐条核实）；本批起转到**真做缺口**。`G1-43` 的缺陷对象很实在：LLM 摘要**不可用**（回调抛错 / 返回空）时，`compactSession` **静默**回落规则摘要 —— 用户与日志都看不出「这次其实是首尾截断，不是语义摘要」。落法两处：① `compaction/summary` 新增可选 **`summarySource` 四态闭集**（`explicit` / `llm` / `rule` / **`rule-degraded`**）——**把「降级」与「常规规则兜底」分成两个值**（合成一个 `rule` 的话，读侧就分不出「这次坏掉了」还是「本来没用 LLM」——正是 `G10-25` 那条「边界用可表达的类型写出来」）；② 真降级时 `warnSummaryDegraded` **出声**（`[压缩] 摘要降级：<原因>`），而**常规规则兜底不出声**（否则噪音淹没真信号）。**消费方两个**：事件（`daluo log` 可审计）+ `daluo run/chat --debug` 新增「压缩降级 · 规则摘要」一类（`spec/b1-cli.md` 同步改成四类）。**TDD**：判据 6 条（显式 / LLM 成功 / 抛错 / 返回空 / **没给 summarize ⇒ 不吵** / 旧事件零迁移）+ `cli` 侧 1 条；变异 **M1 不记 rule-degraded ⇒ 1 红 / M2 不出声 ⇒ 1 红 / M3 两值合一 ⇒ 2 红 / M4 常规路径也出声 ⇒ 1 红**。`schema.ts`（点名巨石）+10 行按闸正路入账（`scripts/source-budget.json` notes 有日期与理由）。**② 34 / 112**。
- **第 31 批：`G10-09` 收窄收口 —— ① 的最后一条 G10（2026-10-14）**：用户拍板「**不引** coverage / jscpd / publint 三个 devDeps」（理由逐条落进 `spec/module-hygiene.md`：覆盖率——本仓 4079 条判据多为真跑，per-file 100% 达不到也不该追；jscpd——`G10-30` 实测本仓**没有**同类重复实现；publint——`G10-16` 已裁定当前无发布需求 ⇒ 无消费方）。⇒ 落**自写半边** `scripts/check-module-hygiene.ts`（复用 `code-graph.ts` 的编译器级 `extractFile`，**零新依赖**）：**P1 幽灵依赖** / **P2 僵尸依赖**（**两级**：`@daluo/*` 按包查、外部 npm 包按**全仓**查——cli 的 `dependencies` 是 `build.ts` 的 `externalDeps()` 构建期生成的 bundle-externals，按包查第一天就会误报 5 条）/ **P3 孤儿模块**（入口 = `exports` 目标 ∪ `bin`/`main` 的 `dist→src` 映射 ∪ `index.ts`/`internal.ts`）/ **P4 入口不存在**。**闸上线当天抓出两处真问题**：① `@daluo/cli` 的 `src/serve.ts` import `@daluo/server` **却没声明**（靠 workspace hoisting 侥幸能跑）⇒ 加进 devDependencies；② `@daluo/core` 声明 `@daluo/cosmokit` 而 **src + test 一处都没用**（真正用方是 `@daluo/cordis`）⇒ 删（`package-lock.json` 同步）。判据 8 条 + 注册进闸注册表（**下限 8 → 9**）+ 接进 `check` 链。变异实测 **M1 去 P1 ⇒ 自检 `exit 2` / M2 去 P2a ⇒ 首轮**竟然** `exit 0`（自检分不出 P2a/P2b）⇒ 补一条自检样本后 `exit 2` / M3 去 P3 ⇒ 自检 `exit 2` / M4 P2b 退回按包查 ⇒ 真树 `exit 1`**。⇒ **① 至此只剩「有意排低（16 条 G8）+ 延迟（`G10-16`）」**，**没有任何待用户拍板项**。**② 34 / 112**（本片属 ①）。
- **第 34 批：kimi-code 首读（每产品一 agent 的第 1 份交付，2026-10-14）**：kimi-code 是 A–L 审计**从未覆盖**的新仓（窗口内 61 提交），由 subagent 首读（图工具：2415 文件 / 10089 符号 / 17538 边）。**新增 3 条真缺口**：① **`G5-58` 多 agent 交付的合并门** —— kimi 本轮长出 `tower` 子系统，把「能不能合」做成一组**具名 block**（`evaluateMissionGate`，`missionGate.ts:93`，每条 message 点名下一步该调哪个工具）+ `MAX_REVIEW_ROUNDS=5` + **review 与 tip 绑定** + workspace 独占/分支租约 + 主检出危险命令前缀否决；本仓实测 `merge gate|review round|branch lease|missionGate` **零命中**（team/workflow 的产出**没有合并契约**）。② **`G3-41` 会话标题的 kind 语义**（`titleKind: custom/generated/replaceable`，**永不覆盖用户改名** + 三种摘录源 + 并发合流只调一次模型 + 失败只 debug）—— 本仓 `session/title.ts` 仅 98 行、只有「首条消息兜底」。③ **`G2-63` 模型可见的工具结果带 wall-time 头**（只给 shell/IO/Agent/MCP 加，廉价本地读不加）—— 本仓 stub 只报尺寸与行数（**如实划界**：耗时已可从事件 `ts` 派生，本条要的是写进**模型可见正文**）。**补注 2 条**：`G6-68`（kimi `trustDisclosureService`：**枚举四类将被激活的对象** + realpath 收敛 + 披露紧挨 trust 门）、`G8-04`（kimi fork 时**读时比对**首请求前缀并上报；undo 只截尾不算失效、只有 compaction 改前缀才算）。**另如实记**：kimi 的「重复熔断 / LLM first-byte 超时 / compaction 溢出」三处**本仓更强或等价**；「动态工具面」与本仓 `G1-01`（工具定义会话初冻结）**有意分叉**。**总条目 482 → 485**。
- **第 35 批：pi / wave 并账（2026-10-14）**：两份 subagent 交付（`pi_deep2`、`wave_deep`）逐条复核后并账。**pi（下一代内核 `durable` + `chord`）新增 4 条**：`G1-51` **追加式上下文编辑**（定向 omit/replace 某条 early entry；本仓 `fold` 是整表投影、`rg "omit|contextEdit|replaceEntry"` 零命中）、`G2-64` **工具调用协议层自证**（为断头调用合成 error result + 首条 system 领跑；本仓 `to-llm.ts` 不合成、`fold.ts:417-421` 对孤儿结果**直接 throw**）、`G10-39` **复制状态原语**（结构共享不可变 revision + snapshot→delta 订阅 + `WeakSet` 跳过已校验容器）、`G7-32` **provider 原始流事件出口**（`onProviderStreamEvent` 那类；本仓 `rg` 零命中）。**wave-agent 新增 3 条**：`G7-33` **mid-stream 断连兜底**（非流式重发 + 定向丢弃半截消息；本仓 `spec/llm-errors.md` 边界 3 明文「不可重试」）、`G5-59` **turn 级共享预算账本**（主循环与 workflow 共享、只记 completion）、`G5-60` **子代理结果 schema 化**（schema 工具 + nudge，不用 forced `tool_choice`）。**补注 2 条**：`G9-13`（宿主↔agent 的 **stdio JSON-RPC 契约**：多会话路由 / 通知面 / daemon 重连，是 IDE 插件的前置）、`P0-20`（wave 的 hook 三形态：**异步回灌 asyncRewake**（唤醒条件收严到仅 exit 2）/ `additionalContext` 与阻塞**正交** / **退出码表**）。**如实记**：pi 的 durable/chord 是**实验性下一代内核、尚未接管它的出货 CLI**（`coding-agent` 不依赖二者）——所以这些是**读设计**而不是「它已上线」；本仓与之的三处**有意分叉**（单日志无侧车 / SQLite 只作可丢弃派生 / 事件日志即真相）保持不改。**总条目 485 → 492**、① 97、② 115、④ 60、⑥ 33。
- **第 36 批：dsh 精读第一刀（我自己做，2026-10-14）**：从图分析挑入口（按目录符号数 + **入边**排序 ⇒ 内核契约 = `api/session-controller/src/types.ts`(入边 41)、磁盘契约 = `session/session-persistence-jsonl/src/format.ts`(26)）。**新增 1 条**：`G3-42` **归档会话日志的压缩出口**（dsh 的 `JsonlCompression = 'zstd' | 'none'`，物理后缀 `.jsonl.zstd`；本仓 `rg "zstd|gzip"` 零命中、`session archive` 只改可见性 ⇒ **归档 ≠ 省盘**；边界：若做只作用于**已归档**日志）。**三条已覆盖（形态不同，逐条留证）**：会话 id 的路径安全（dsh **编码 id** vs 本仓 `resolveSessionFile` **三道门**：basename / isWithinDir / realpath 判包含）、日志 offset（dsh `SessionLogOffset` vs 本仓 **seq** + 反向块读）、截断修复（本仓**多了 `repairs` 账**）。**一条裁定补证**：dsh 已走到「格式版本 + v3→v4 迁移 + 读不了具名拒绝 + format catalog」⇒ 写进 `spec/session-event.md` 的裁定旁作**届时底稿**（本仓裁定**不变**）。**没读的如实记**：dsh 的体量在产品壳与插件生态（`client` 3748 符号 / `experimental` 1864 / `api` 659），下一刀从 `client` 的**前后端切法**与 `llm` 的**路由投影**入手。**总条目 492 → 493**、① 98。
- **第 37 批：dsh 精读第二刀并账（`dsh_deep3` 交付，2026-10-14）**：新增 5 条 —— `G3-43` **会话工作目录服务**（cwd 一等化）/ `G9-56` **传输层流内上行** / `G1-52` **system prompt 作为 surface node** / `G2-65` **工具变更的模型可见通知 + 工具历史 fold** / `G9-57` **Host-owned 定时提醒**；**三条旧结论反转**（`ignorable` 信封、`SESSION_FORMAT_VERSION` 3→4、worktree 隔离 ⇒ 均已覆盖，逐条带 `文件:行号`）+ **8 条「查了但不是缺口」**。全部留痕在 `TODO-archive/2026-10.md`。**总条目 493 → 498**、完成 162、待做 **331 → 336**、① 99、② 117、⑦ 57。
- **第 38 批：Tianshu-harness（天枢）Meridian 代码图设计深读并账（`tianshu_deep` 交付，2026-10-14）**：窗口内 **0 提交** ⇒ 只做设计深读（`src/repo/` 19 文件 4148 行 + 四个消费面；测试密度实测 **20 文件 / 202 个 `it()`**，旧记「17 cases」已过时）。**`spec/code-graph.md` 的七条上游结论无一过期**。**新增 2 条**：`G2-66` **`repo_graph` 索引陈旧检测**（编辑后标脏 + 查询前比 hash；本仓只校验 version、`spec/code-graph.md:55` 自述的记录比对**未实现** ⇒ 改完文件再查图**静默返回旧行号**）、`G4-51` **impact 模式（传递影响面 + 应跑测试）**（本仓 `who-imports` 只给直接引用方、索引无测试概念）。**补注 2 条**：`G1-44`（天枢 `flow` 是符号级 + 限桥 ≤1、`file:*:0` 占位；本仓 `flow` 起步即退化为文件级 BFS）、`G4-49`（新鲜度靠 hook + per-file `needsParse(hash)`；删除文件把入边**复活为 pending 占位**而非静默断裂）。**「查了但不是缺口」9 条**（tree-sitter/多语言、SQLite 迁移、Physarum/信息素、`surgical-shaper`、框架特化抽取、`<codebase-index>` 常驻注入、import-graph 预取、MeridianDb 兼作遥测库等）。**总条目 498 → 500**、③ 51、② 118、待做 **336 → 338**。
- **第 39 批：ZCode 首读并账（每产品一 agent 的第 4 份交付，2026-10-14）**：ZCode = pnpm 单仓多包，**内核不在顶层 `packages/` 而在 `apps/zcode-cli/packages/*`**（core/bootstrap/contracts/tui + 20 多个以包存在的插件）；切法 = wire 契约包（约 100 个事件的 `as const` 目录）→ 引擎包 → 三套壳（CLI/TUI、Electron、HTTP+remote）。**新增 3 条**：`G8-33` **工具批边界与排期落日志**（本仓并发分组只活在内存 ⇒ 事后不可复原）、`G10-40` **豁免带到期日**（notes 与盲区表的「触发条件」都靠人记得回看）、`G3-44` **可回退性事先可查**（闭集三态，而不是按下去才知道）。**补注 3 条**：`G1-02`（微压缩的**第三条路**：本地清 + 空闲/水位双触发 + 最小收益门 256 + 回滚 ⇒ 触发条件**不再必须等 Anthropic 端点**）、`G2-21`（按**取值形态**建模 + 跳值 token）、`G7-33`（断连恢复要落成**日志状态机**）。**顺带真修掉一处假绿**：`scripts/code-graph.ts` 的 `ROOTS` 写死 ⇒ 对本仓之外漏根（独立提交 `f586168`）。**总条目 500 → 503**、① 102、待做 **338 → 341**。
- **第 40 批：codex 设计深读并账（`codex_deep` 交付，2026-10-14）**：窗口内 **0 新增提交**（本地 clone 274 提交，最新 2026-09-07）⇒ 与 G 篇同一快照、G 篇结论仍成立；本轮读 `compact*.rs` 4105 行 / `unified_exec/*` 6510 行 / `rollout/src/*` 15395 行。**新增 3 条**：`G1-53` **压缩保留窗口按 token 预算**（本仓按**条数**，`DALUO_SESSION_KEEP_MESSAGES` 缺省 40 且**单条无上限** ⇒ 一条大 `read_file` 就能让「压完仍超阈值」；上游按 20k token 预算从新往旧重放 + 单条超限截断收手）、`G2-67` **`terminal` 自带 clip 绕过统一结果预算**（未声明 `maxResultSizeChars` ⇒ 预算永不触发；`clip` 保留**头部**丢**尾部**，与 P0-06 口径自相矛盾；上游头尾对半 + 显式 `omitted_bytes`）、`G3-45` **会话列表/血缘的派生索引**（`daluo ls` 对每份日志**全量 fold**；上游真相 JSONL 与状态库分家 ⇒ 复用本仓 `search/derived-index.ts`，损坏回落 fold）。**补注 1 条**：`G3-42`（压缩出口的四条判据：保 mtime+权限位 / 身份 CAS / 解码校验通过才删原件 / tmp 按龄回收）。**另记**：报告点出的「会话日志权限吃 umask（0644）」是同一天**独立落掉的**（见 `91aa5be`）。**总条目 503 → 506**、① 103、② 120、待做 **341 → 344**。
- **第 41 批：sirius / vega 设计深读并账（`sirius_vega_deep` 交付，2026-10-14）**：sirius 窗口内 9 提交**全是「去 opencode 化」Phase A–G**（删空壳包、SDK 客户端改名、摘 opencode 导入源/ACP/插件互操作、品牌与护栏）⇒ **内核零新增、F 篇 42 条结论全部仍成立**；vega **0 提交**（H 篇即当前事实）；图工具对 vega（Python）只索引到它的 `web-ui`（3 文件），Python 侧走 rg/sed —— **工具边界如实记**。**新增 1 条**：`G10-41` **Web 页面的 fetch 端点 ⊆ 服务端端点表**（`page.js` 60 处 `fetch(`、43 个唯一路径；端点表在 `server.ts:3930` 且已由 `handle.routes` 暴露 ⇒ 端点改名**没有任何闸会红**；上游用 codegen，本仓取便宜形态 = 静态交叉检查 + 阳性对照夹具 + 如实列未覆盖）。**补注 2 条**：`G4-46`（条目名里的「热重载」与 `spec/plugin-system.md` 的 Out-of-Scope 2 冲突 ⇒ 拆成「配置映射变更（可热）／模块代码变更（须重启）」两半各有判据 + 未知插件要列可用项）、`G9-13`（持本地投影的客户端**写路径要 seq 协商**；本仓读侧已有）。**反面教材 2 条**（写进「值得借」）：vega 的「热重载」是**半截且零消费方**、`contract.md:57` 说的 manifest schema 版本**代码里根本没写** —— 凡验收面写「热重载 / 版本号」这类状态词，**必须配一条能真造出反例的判据**。**总条目 506 → 507**、① 104、待做 **344 → 345**。
- **第 42 批：claudecode 设计深读并账（`cc2` 交付，2026-10-14）**：无 git（泄露版快照）⇒ 只做机制级深读（图 1332 文件 / 47.6 万行 / 11163 边）。**新增 6 条**：`G1-54` **断裂判据改为「实测 `cache_read` 下降触发 + 指纹只作解释」**（本仓在**发请求前**纯指纹判 ⇒ 假阳）、`G1-55` **归因补时效维**（5min/1h TTL + 「无客户端改动 ⇒ 大概率服务端」；本仓零时间字段）、`G1-56` **预期下降的抑制通道**（`notifyCacheDeletion`/`notifyCompaction` ⇒ 本仓回收/压缩自己造的下降被记成故障）、`G1-57` **回收闸补缓存冷热维**（冷时清是纯收益、热时清是负收益；本仓闸只有大小地板 + token 冷却）、`G8-31` **同步热路径慢操作探针**（阈值 + 归因到调用点 + **默认零开销**；本仓卡住只会报「停顿」说不出是谁）、`G8-32` **派生物保留期 + 让路式后台清理**（本仓 `.daluo/` 四个目录全无保留期）。**查了但不是缺口 12 条**（`ToolSearch` 已排低且实测 0 错选、`HeadTailBuffer` 上游其实只是平凡的 `CircularBuffer`、VCR 夹具本仓更强、配置 schema 上游也没有 JSON Schema 等）。**最该借**：**触发与解释分离**（真金白银的 token 下降当触发、代码指纹只当解释 —— 本仓现在是反的）+ **探针必须默认零开销**（少任何一点，探针本身就成了要观测的问题）。**总条目 507 → 513**、① 106、② 124、待做 **345 → 351**。
- **第 43 批：opencode 设计深读并账（`opencode_deep` 交付，2026-10-14）**：HEAD 2026-07-05（简报记的「0」是日期窗口口径，非空仓）；**LLM 面已抽成独立 SDK `packages/llm` + `route/` 一层**（旧篇行号全废）、**TUI 从 Go 换成 TS/Solid**（全仓 0 个 `.go` ⇒ 旧篇凡引 Go 文件的结论作废）。**新增 3 条**：`G2-68` **LSP 握手补全**（本仓 `lsp/client.ts:138-142` 只发 `{rootUri: null, capabilities: {}}` ⇒ 服务端没有工作区概念，而「改完自动看诊断」本仓**已产品化**）、`G2-69` **诊断版本水位 + pull 模型**（本仓 FIFO 无 version ⇒ 去抖 server 上「上一条 DID 的 push」会记到本次头上，且**错诊断进 tool/result、随 fold 进下一轮上下文** = 可重放的错）、`G7-34` **失败现场的可诊断上下文 + 统一脱敏**（本仓 `LlmHttpError` 只有 status+retryAfterMs，`redact`/`x-request-id` 全仓零命中；**两半必须同落**，只加上下文就是把 key 写进日志）。**补注 5 条**：`G7-05`（401/403/缺凭据**三档**语义，本仓 403 被指去改 key）、`G9-18`（上游证明「UI 与引擎只剩一条协议缝」可落地 + 快照⨝增量的**合成规则表**当验收清单）、`G5-29`（上游同样**刻意避开** provider 原生 JSON mode）、`G7-02`（**四轴**声明：protocol/endpoint/auth/framing，别做一张大矩阵）、`G7-24`（模型目录的**缓存与离线**纪律：5min TTL / 读坏即删重取 / 离线兜底）。**顺带真修掉第二处漏面**：图工具不收 `.tsx` ⇒ 对 opencode 漏掉 **561 个 tsx**（独立提交 `9f837af`）。**总条目 513 → 516**、② 126、⑥ 34、待做 **351 → 354**。
- **第 44 批：真实现① —— `G2-68` LSP 握手补全（2026-10-14）**：opencode 深读点出的**根因级**缺陷在**同一天落地**：`initialize` 只发 `{rootUri: null, capabilities: {}}` ⇒ 服务端**没有工作区概念**（推不出 tsconfig / 项目根，而「改完自动看诊断」早已产品化）；**第二处更硬** —— `handleBody` 把「带 id **且**带 method」的 **server→client 请求**当成「未知响应」静默丢弃 ⇒ 服务端一直等回复（真 server 上就是挂住），而 JSON-RPC 要求不知道的方法**也必须回错误**。修法：带真实 `rootUri`（`cfg.cwd` 的 `file://`）+ `workspaceFolders` + 只声明**我们会应答 / 会消费**的两项能力；新增 `answerServerRequest`（`workspace/workspaceFolders` 回列表、其余回 `-32601`、写失败只吞不抛）。判据 **1 条用行为而非日志**（探针 server 把 hover **挂起**直到收到那一问的应答 ⇒ 不答就回 `NO-REPLY`），**变异 2/2 真红**；`spec/c3-lsp.md` 演进节。**完成数 162 → 163**、待做 **354 → 353**。
- **第 45 批：真实现② —— `G2-67` 终端输出裁剪口径对齐（2026-10-14）**：codex 深读点出的第二处：`terminal` 工具自带 32 KiB 内部 cap 且**只留头** —— 既与 `spec/result-budget.md` 的「为什么不是工具内 cap」相反，也与**会话层**（`session.ts` 的 `delta.slice(-maxReadBytes)`，保尾）和统一预算（`truncateMiddleParts`，首尾保留）相反 ⇒ **把会话层刚保住的最新输出又丢掉**。落法（该条目自己列的「或至少」那条）：`clipTerminalOutput` 改**头尾保留 + 中段省略 + 如实报原文长度 + 给可行动下一步**（`action=read` + `offset/limit` 分页重读），并保证返回值不超上限（否则统一预算会再裁一次）。判据 2 条（**先红**）、变异 **1/1 真红**（改回只留头 ⇒ 尾标记与「中段省略」双双落空）。**残余如实记**：这是「改对了哪一端」，**不是**「取消了工具内 cap」——交给统一预算要先定 `action=read` 的默认页大小与落盘后的可读性（已写进 `G2-67` 残余条 + `spec/result-budget.md`）。**完成数 163 → 164**、待做 **353 → 352**。
- **第 46 批：真实现③ —— 缓存断裂「先量后解释」（`G1-54`/`G1-55`/`G1-56` 一批，2026-10-14）**：claudecode 深读点出的最重一条，同天落地。**旧口径的错**：在**发请求前**纯按指纹差异写断裂事件 ⇒ 「前缀确实改了但缓存照样全命中」被记成断裂（假阳），命中率诊断里多出不是故障的故障。**新口径**：① **触发**只认 provider 真回的两个数（`drop ≥ 2000` 且 `cacheRead < 0.95×上一轮`，对齐 claudecode `promptCacheBreakDetection.ts:484-495`）；任一侧没 `cachedTokens` ⇒ 判不了就不报，冷启动不算断。② **指纹只当解释**：发送前算好差异攒在进程内，真降了才随事件写出去 ⇒ `findings` **可以是空数组**（而无客户端改动却掉命中正是最该看见的那种）。③ **时效维**：事件带 `sinceLastAssistantMs`（从日志末条 assistant 的 `ts` 推，不加新状态），读侧按 >1h / >5min / <5min 三档说人话。④ **自造的下降不算故障**：压缩/回收紧随其后 ⇒ 标 `expected` + `expectedReason`，`breaksTotal` 只数非预期的、另有 `expectedDrops` 单列（`daluo usage` 多一行）。判据 core 22 + CLI 14；**变异 2/2 真红**（触发换回指纹制 ⇒ 两条新判据红；去掉预期识别 ⇒ 识别判据红）。**完成数 164 → 167**、待做 **352 → 349**。
- **第 47 批：真实现④ —— `G1-57` 回收闸补「缓存冷热」维（2026-10-14）**：**同一天第四条**（同属 claudecode 深读那一簇）。**缺陷**：`shouldCommitReclaim` 的两个地板只回答「回收量够不够大」，从不问「**现在的前缀缓存还热吗**」—— 而这道闸的全部理由就是「别炸暖前缀」；冷的时候（空闲超窗 / 服务端 TTL 过期）前缀**反正要重建**，那次重建不是我们这次清理造成的 ⇒ 相对地板失去意义。**落法**：`shouldCommitReclaim` 收 `cacheCold`；冷热由 `prefixCacheCold(sinceLastAssistantMs, SERVER_CACHE_WINDOW_MS=5min)` 判（间隔从**日志末条 assistant 的 `ts`** 推，不加新状态；**无从得知一律按「热」** = 保守方向永远不动地板）；冷 ⇒ 只守**绝对地板**（回收不到 2k 连摘要调用的钱都不值，与冷热无关）并给出判决 `reclaim-cache-cold`（**说清是靠冷过的，不是回收量够大**）。判据 +3、**变异 1/1 真红**（去掉冷放行 ⇒ 该判据红）。`spec/compaction.md` 演进节 + `source-budget` 显式入账（schema 的 reason 闭集 +1 行）。**残留如实记**：窗宽仍是常量 5min，还没接「按 provider 声明 TTL」（真接 1h TTL 时挂在 `G1-03` 那条线上一起做）。**完成数 167 → 168**、待做 **348**。
- **第 48 批：真实现⑤ —— `G2-69` LSP 诊断的版本水位（2026-10-14）**：同日第 5 条。**缺陷**：等待语义「注册在前、FIFO、一次 push 解一个 waiter」**不带文档版本** ⇒ 去抖型 server（clangd 一类）会把**上一条 didChange 的**诊断推过来，而它会被记到本次头上 —— 错诊断进 `tool/result`、随 fold 进下一轮上下文，**这条错是可重放的**。**落法**：`waitForDiagnostics(path, timeoutMs, { version })` 带上「等的是哪一版」（manager 传它刚发出去的那个 version）；**带了版本**的推送只解「等这一版」的 waiter、版本对不上就丢弃并继续等；**没带版本**的推送不按版本过滤（不能因为对方不发就永远等下去）；`LspDiagnostics` 也带上 `version`。判据 **1 条真 spawn 探针**（先推 v-1、30ms 后推 v ⇒ 必须解到 `FRESH-v2`）、**变异 1/1 真红**（去掉版本过滤 ⇒ 解到 `STALE-v1`）。**如实记**：本条只算**半边**（版本水位），**pull 模型（LSP 3.17 `textDocument/diagnostic`）没做** ⇒ 按本仓口径（部分落地**不勾**，同 `G5-47`/`G10-12`）**条目保持未勾**、**完成数不变（168）**。
- **第 49 批：真实现⑥ —— `G8-31` 同步热路径的慢操作探针（2026-10-14）**：同日第 6 条。**缺陷**：`JSON.stringify(整段历史)` / 逐轮投影 / 逐个文件读盘哈希都是**同步**跑在主线程上的；`stall-watchdog` 能说「**卡了**」却说不出「**卡在谁身上**」。**落法**：新 `packages/core/src/perf/slow.ts` 的 `measureSync(label, fn)` 薄包装 —— **默认零开销**（阈值 `Infinity` ⇒ 只做一次 `!==` 比较就直通，**连 `Date.now()` 都不调**，判据直接拿 `Date.now` 的 spy 调用次数当证据）；**只在真慢时才构描述、才读栈**；**重入守卫**防「日志慢 ⇒ 写日志 ⇒ 再测」自激；坏配置（NaN/0/负）回落到不测；产物**只进 stderr**（`--debug`，与既有调试行同一档，不进会话日志也不碰 stdout）。接三个真热路径：`fingerprintPrompt`（每轮 stringify 整段历史 + 工具面）、`foldToLlmMessages`（每轮投影整段历史）、`hashMutatedFiles`（证据门逐文件读盘哈希）。阈值：`--debug` 下缺省 **100ms**（`DALUO_SLOW_OP_MS` 可覆写）—— **不抄上游的 dev 20ms**（本仓是行式输出，20ms 会把正常操作全报出来、噪声淹掉真信号）。判据 core 4 + CLI 2；**变异 2/2 真红**（默认路径读时钟 ⇒ 零开销判据红；去掉重入守卫 ⇒ 自激判据红，实测跑 59s 才结束）。**且按 `G10-31` 登记**：`DALUO_SLOW_OP_MS` 标 `默认关的子系统` + `optin-registry` 一条（证据档位 = 只有测试证据、触发条件 = 首个「卡住但说不出卡在哪」的真实现场）。**完成数 168 → 169**、待做 **347**。
- **第 50 批：真实现⑦ —— `G8-32` 项目状态目录的回收（`daluo gc`，2026-10-14）**：claudecode 那一簇的最后一条，同日第 7 次闭合。**读代码时发现原推荐要收窄**：`tool-results/*.txt` 是**被会话日志指向**的（stub 里明写路径，`buildPersistedStub`）⇒ 按龄删它 = **打断旧会话重放**。**最终口径（三档全引用/声明驱动）**：① `orphan-tool-result` —— 文件名**不再出现在任何会话日志（含 `.repairs`）里**的溢出件；② `disposable-index` —— `.daluo/index/*.sqlite`（`spec/derived-index.md` 明写可丢弃）且**够旧**（30 天）；③ `atomic-temp` —— 本仓原子写残骸 `*.{8hex}.tmp` 且**够旧**（1h；太新的可能是正在写的那一个）。**`sessions/`（真相）、`snapshots/`（回退数据）、`memory.jsonl`、`worktrees/`（真 git 工作树）永入候选**（判据钉住）。**缺省只看不动**（本仓第一条会删东西的命令）：`daluo gc` 出计划、`daluo gc --apply` 才动手，两者打印同一份；**先校验后副作用**（apply 逐条重验形状，不符即拒删并出声）。**自动清扫 + 让路**：`maybeAutoGc` 24h 节流（书签 `.daluo/gc-state.json`）、只做便宜的两类（**不扫孤儿** —— 那要读全部日志）、绝不抛；**只在 `daluo run` 的收尾**跑，交互式 `chat`/`tui` **不跑**（本仓对上游「用户一分钟内操作过就让路」的映射，已如实写进 spec）。判据 core 7 + CLI 4；**变异真红**（去掉引用检查 ⇒ 两条红；去掉形状校验 ⇒ 拒删判据红）。**完成数 169 → 170**、待做 **346**。
- **第 51 批：真实现⑧ —— `G1-03` 显式缓存断点（2026-10-14）**：② 里最后一个真缺口。**依据就在 spec 自己那张实测表**：`claude-opus-4-6` **10952 prompt tokens 命中 0**，而表下的结论是「**Anthropic 的 0 不是不支持，是没人打断点**」；同时表也写了「**别把断点式当通用解**」（DeepSeek / OpenAI 系是自动缓存，插它没收益）。**落法**：新 `llm/cache-breakpoint.ts` —— **只挂一个**断点（多挂只增加写放大与失效面，没有额外读收益）、挂在**最后一条有正文的 user/assistant 消息**上（断点语义 = 「到此为止整段前缀可缓存」，放增长点尾部才能让下一轮长前缀命中）、尾巴是 `tool` 消息时**往回找**（`tool` role 的 content 在 OpenAI 形状里是纯字符串，改成块数组是**不合法请求**）、低于**最小可缓存前缀 1024 token 不挂**。**开关**：`DALUO_LLM_CACHE_BREAKPOINTS=1`，**缺省关**（在 `G7-01`/`G7-02` 的路由能力声明落地前，声明只有「用户显式开」这一形态）—— 按 `G10-31` 在旋钮表标 `默认关的子系统` + `optin-registry` 一条（触发条件 = 拿到 Anthropic 形状端点并实测「开断点后 `cachedTokens > 0`」）。**最关键的一条纪律**：断点**只是线上形状** —— 不进指纹、不进日志、不进 fold（判据直接钉「日志里一个 `cache_control` 都没有」，否则每轮指纹都变、断裂归因天天假阳）。判据 core 8 条（纯函数 5 + E2E 3）；**边界如实记**：标记随尾部移动 ⇒ 上一轮被标记那条会从内容块数组退回字符串（Anthropic 视二者为同一内容；**若网关按原始 JSON 哈希则会破坏前缀**，触发条件已写进 spec）。**完成数 170 → 171**、待做 **345**。
- **第 52 批：真实现⑨ —— ① 的两条小闸（`G10-41` + `G10-40`，2026-10-14）**：① 的收尾片，两条都是**静态交叉检查**。**`G10-41` Web 端点交叉检查闸**（新 `scripts/check-web-endpoints.ts`）：前端 `page.js` 的 `fetch(\/…)` 与 `server.ts` 的 `端点定义` 表**交叉比对** —— 端点改名此前只在**运行期** 404（用户点到才知道），现在**有闸会红并点名行号**。三向判定：P1 字面量路径匹配不到端点 ⇒ 红；P2 `fetch(变量)` 这类**静态看不出来的逐条计数报出**（实测 60 处里 58 条字面量、2 条看不出来），不假装全覆盖；P3 扫描面下限（字面量 <20 或端点 <20 ⇒ 闸自己失效 exit 2，端点表改名不会静默放行）。两处细节：参数化端点用**静态前缀**认（`/runs/:id` ↔ `\/runs/ + id`）、拼接取**最左字面量**。按规矩三步走（脚本 + `check:web-endpoints` 进 `check` 链 + `gate-registry` 一条**含真夹具构造器**）⇒ `check:gates` 每天真跑一遍「塞违规样本必红」，本仓闸数 **9 → 10**。**`G10-40` 豁免带到期日**：`source-budget.json` 的 `notes` 可带 `expires: YYYY-MM-DD`，`expiredNotes()` 判「到期 / 日期读不出来 ⇒ `expired-note` 违规（回去复核：续期并说明为什么还成立，或把 ceiling 调回实测值）」；没写不报（历史留痕本就该长期保留）。**如实记**：**没给任何既有 note 加 expires** —— 它们都是常驻能力的增长理由、不是临时绕过，「为了用上字段编一个期限只会长出一张没人当真的表」；闸自检也覆盖这条规则（过期必抓、未过期不许误报）。**完成数 171 → 173**、待做 **343**。
- **第 53 批：真实现⑩ —— `G2-21` 只读白名单的参数级永久排除（2026-10-14）**：一条**真安全缺口**。**缺陷**：白名单是**程序级**的 —— 而「程序只读」**不等于**「这一串 argv 只读」，最刺眼的 `rg --pre 'sh -c ...' pattern .`：`--pre` 的取值是**会被执行的外部命令**，而分词器只看到一段**带引号的字面量**（不是「动态词」）⇒ 整条命令「干净」+ 程序在白名单里 ⇒ **被自动放行**。**落法**（新 `agent/unsafe-flags.ts`）：声明式表 `程序 → [{旗标, 取值形态, 原因}]`，在**两处**自动放行路径生效（规则 DSL 的 allow 路径 + 最终档位 gate）；口径四条（① **按取值形态**建模而不是「危险 flag 黑名单」——「是不是旗标」与「后面要不要吃一个 token」是两件事；② 命中即**不自动放行**、落到既有 ask，**不是 deny**（`tail -f` 在排障里完全正常，只是不该被当成「只读安全」悄悄放行）；③ **`--` 之后全是操作数**（`rg -- --pre .` 里的 `--pre` 是搜索词）；④ **短旗标簇逐字符看**（`tail -nf 10`）+ **包装链各层都看**）。当前两条：`rg --pre`（取值会被执行）、`tail -f/-F/--follow`（长跑不返回）。**如实记**：条目点的 `-x`/`--exec`/`-S` 属于 `xargs`/`find`/`env -S`，它们**都不在**本仓白名单里（`find -exec`、`xargs` 早被建模成**内层命令**、根本不走自动放行）⇒ 那几项不适用。判据 5 条（纯函数 4 + 策略级 1）；**变异 1/1 真红**。**完成数 173 → 174**、待做 **342**。
- **第 54 批：真实现⑪ —— `G3-44` 回退计划的事先可查（2026-10-14）**：**缺口**：消息级回退能做（`G3-14`），但用户**只能按下去才知道**能不能回 —— 越界 / 落在回合中间 / 影子快照不可用**全是抛错**；上游把「能不能回、走哪条路」做成**闭集**先给调用方看，本仓没有这一面。**落法**：`session/revert.ts` 加两个**只读**函数（`revertToMessage` 一字未动，共用同一份「边界 + 快照对齐」语义 —— 计划说会怎样，真回退就怎样）：`planRevert()` 与 `planRevertAnchors()`。**两个闭集**：`status = boundary | mid-turn | out-of-range`（边界判定与 `fork` 的门**同源**，不另写一套）；`strategy（文件侧）= restore-to-checkpoint | no-file-change | shadow-unavailable`（与真回退的文件侧分支逐条对应，共用同一条「最早的后继快照」挑选规则）。**与上游对照如实记**：上游的 `covered_by_compact` 在本仓**不可达**（真相 append-only、回退=前缀 fork、压缩只改投影）⇒ 三态里没有它。**消费方**：`daluo session revert <日志> [--to <seq>] --plan`（只读：不造新会话、不动文件；不给 `--to` 就列全部合法锚点）。判据 core 4 + CLI 2（含「查计划前后目录清单逐字相同」这条只读证据）；**变异 2/2 真红**（越界改成抛错 ⇒ 红；影子不可用错报成 restore-to-checkpoint ⇒ 红）。**完成数 174 → 175**、待做 **341**。
- **第 55 批：真实现⑫ —— `G3-45` 会话列表的派生索引（2026-10-14）**：**缺陷**：`daluo ls` 对**每份**会话日志做**全量 fold**（`replayFile`）⇒ 会话一多，「列个目录」的成本与历史总量成正比。**落法**：复用既有派生索引落**第二张表** `session_meta`（同一库、同一套归属检查与 fail-soft 语义 —— C1–C7 的价值就在这里：第二个实例几乎只是填一张表）；**新鲜度键 = `(size, mtimeMs)`**（会话日志 append-only，追加必改这两样；对不上就重新 fold 那一份并写回）；**它不是真相** —— 库坏/缺失/不属于本应用 ⇒ **回落逐份 fold**（今天的行为），且**损坏的会话不进缓存**（否则「坏的说成好的」会被固化）。消费方：`daluo ls` 与 `daluo session tree/children`。判据 4 条（与逐份 fold **逐字一致** / 文件没变**真用缓存**（判据直接改索引里那行的标题，列表必须读到它）/ 文件一变**必重新 fold** / 库损坏 ⇒ 回落）；**变异 2/2 真红**（忽略 (size,mtime) ⇒ 红；永不命中 ⇒ 红）。**如实记两条**：索引只在 `DALUO_SEARCH_INDEX` 打开时存在（关掉即回落）；**Web 侧栏仍走服务端自己的 `sessionSummaries`（另一条实现）——本轮没并**。**完成数 175 → 176**、待做 **340**。
- **第 56 批：真实现⑬ —— `G1-53` 保留窗口的 token 预算（2026-10-14）**：**缺陷**：保留窗口一直是**条数**口径（缺省 40），而 40 条里可能塞着**一条巨大的 tool result**（`read_file` 全文 / build 日志）⇒ **压完仍在阈值之上**：摘要付了钱、历史头被重写（暖前缀炸了）、问题没解决。**落法**：`compactSession` 加 `keepTokens`（`DALUO_SESSION_KEEP_TOKENS` 缺省 **20000**，与本文档那笔「预留 20k」同量级），保留窗口 = **条数上限与预算取小**，结果**写进事件的 `keepMessages`** ⇒ 「压缩后投影」仍是**事件的纯函数**（fold 不重算预算，重放确定性不受估计器变更影响）。**落这一片时抓到一处真形态**：逐条代价**必须含 tool result 正文**（工具结果挂 `toolCalls`、不是独立消息）—— 只量 `messages` 时同一份 fixture 回收 **−37 token**（还变大，被 reclaim 闸正确拒掉），含 tool result 后回收 **9969 token**。三条边界都有判据：至少保留最新一条（除非显式 `keepMessages:0`）、单条自超预算仍保留它、被推出去的内容仍在**摘要**里。消费方：主循环 + **紧急恢复通道**（`overflow`：正是「压完仍撞窗口」现场）。判据 core 4 条（含 E2E 巨 tool result 被推出窗口）；**变异**：见 archives。**完成数 176 → 177**、待做 **339**。
- **第 57 批：真实现⑭ —— `G10-38` settings.json 的机器可读 schema（2026-10-14）**：**缺陷**：用户手写 `settings.json` 写错键名 / 类型时只能等运行期（好的是 fail loud，坏的是**静默忽略**——键名拼错 ⇒ 读取方拿不到值 ⇒ 用缺省，用户以为设上了）。**落法**：注册表 `设置项们`（15 条：键 / 类型 / 说明 / 枚举 / 数值域 / 已被取代）当**单一来源**，`npm run schema:export` 生成 `schema/settings.schema.json`（draft 2020-12）；**`check:config` 新增 P5 `stale-settings-schema`** —— 生成物与仓里那份**逐字节比对**（这份文件唯一的价值就是与运行时同一份真相，允许它漂等于让编辑器按过期契约校验）。**三条设计口径**：`values` 下 `additionalProperties: false`（**抓错别字正是它的机制**）；顶层额外键**仍允许**（读侧原样保留 `extra`，拒了会把「更新版本写的文件」判成非法）；**不引校验库**（零运行时依赖），真正的「这份配置合法吗」由编辑器/CI 用标准校验器按这份 schema 判。判据 core 5 条，其中最有力的一条是**拿归一化函数当尺子**：schema 说 `ui.theme` 只能是 `system|light|dark`，那 `normalizeTheme` 就必须对这三个值原样返回、且域要**穷尽**（少了会把合法配置标成非法）；另 4 条：只认登记键（含错别字反例）/ 数值域与夹取函数一致 / 仓里那份就是生成物（逐字节）/ 顶层放行 + 旧键 `deprecated`。**变异 2/2 真红**。**完成数 177 → 178**、待做 **338**。
- **第 58 批：真实现⑮ —— `G3-41` 标题 kind 语义 + 自动标题（2026-10-14）**：**缺口**：显示名此前只有「用户改名优先，否则首条用户消息派生」，**没有 kind 语义** ⇒ 「自动生成的名字」与「用户亲手起的名字」在日志里**长得一模一样**，任何生成式标题都可能覆盖用户改名（上游 kimi-code 的 `titleKind === \x27custom\x27 | \x27generated\x27` 是**直接返回、永不覆盖**）。**落法**：三态（`custom` = `session/renamed{source:\x27user\x27}`（含旧日志缺省）/ `generated` = `{source:\x27auto\x27}` / `replaceable` = 还没落过标题事件）+ **两处都拦**：写入侧（见 `custom`/`generated` 就返回、**连模型都不调**）与**投影侧**（`fold.ts` 的 `session/renamed` 分支**拒绝 `auto` 覆盖 `user`** ⇒ **重放**旧日志也成立）+ 可选生成器 `maybeAutoTitle`（`DALUO_SESSION_AUTO_TITLE=1`，**缺省关**——多一次 LLM 调用；素材取**原始事件**的首条用户消息 + 助手开头，**不取投影**（压缩会重写它）；产出走 `fallbackSessionTitle` 清洗；**失败只 debug、不上抛、不落事件**）。接线：`daluo run` 收尾 + `daluo chat`（一轮里最多试一次）。判据 core 7 条（含「用户名字 ⇒ 跳过且一次模型都不调」与「投影侧拒绝 auto 覆盖 user」）+ setupSession 开关同源 1 条；**变异 2/2 真红**。**完成数 178 → 179**、待做 **337**。
- **第 59 批：真实现⑯ —— `G3-42` 归档日志的压缩出口（2026-10-14）**：**缺陷**：`daluo session archive` 只改**可见性**（append 一条 `session/archived`），**文件一个字节不动** ⇒ 归档 ≠ 省盘，而归档正是给「旧会话不再动」用的。**落法**（照 dsh 的「编码与格式正交」）：`session/compress.ts` 用 **Node 内置 zstd**（`node:zlib`，零依赖；运行时没有就 fail-soft 不压缩、**不偷偷换编码**），后缀 `.jsonl.zstd`，**读侧按后缀解码**。**边界挡在门外**：① 只压**已归档**的日志（未归档 ⇒ 拒并指路 `archive`）；② **压缩件不可 append**（`openForAppend` 直接抛 + 指路 `decompress`）——压缩与「可 append / 可 grep」的冲突不折中。**四条判据逐条落**：保身份（mtime + **权限位**）/ 替换前 `(size,mtime,mode)` **CAS** / **解码校验通过才删原件**（内存里一次 + **落盘那份**再一次）/ 残留 tmp 交给 `daluo gc` 的 `atomic-temp` 档。**枚举侧单一来源**：新 `是会话日志名()`（认两种后缀）替掉全仓 **8 处** `endsWith(\x27.jsonl\x27)` —— 否则压缩过的会话会从列表里消失，那是**静默丢历史**；`daluo gc` 的引用扫描也要解压（否则被压缩日志提到的溢出件会被误判成孤儿）。判据 core 7 + CLI 1；**变异 3/3 真红**（去掉权限位 / 关掉 CAS / 关掉解码校验）。**完成数 179 → 180**、待做 **336**。
- **第 60 批：真实现⑰ —— `G8-33` 工具批边界落日志（2026-10-14）**：**缺陷**：本仓的并行工具执行是「**执行并行 + append 串行**」——而这恰好带来一个**事后无法回答**的问题：`mapWithConcurrency` 的**分组只活在内存里**、`tool/result` 是执行完串行 append 的 ⇒ 「**哪些调用是一起跑的**」谁也答不上来。**落法**：一批跑完 append **一条** `tool/batch`（`{ toolCallIds, startedAt, ok, failed }`，`ignorable: true`）—— 低基数、能力无关、**不进投影**（fold no-op）；与各 `tool/result` 的 `ts` 一起看，就能分辨**真并发**与**排着跑**。**进度回调有意不入日志**（高频直播类，上游同款分档）。**消费方**：`daluo log` 逐条列；Web 流渲染器**显式申明不画**（逐批一条会把对话挤满 —— 覆盖门逼着表态，这正是它该干的）。**顺带修一处我自己的记账缺陷**：这条新条目原先占了 `G8-30`，而 `G8-30` 早在成本那半边用过（`spec/pricing.md` / `session-model.md` / `budget.md` 都按它引）⇒ 重编号为 `G8-33`，并复核全仓**条目 id 无重复**。判据 core +1；**变异 1/1 真红**。**完成数 180 → 181**、待做 **335**。
- **第 32 批：上游复盘（2026-10-14）**：用户要求「重新对照 `myproject/` 下的项目，他们有大量更新」。先量一遍：**dsh 2572 提交**（自 2026-09-20）、**pi 469**、**wave-agent 116**、**kimi-code 61**、ZCode 4；Tianshu/codex/opencode/sirius/vega **零**（本仓审计篇 A–J 仍是它们的当前事实）。按 conventional-commit 的类型/scope 直方图找**新增能力**面，再逐条对本仓实测（**不猜**）。落三件事：① **新增 `G10-38`** —— 配置的**机器可读 schema**：本仓 `rg "jsonSchema|JSON Schema"` **零命中**，配置契约只有 `config-registry.ts`（TS 登记表，只服务闸）⇒ 用户写错键名/类型只能等运行期 fail loud（上游证据：dsh `feat(cli): export JSON Schema for Cordis configuration (#4705)`、`feat(config): add volatile schemas and watcher-driven updates (#4579)`）。② **三条补证注记**：`G4-33`（dsh `agent-instructions: load the shared agents-root AGENTS.md` ⇒ 验收面从「回退文件名」扩到**来源清单**：本仓有用户级 `~/.claude/CLAUDE.md`→项目 `AGENTS.md`→项目 `CLAUDE.md`，**缺共享 agents 根**）、`G4-46`（dsh `plugin-manager` 三件：挑第一个可用的公共注册表 / GitHub 安装失败的镜像恢复 / **装到旧版本时点名说清**）、`G7-18`（pi `per-thinking-level sampling parameters` ⇒ 档位→采样的映射；本仓 `G7-03` 能显式设 `temperature` 但**没有**按档自动取）。③ **有意分叉如实记**：dsh `emit dynamic tool updates and project them per route`（工具面中途可变）与本仓「工具定义**会话初冻结**」（`G1-01` 缓存四约束）方向相反 ⇒ 本仓选**缓存稳定**，**不改**。**另记两条「查了但不是缺口」**（防下次重复劳动）：pi 的「record response / tool execution / durable task times」——本仓的耗时**已可从事件 `ts` 派生**（`task/completed.metrics.durationMs` 也在；UI 的 `durationMs` 明写「逐字来自投影」）⇒ 不新增；pi 的 `unify package artifact validation`（publint 那类）⇒ 已由 `G10-09` 的**触发条件**（首次发布前）覆盖。**总条目 481 → 482**、**① 94 → 95**。**① 仍无待拍板项**。
- **第 7 批：开工 `G3-20`（跨 worktree 会话寻址）已落（2026-10-13，`spec/workspace-worktree.md` 演进节）**：`cli/src/resume.ts` 接在 `run`/`chat`/`tui` 的 `--resume` —— **本地优先** → 同仓其它检出（`git worktree list`，主检出也在里面）**直接续**并点名 → 注册过的别的项目给 `cd` 指路 → 谁都没有则返回原候选（fail loud 不变）。判据 5 条、**真 git 两检出夹具**。顺带**自我纠正**：上一批把「`renderSession` 零生产调用点」报成缺口是**错的** —— `spec/session-replay.md` 明写它是**验证面**（确定性证据 + 「重放 ≡ 磁盘」对账），消费方就是验收套件；`G10-16` 也已裁定「当前无发布需求」（`spec/tech-stack.md:125/147`）。
- **第 6 批（8 条未定论收口，2026-10-13，`TODO-archive/2026-10.md` 的 I）**：**移出 1**（`G8-05` CVM 指标与「信息素样本」—— 那是**上游特有术语**（天枢认知虚拟机 72 hook / 5 阶段 + observability-harness 的信息素记忆），本仓对应能力是**决策点 + 守卫 + 事件留痕**，不另造名词）；**收窄 6**（`G3-17` 未跟踪文件**实测已捕获**（`ls-files -o -m --exclude-standard`）、跨进程持久已落，缺「主动提示代价」；`G8-10` 自省面是 web UI + `/page` + 轨迹视图，非上游独立 inspector；`G8-11` 答法是**按关注点的注册表 + 闸的扫描面下限**，非按包；`G8-19` 脱敏能力在（`env-scrub`），「7 文件失败样本」非本仓形态；`G8-29` 思维链**已落日志** + trajectory spec，缺独立 rollout-trace 包；`G8-23` 前端**没有**第二份 fold，但**新发现**：规范渲染 `renderSession` **零生产调用点**）；**仍不判 1**（`G8-28` 加载时序要细读或真跑）。
- **第 5 批（`G10` 剩余，2026-10-13，`TODO-archive/2026-10.md` 的 H）**：**勾 3**（`G10-12` 2/3 落 + 第三件已裁定不做 ⇒ 无剩余可做；`G10-23` 元教训 = `G5-48` 假绿检测 + `G10-13`，同一课已两度落地；`G10-28` = `G8-21` 同一件事）；**移出 7**（`G10-15` 跨仓耦合、`G10-21` pre-commit 补偿、`G10-33` 文档体量/多语 README、`G10-34/35/36/38` —— 全是**对上游的观察**或**本仓不存在的形态**，不是本仓行动项）；**注记 3**（`G10-11` 合集两半不同命；`G10-32` 上游 75-hook 形态在本仓不成立；`G8-27` 同族三条别再各写一遍）。
- **第 4 批（`G8` 自称「无」那批，2026-10-13，`TODO-archive/2026-10.md` 的 G）**：**勾 1**（`G8-21` 决策记录 + 归档冻结 —— 决策落 `spec/`，归档有明文纪律「本文件仍逐字保留那一节原文（归档不做改写）」）；**口径改写 10**（Telemetry/Eval 一族 `G8-01/02/03/06/12/13/14/15/16/18` **早就登记在 `spec/compat-sirius.md` 的三态表里**：**② 优先级排低（不是不做）**，且有明文「不得把 ② 记成 ③」——原记的「无」既没识别也没说清档位）；**重复记录 1**（`G8-20` postmortem 体例 = `P2-3`，同一份实现，保持未勾）。
- **第 3 批（`G3` 自称「无」那批，2026-10-13，`TODO-archive/2026-10.md` 的 F）**：**勾 2**（`G3-05` durable inbox —— 入队**就是事件**（`inbox/queued` 等四种），可重放；`G3-18` 压缩后回滚 —— compaction 只 append，被遮蔽的旧行仍在日志里，`session fork --at <摘要前>` 即回到摘要之前）；**移出 1**（`G3-01` 迁移链 —— `spec/session-event.md` 有裁定「上线前不适用」，且破坏性变更唯一通道 = compaction + 版本头 bump 已定）；**收窄 3**（`G3-03` 增量 fold 已落、缺 watermark/通知；`G3-15` rewind `--path` + `fork --at` 已有两格；`G3-33` `@daluo/protocol` 契约面已落且受架构闸 P3 校验）。
- **第 2 批收口（2026-10-13，`TODO-archive/2026-10.md` 的 D-8）**：又证伪 8 条 —— **勾选 6**（`G10-02` 严格类型三条全开；`G3-24` 归档/删除分离两半都在；`G3-25` 会话绑 cwd + worktree 隔离；`G10-24` = `G10-13` 的重复记录；`G10-26` 由架构闸 P1「层序越界」机械达成；`G8-17` 不变量跑成测试已是既有形态）；**移出 1**（`G3-11` 双轨存储**已有裁定不做**：`spec/rdbms-boundary.md` 只准 SQLite 用于可丢弃的派生索引）；**表述失真 2**（`G10-22` 点名的 7 个域各有测试、council/plan 有真 E2E；`G10-30` 的三处锁各司其职）。
- **`G8-09` 已落（2026-10-13，`spec/b1-cli.md` 演进节）**：三个 debug 入口齐 —— `daluo run --debug` / `daluo chat --debug`（都复用既有事件流、只出模型与计数与缓存指纹、**不出正文**、走 stderr）+ `/debug-config`（摊开本会话生效配置；宿主注入渲染器，不进 core 内置集）。**如实记**：`tui` 没有 `--debug`（它有自己的渲染器，且不是上游点名的 debug 入口）。原定论摘要 = 真缺口（小，已精确化现状）：无统一 debug 开关，但已有 `daluo log` / `doctor` / `DALUO_INVARIANTS` / `--output-format stream-json` / `prompt/cache-break`；缺的是一个统一的 `--debug` 面（级别/脱敏/去处需设计取舍，不照抄上游形状）**半落（2026-10-13，`spec/b1-cli.md` 演进节）**：`daluo run --debug` 已落（复用 `RunInput.onEvent`；只出模型/计数/缓存断裂指纹，**不出正文**、走 stderr、缺省关），**chat/tui 与 /debug-config 未接** ⇒ 条目保持未勾。
- **本次未定论（需单独勘察）**：`G8-23` 前端是否重复实现 fold（`page.js` 7350 行里**没有** `foldEvent`/`foldSession`，但页面确实持有事件、自行派生视图——要与 `spec/session-replay.md` 的「规范渲染唯一处」对齐口径才判得了）；
  `G10-19`/`G10-20`/`G10-21` 测试盲区与冒烟 key-gated（**premise 已核实为真**：21 处 `skipIf(!hasKey)`）——它们不是假待做，是真已知限制，**要不要补是取舍**，不该混进「假待做」里。
- **收口（已做，同日）**：上面 9 条「假待做」逐条补了「由谁覆盖」的验收映射并勾选；2 条「有意不做」移出 `TODO.md`（原文逐字保留在 `TODO-archive/2026-10.md`）——总条目 **495 → 493**，① 的条目数 **108 → 106**（G10 38 → 36），完成数 **24 → 33 / 106**。

因此当前结论：七条工作流中，①仍是唯一尚未达到可结/实质收口状态的主工作流（**33 / 106**）——但**余下 67 条本轮没有逐条勘察**（只覆盖了上面这批高嫌疑项），下一片继续从①取时，仍应**先勘察再动手**（`G3-40` 是已确认的小真缺口；`G8-23` 与 `G10-19/20/21` 待定论）。

**新增并已落（2026-10-13）**：`G7-31` = `G8-30`（成本**观测**）的执行半边 —— **成本预算 `maxCost`（花超就停）**（`c07d67e`，`spec/budget.md` 演进节）：接进既有机制（第四个维度，turns→tokens→**cost**→time），定价表复用 `spec/pricing.md` 的 `pricingFromSettings`；⚠️ 勘察标出的那个静默失效陷阱**已按设计落成 fail loud** —— **设了 `maxCost` 却没有当前模型的定价 ⇒ 装配期抛**（否则成本恒 0、拦截永不触发）。⑥ 的条目数 30 → **31**。

**新增一条（2026-10-13）**：`G8-30` = `G8-26` 拆出的**成本半边**。勘察发现**前置缺口** —— 日志不记「缺省模型」（`session/model-changed` 只在显式切换时写，`server.ts:1868` 是唯一写入点）⇒ 成本**算不出**，硬算会把费用记到错模型上。依赖顺序 = ① 模型身份进日志 → ② 定价表配置（来源**已定：用户配置**，依据 `spec/budget.md:151`）→ ③ 成本聚合；① 的条目数由 107 → **108**。**三段已齐 ⇒ 已勾选（基线 111 / 372）**：段 1 `message/assistant.model`（`c42e8cd`，`spec/session-model.md` 演进节 —— 落法与原计划不同：原拟「会话开始写 `session/model-changed`」，勘察后否决，那会把会话模型**钉死** = 行为变更，改用事件字段）；段 2+3 定价表用户配置 + `daluo usage` 成本列与跨会话费用合计（`e9919b6`，新 `spec/pricing.md`：**没配 ⇒ 整块不出现**、**无定价如实单列不进合计**、缓存命中是 prompt 子集、`reasoningTokens` 不重复计价）。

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
>
> **① 现状（2026-10-14 第 31 批后 —— 本节必须保持最新）**：① 的三条完成判据**全满足** ⇒ **① 实质收口**。余下 13 条**不是缺口**：11 条是 Telemetry/Eval 一族，已登记「**② 优先排低（不是不做）**」（`spec/compat-sirius.md:9/79`）；`G10-16` 按裁定延迟到首次发布；`G10-09`（覆盖率/重复度/hygiene 门）**已按用户拍板收窄收口**（不引 devDeps，落自写半边 `spec/module-hygiene.md`；见第 31 批）⇒ **① 已无待拍板项**。⇒ **下一片转工作流② 上下文与工具经济（112 条）**，并按 ① 的经验**先做一轮「假待做」审计**（① 那批的教训：大量「现状：无」其实是假待办）。
>
> **② 现状（2026-10-13 第 31 批后 —— 本节必须保持最新）**：② = G1 50 + G2 62 = **112** 条；已勾 **34**（首批 5 + 两条自审后续 + 第 26/27/28 批各 6 + 第 29 批 4 + **第 30 批 1（真实现）** + 注记不勾 3）。② 的首批与两条自审后续早已全落，**第 26 批起是逐条清账**：第一批 6 条**全是假待做**（压缩/缓存那一簇）⇒ 后续批次继续按「**自称『无』优先**」扫，**别照名目重造**。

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
5. **工作流⑦ 产品壳与集成 —— 首批 5/5 全落**（`1211397` 2026-09-29；`676238d` + `9173287` + `3b47caf` + `7c399f1` 2026-10-08）：`G9-03` ✅ **退出码规范化**（码表收成单一来源 `EXIT`；输入错误 **`2` → `42`**、轮数超限 **`1` → `53`** 单列）—— 直接满足 ⑦ 完成判据第三条「集成面有明确契约和错误语义」；`G9-02` ✅ **结构化输出**（`--output-format text|json|stream-json`；`stream-json` 的事件行与日志**逐字相同**，结构化两档 stdout 不再混 UI 噪声）—— 满足第二条；`G9-06` ✅ **NDJSON stdout 卫生守卫**（`spec/cli-stdout-guard.md`，`9173287`：包 `process.stdout.write`，**JSON 对象**逐字透传、非 JSON 行改道 stderr 并打 `[stdout-guard]`；`text` 档不装 ⇒ 人读输出逐字不变）—— 更严地满足第二条「非交互路径不再把 UI 噪声混进 stdout」（自家 `core`/`server` 已无 `console.log`，守卫兜的是**外部依赖库**）。`G9-10` ✅ **HTTP API 主集成面**（`spec/b3-server.md` §演进，`3b47caf`：**收口片** —— serve / 认证 / SSE / 错误语义**都已落地且有判据**，本轮只补一条此前无判据的性质（**Bearer 走通真业务端点拿真数据** —— 此前只有 miss 分支 404 与声明式假路由覆盖）+ 校正四处陈旧记账（`b3-server.md:44/48` 与 `web-transport.md:377` 的「SSE 仍 Out of Scope」已过期；三处「58 条端点」→ **65**；`D§18.1`「表尾 if 链」已归零），端点档位 **65 `any` + 2 `public`**、两通道同口径、401 自带 Bearer 指路；判据 18 条、变异 8 条真红、**无先红**）—— 满足第一条「能被脚本 / CI / IDE / SDK 稳定消费」；`G9-14` ✅ **可嵌入的最小面**（`spec/embedding-sdk.md`，`7c399f1`：新 `session/log-ref.ts`（日志引用唯一处）+ `EventLog` 认内存标签（`restore` 分派 / `createInMemory` / `adoptInMemoryLog` / `append` 跳落盘）+ `writer-lock` no-op + 新 `session/agent-session.ts`（`createAgentSession` 同步工厂 + 会话级 `subscribe`，订一次跨多次 run，订阅者抛错不影响 run）；**不复制装配**（`llm` / `decision` / `tools` 由调用方给）；**零位移** `runner.ts`；策展面 +7 符号、快照 **355 → 362**；判据 20 条（先红 **8/8**）、变异 11/11 真红）—— 把「**进程内**嵌入」补齐（前三片管的是**进程外**消费：非交互 / 结构化输出 / HTTP API）⇒ **⑦ 首批 5/5 全落**；余下 `G9-15`（分层包 + 传输抽象）/ `G9-16`（扩展面二分）不属首批。**非首批已落 `G9-17`**（`spec/session-tree.md`，`b54fdc7` 2026-10-08：会话树 + 分支摘要 —— `forkedFrom` 读成**跨会话血缘树** + `fork` 带**被放弃路径** + CLI `children`/`tree`/`fork --summarize`；公开面 **362 → 366**；先红 20/36、变异 17/17 真红）。**`G9-16` 扩展面显式二分已落**（`spec/extension-surface.md`，`40e24bf`：`append` 进日志即**深冻结** + `restore` 同走 + `snapshot()` 交出冻结拷贝 ⇒ 「只读观察」在**运行时**成立，而决策点仍是唯一可变缝；判据 10 条（**先红 6**）、变异 **8/8 真红**）。**当前基线 62 / 431**（G 族 **41 → 44**）。**`G9-15` 分层包 + 传输抽象已落**（`spec/framed-transport.md`，`11d839b` 2026-10-08：新包 `@daluo/protocol`（分帧 / 传输 seam / 消息 / 客户端 / 载体适配器）—— 「node:http 只是其中一个适配器」从说法变成**第二种载体 + 一个真客户端**；**不改 `@daluo/server` 一行源码**；载荷用 JSON、不自造 CBOR（与上游有意不同：编码与分帧正交，无消费方不铺空壳）；判据 29 条（先红 **27**）、变异 **13/13 全真红**）⇒ **⑦ 全部落完（首批 5/5 + 非首批 3/3），可结**。**开工前一律先勘察**（`G9-03` 实测原状是「有（浅）」、`G9-02` 实测是「无」、`G9-14` 实测「契约深 / 运行时可嵌入面为零」等，**历次都与 `TODO.md` 记的「不确定 / 有（浅）」不符**）。 ⇒ **下一片重排回 ①（第一层地基）**：**`G3-10` 反向 JSONL 扫描器 + `daluo log` 尾部检视** 已落（`spec/session-log-inspect.md`，`7537e34` 2026-10-09；同源 `P0-28` **合并收口**；`readTailEvents` 反向块读 ⇒ 开销与 n 成正比、与文件大小无关；判据 23 条、变异 20/20 真红）。**`G10-05` 源码预算棘轮** 已落（`spec/source-budget.md`，`b222fe2` 2026-10-09：单文件体积**第一次有机械闸** —— 红线 800 + 本仓实测 6 个点名巨石 ceiling 只降不升（**对照 `HEAD` 那一版账本** = 棘轮语义）+ note 流水；接入 `npm run check` 的 `check:budget`；**零位移**；判据 11 条、变异 15/15 真红）。**`G3-34` 单事件体积上限** 已落（`spec/event-size-limit.md`，`5f47922` 2026-10-09：默认 64 KiB（控制型）+ 覆盖表 12 个载荷型 2 MiB；同源 `P0-29` 合并收口；判据 13 条、变异 17/17 真红）。**`G8-25` 崩溃修复的可观测性** 已落（`spec/repair-observability.md`，`aabd254` 2026-10-09：修复动作**第一次留下可查的账** —— 旁路账本 `<sessionFile>.repairs` + `daluo log --repairs` + server 列表 `repaired: true`；**部分同源 `G3-30`**；判据 13 条、变异 20/20 真红）。**`G3-39` 会话真相 = 事件日志的端到端验收** 已落（`spec/session-replay.md`，`3682d6d` 2026-10-10：只读 `replayFile`（`loadEventsDetailed` + `foldSession` 唯一组合点，不修文件 / 不建身份 / 不落盘）+ 规范转写 `renderSession`；**只读命令第一次真的不改文件** —— `daluo ls`（`ls.ts:69`）/ `daluo usage`（`usage.ts:39`）由 `EventLog.restore` 改走 `replayFile`（此前列个目录就把每个崩溃过的会话截断 + 写修复账）；判据 14 条、变异 6/6 真红）。**`G3-36` 进程内状态逐条声明豁免** 已落（`spec/in-process-state.md`，`90b0622` 2026-10-10：`CLAUDE.md:34` 的「进程内运行态必须声明」从**散文自觉**变成「**可枚举的注册表 + 每次 `npm test` 都跑的守卫**」—— 模块级可变绑定 **19 条 / 9 文件**逐条登记 + **双向穷尽**（检测器实测 ⇄ 注册表）+ 三条防塌陷自证 + 检测器自证；检测器只认**可变**、不可变常量查表不报；类 / 实例字段不在射程；判据 8 条、变异 7/7 真红）。**`G3-38` 损坏行 fail loud** 已落（`spec/corruption-policy.md`，`712e10c` 2026-10-10：「一条损坏的真相必须让使用者知道」从**逐点自觉**变成「**可枚举的注册表 + 每次 `npm test` 都跑的守卫**」—— **17 条 / 17 文件**读真相路径逐条声明 `policy`（遇到损坏怎么办）× `notice`（使用者怎么知道）+ **双向穷尽** + 条目保真 + 三条防塌陷自证 + 检测器自证；**修掉一处真静默洞**：`replayFile.truncated` 在 `daluo ls` / `daluo usage` 被丢弃 ⇒ 现在印 `[torn-tail]`；`server.ts` 17 处 `onTruncated: () => undefined` 有意不改、只如实登记；判据 16 条、变异 17/17 真红）。**`G3-32`+`G8-24` 记录器绝不抛** 已落（`spec/side-channel-fail-safe.md`，`eb445d3` 2026-10-10：「旁路写失败该怎样」从**三种写法并存（且两种是错的）**变成「**一条 seam（`safeSideChannel`）+ 一张写盘调用点分类表（`WRITE_SITES`，9 文件 / 11 调用点，四档 role）+ 每次 `npm test` 都跑的双向穷尽守卫**」—— **修掉两处真问题**：① `recordRepair` 的 `throw` 会打崩 `EventLog.restore`（旁路害主流程）；② `tool-result-budget` 的两处落盘 + 一处 `mkdir` 降级**静默**（兜底对了、但使用者不知道）。判据 17 条、变异 10/10 真红）。**`G3-30`+`G3-09` JSONL 落盘纪律** 已落（`spec/jsonl-io-discipline.md`，`7236b42` 2026-10-12：三种真相日志的落盘/读取纪律从**两处漂移实现**收成「**一次 write + 一次 sync**」（版本头与 torn-tail 分隔换行并入同一 payload）+ 版本头生成**单一来源**（`jsonl.ts` 导出 `versionHeaderLine()`）+ 失败必 `close`（`stat()` 挪进 `try`）+ `JSONL_LOGS` 注册表（三种真相日志 × 七个纪律点）与**双向穷尽守卫**；`G3-09` 的回滚/容忍边界由新增判据钉住（**无先红、红由变异证**）；**同源 `P0-27` 四细节全收口 ⇒ 一并勾选**；判据 24 条、变异 10/10 真红）。**`G8-07`+`G8-08` `daluo doctor`** 已落（`spec/doctor.md`，`f2e76c1` 2026-10-12：与 `G8-08` 合成一片 —— **环境健康检查 + 日志落点**收成**一条只读命令**；**环境健康**六项（node / 配置根 / 会话目录 / 设置 / 凭证 / 沙箱）三态 `ok|warn|fail`、**只有 `fail` 影响退出码**（`EXIT.error`=1、**不新增码位**；未配凭证 / 无沙箱是 `warn`），**放凭证引导之前**；**日志落点**逐行给五种真相 / 状态文件的路径与存在性并**机械覆盖 `JSONL_LOGS` 每种 kind**（双向穷尽）；**零副作用** —— 路径 getter 加只读档 `{ create: false }`（缺省 `true` = 现状逐字不变）⇒ 检查命令绝不建目录、存在性判定不自我实现；`G8-08` 的「检视」半早由 `G3-10` 落地（`daluo log`），本片补「落点」半；**零位移** `run.ts`（doctor 并进 `log` 的 `if` ⇒ 仍 369 行、既有 7 处行号引用一字未动）+ `project-paths.ts` 行内等量替换；判据 14 条（先红 **12/14**）、变异 **12/12 真红**）。**`G10-04` 架构边界闸已落**（`spec/architecture-guard.md`，`ad44ad9` 2026-10-12：**跨包依赖方向**第一次有机械守卫 —— `scripts/check-architecture.ts` + 策略 `scripts/architecture-policy.json`；五条判定 P0 未声明层 / P1 层序越界（只能严格下行）/ P2 成环 / P3 未公开的深导入 / P4 禁用依赖 + 棘轮 P5 策略被无声松动（**对照 `HEAD` 那一版**）；说明符抽取**复用** `code-graph.ts:91` 的编译器级 `extractFile`（注释是 trivia ⇒ 「剥注释」由结构保证，实测 `packages/core/src/index.ts:2` 注释里就写着 `@daluo/core`）；退出码 0/1/2 + 内建自检 + 扫描面下限；**零源码位移**；`G10-12` **2/3 落**（第三件「锁定唯一构造点」如实不做）；判据 14 条、变异 12/12 真红）。**`G10-13` 「规则必红过」机械化已落**（`spec/gate-red-proof.md`，`2503d35` 2026-10-12：把工作流①的**第三条完成判据**（「新增门禁都能用『违规样本 → 变红』证明自己有效」）从**承诺**变成**每次 `npm run check` 都跑的可复核事实** —— 注册表 `scripts/gate-registry.ts`（6 条 = 6 个闸，每条带「脚本 / npm 脚本 / 违规退出码 / 失效退出码 / 夹具构造器」）+ 闸的闸 `scripts/check-gates.ts`（四条判定：G1 三向穷尽 ⇄ **G2 ★ 逐闸真跑红**（真子进程断言真实退出码 + 同形合法夹具必 0 的正控）⇄ G3 退出码分档 ⇄ G4 注册表下限 6；退出码 0/1/2 + 内建自检；接进 `npm run check` 的 `check:gates`）；**6 个既有闸一字未动**（它们被三个 spec **按行号**引用 ⇒ 零位移，只新增 4 文件 + `package.json` 两处）；判据 18 条、变异 15/15 真红）。**`G8-26` 会话日志导出的 CLI 薄壳已落**（`spec/session-export.md` 演进，`e2f7877` 2026-10-13：`daluo log [<会话文件>] --export` —— **字节原样回吐**（`readFile` → 独立字节口 `io.outBytes`；`Buffer.equals` 判据，丢首行格式头当场红）+ 导出档 stdout **只许有字节**（表头/渲染/提示不混入；无会话走 stderr + 退出码 42）+ `--repairs`/`--export`/`--lines` 三者互斥 + 复用会话名解析门与「缺省取最近会话」；**零位移** `run.ts`（仍 369 行、7 处引用未动），`log.ts` 位移的那条引用已同步更正；判据 5 条。**聚合半边经复核早已落地**（`daluo usage` 无参即列全会话并打 `合计：…` 行）；上游的成本/定价聚合按既有裁定不做）。**`G8-30` 三段齐已落**（2026-10-13，`c42e8cd`+`e9919b6`）：①`message/assistant.model` 记**当轮实际用的模型**（`spec/session-model.md` 演进；可选字段 ⇒ 旧日志零迁移；纯描述，不进 fold/回传；落法**改判**——原拟会话开始写 `session/model-changed`，那会把会话模型钉死 = 行为变更，勘察后否决）→ ②`pricing.models`/`pricing.currency` **用户配置**定价表（`spec/budget.md:151` 的既有前提）→ ③`daluo usage` **成本列 + 跨会话费用合计**（新 `spec/pricing.md`：没配整块不出现、无定价如实单列不进合计、缓存命中是 prompt 子集、`reasoningTokens` 不重复计价；坏配置出声降级）。判据 core 8 + CLI 4，真跑核对 `费用 1.64 USD`。**`G7-31` 成本预算（`maxCost` 花超就停）已落**（2026-10-13，`c07d67e`）：既有预算机制加**第四维**（turns → tokens → **cost** → time），`request-step` 在既有 usage 累计点旁按 `usageCost(price, request.model)` 记账；ENV `DALUO_SESSION_MAX_COST`；**设了 maxCost 却没有当前模型定价 ⇒ 装配期 fail loud**（否则成本恒 0、上限永不触发 = 本仓最忌讳的静默失效）；接线 CLI run/chat/tui + mcp；判据 5+1 条（含「超限后不再发下一轮」）。`spec/budget.md` 演进节。**当前基线 111 / 372**（G 族 **63 → 64**）。

**本节自己也是会过期的**：`G5-12`/`G5-15` 落地后，本节曾长期停在「余下三条按判据强度排序：…」——
照它挑活会挑到已完成的条目。**落地时除了勾 `TODO.md`，必须回头改本节**（2026-09-23 才发现）。
这也是 §4 逐条状态行要带 hash 的原因：hash 在，就能当场判出本节是否过期。

### 主题分布

> **口径**：下表「条目数」= `TODO.md` 该族（G1–G10）的**条目行数现值**（可照此重算），与「七条工作流」的归属表**同口径**。合计 **509**（+ S 批 7 = 516）。

| 主题 | 源组 | 条目数 |
|---|---:|---:|
| 上下文与提示词工程 | G1 | 57 |
| 工具面 | G2 | 69 |
| 会话与持久化 | G3 | 41 |
| 记忆与检索 | G4 | 51 |
| 编排与多代理 | G5 | 60 |
| 权限 / 沙箱 / 安全 / 审批 | G6 | 75 |
| 模型与 provider 工程化 | G7 | 34 |
| 可观测性与调试 | G8 | 32 |
| 产品壳与集成 | G9 | 57 |
| 工程基建 | G10 | 33 |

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
