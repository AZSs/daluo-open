# 大罗 TODO

> 规则（CLAUDE.md）：每完成一项立即勾选 + 对应 commit hash；test 全绿 + `tsc --noEmit` 0 错才允许勾选。

## 里程碑

- [x] **工程基座（skeleton）** — wayfinder 地图 `.scratch/daluo-skeleton/` 01-05 产出；决策 spec `spec/engineering-skeleton.md`
  - [x] sirius / sirius-base 前代工程骨架对照研究（research/01）
  - [x] npm workspaces monorepo：cordis/cosmokit fork 移入 `packages/`，改名 `@daluo/cordis` / `@daluo/cosmokit`，根 = 协调壳
  - [x] vendor 严格度：15 fork 文件 `@ts-nocheck`；单一 `tsconfig.base.json`；源码直跑（exports → `./src/index.ts`）
  - [x] husky pre-commit = `npm run check`（tsc + vitest 全绿）；`.gitignore`；`spec/engineering-skeleton.md`
  - [x] core 包建包 + smoke 测试（Context/Service/plugin/emit/dispose + augmentation）typecheck 0 错、vitest 2 用例全绿
  - [ ] ~~completeness 子串扫描~~（已决策不做：防误报→绕过）

- [x] **事件契约 SessionEvent**（基座第一块石头）
  - [x] `spec/session-event.md`：事件契约 zod schema + 语义 + 测试决定
  - [x] core 内实现 + tdd 红绿（schema.ts，18 用例全绿、typecheck 0 错）
  - [x] spec 与实现同 commit 同步

- [x] **fold / 会话真相**：append-only JSONL 事件日志 → fold 重放派生会话态
  - [x] `spec/fold.md`：确定性纯函数投影 + 决策（纯函数 / messages+toolCalls / fail loud / foldSession 单入口）
  - [x] core 内实现 + tdd 红绿（fold.ts，8 用例全绿、typecheck 0 错）
  - [x] spec 与实现同 commit 同步

- [x] **JSONL 事件日志存储层**：append-only 落盘（纯文件读写）
  - [x] `spec/jsonl-store.md`：版本头 + 事件本体行 + fail loud + torn tail + 纯文件层决策
  - [x] core 内实现 + 测试（jsonl.ts，9 用例全绿、typecheck 0 错）
  - [x] spec 与实现同 commit 同步
- [x] **AgentRunner 真实会话**：串起契约/fold/存储/EventLog/scheduler/transport/决策点
  - [x] `spec/agent-runner.md`：StepContext 演进(llm/decision) + request step + 单轮编排 + mock LLM 测试
  - [x] core 内实现（agent/runner.ts + agent/request-step.ts），5 用例全绿、typecheck 0 错
  - [x] **真实整链冒烟**：daluo CLI 真 key 打 hub → LLM 回复 → JSONL 落盘 → restore 回同态（三判据达成）
  - [ ] 多轮续跑 / tool 执行循环（transport 支持 function calling 后）
- [ ] **真实工具集 bash/read/write**（core 内 agent/tools/，不独立发版——发版考量见 spec/tools.md）
  - [x] `spec/tools.md`：Tool 接口 + 三工具（read/write/bash）+ error-result 语义 + core 内目录
  - [x] core 内实现（agent/tool.ts + agent/tools/*.ts），8 用例全绿、typecheck 0 错
  - [x] **tool 循环**（tool-loop：transport tool_calls 解析 → tool-dispatch 执行 → result 回 LLM 继续）
    - [x] `spec/tool-loop.md`：ChatMessage tool role + LlmToolCall(Wire) + to-llm 映射 + tool-dispatch step + 游标回归
    - [x] transport 解析 tool_calls（HTTP 400 教训：请求 function 嵌套 / 响应扁平，已记 spec）
    - [x] agent/to-llm.ts 纯函数映射 + agent/tool-dispatch.ts step；runner 装配 tools
    - [x] 22 用例全绿、typecheck 0 错；**真实 tool 冒烟**：LLM 真调 read_file 读到内容并回答
    - [x] **权限策略 plugin**（spec/policy.md：cwd 白名单 + bash 禁命令，经 before/tool）
      - [x] policy.ts：createPolicy 纯函数 + __policyDenied 标记；tool-dispatch 识别转 error result 回 LLM
      - [x] 7 单测 + 1 集成用例全绿；真实 tool 循环拦截逃逸路径（读 cwd 外被拒，LLM 看错回应）
      - [ ] 完整沙箱（子进程隔离/权限降级）、细粒度 ACL（后续）
    - [ ] 并行工具、流式+tool_calls（后续）
    - [ ] dispatch 层 schema 校验：tools.md 承诺「tool-loop 接入后收敛 run 内 typeof 校验到 dispatch 层」——zod 从 tool.parameters 生成校验器，删工具 run 内校验
    - [ ] isToolCallPart guard 收进 schema.ts 导出复用（fold/to-llm/tool-dispatch 三处判别谓词重复）
- [x] **产品 v1 范围与迭代路线** — `spec/product-v1.md`（用户拍板 2026-09-07）
  - [x] v1 = `@daluo/cli` 跑通真实 agent 会话（CLI + 真实 LLM + bash/read/write 最小集）
  - [x] 迭代机制 = 四个生长点（SessionEvent / ctx 决策点 / Step / core 消费者包）
- [x] **EventLog 拼接层**：append→load→fold 闭环（封口内核三件套）
  - [x] `spec/event-log.md`：create/restore 双入口 + append 校验单调 + 进程内态豁免 + 等价测试
  - [x] core 内实现 + tdd（event-log.ts，10 用例全绿、typecheck 0 错）
  - [x] spec 与实现同 commit 同步
- [ ] **steps 声明式调度器**：主循环 steps[] 步进（overflow/compaction/fork/textLoop 都是 Step 不是 if）
  - [x] `spec/scheduler.md`：outcome 驱动游标 + 循环=游标回归 + 分支零硬编码（grep 判据）
  - [x] core 内实现 + tdd（scheduler.ts + steps/{text-loop,detect-text-loop,recover-text-loop,overflow}.ts，19 用例全绿、typecheck 0 错）
  - [x] 验证判据：调度器/主循环 grep 无 overflow/textLoop/compaction/fork 业务关键词
  - [x] Step.run(ctx, log)：ctx 承载决策点拦截面 + v1 overflow 注入信号
  - [x] spec 与实现同 commit 同步
  - [ ] textLoop/overflow 的 recovery 随真实 LLM agent 流验证（transport 接入后）；request/tool-dispatch step 成文件
- [x] **多轮会话续跑 / daluo chat**：同一 JSONL 续跑（restore-or-create），fold 态即记忆
  - [x] `spec/chat-continue.md`：run 自动 restore-or-create、created 仅新会话、user 每轮 append、seq 续
  - [x] AgentRunner.run 改造（EventLog.restore 对不存在文件=空会话）+ 3 用例全绿、typecheck 0 错
  - [x] CLI `daluo chat`（readline 交互 + --resume）；真实冒烟：第一轮记住名字 → chat 续问答出（多轮记忆）
  - [ ] 长会话上下文裁剪/压缩（compaction 后续）
- [ ] **LLM transport**：自研 fetch 非流式 chat.completions（端点已实测 hub/v1）
  - [x] `spec/llm-transport.md`：env 配置（zod）+ LlmClient 纯网络层（fetch 注入）
  - [x] .env（gitignore）+ .env.example；reasoning 不进事件日志（契约不动）
  - [x] env.ts + client.ts，8 用例全绿、typecheck 0 错、**真实冒烟通过**（真实 key 打 hub 解析 content+reasoning）
  - [ ] 流式 SSE（后续增强）
- [x] **决策点可插拔**：工具执行前 / 请求前 / 错误处理拦截口（经 ctx）
  - [x] `spec/decision-points.md`：决策点 = cordis 原生 waterfall 事件 + Events augmentation 类型化
  - [x] core 内实现（hooks/decision-points.ts：before/request + before/tool + on/error 三事件 + dispatch），8 用例全绿、typecheck 0 错
  - [x] 接线：决策点消费（接进真实 request/tool step 时调 dispatch）——随真实 step 落地

## 开发纪律备忘

- pre-commit 已强制：`husky`（.husky/pre-commit → `npm run check`）。
- typecheck 零容忍：`npx tsc --noEmit`；test 全绿：`npm test`（vitest）。
- 改架构先落 spec/，改完**同一次 commit** 更新 spec。
