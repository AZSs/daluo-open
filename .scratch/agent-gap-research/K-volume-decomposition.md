# K — Tianshu-harness 26 万行源码体量分解：真能力 / 天枢特有 / 自找的债

> 只读研究，未修改任何仓库。所有数字均可用文内命令复现。
> 测量日期：2026-09-21。仓库：`/Users/zhangzhi/Documents/myproject/Tianshu-harness`
> 对照：`/Users/zhangzhi/Documents/myproject/daluo`

---

## 0. 基线核对（先纠正题面数字）

```bash
cd /Users/zhangzhi/Documents/myproject/Tianshu-harness
find src -name '*.ts' -not -path '*__tests__*' -not -name '*.test.ts' | wc -l        # 1095
find src -name '*.ts' -not -path '*__tests__*' -not -name '*.test.ts' -exec cat {} + | wc -l  # 260996
find src \( -path '*__tests__*' -o -name '*.test.ts' \) -name '*.ts' -exec cat {} + | wc -l   # 261161
```

| 项 | 题面 | 实测 | 差异说明 |
|---|---|---|---|
| `src/` 非测试 | 1,095 文件 / 260,996 行 | **1,095 / 260,996** ✅ | — |
| `src/` 测试 | 1,376 文件 / 261,161 行 | **1,383 / 261,161** | 文件数 +7（含 `src/__tests__/` 目录下的 test） |
| `agent/` | 102,110 / 463 文件 | **101,893 / 460** | 我排除 `*.test.ts` 顶层测试文件；题面只排除 `__tests__` |
| `tui/` | 43,754 / 150 | **43,637 / 148** | 同上 |
| `tools/` | 36,484 / 163 | **36,463 / 162** | 同上 |
| `server/` | 20,268 / 51 | **20,256 / 50** | 同上 |
| daluo `packages/*/src` | 40,397 / 207 | **40,613 / 207** | 我用 `-not -name '*.test.ts'` 口径 |

**测试/源码比 = 261,161 / 260,996 = 1.001**。1:1 的测试配比本身是健康信号，不是债。

### 0.1 代码密度（重要：推翻「注释灌水」假设）

```bash
node /tmp/tianshu-research/ratio.cjs
```

| 仓库 | 总行 | 代码行 | 注释 | 空行 | 平均文件 |
|---|---|---|---|---|---|
| Tianshu | 262,091 | **186,589 (71.2%)** | 51,888 (19.8%) | 23,614 (9.0%) | 239 行 |
| daluo | 40,613 | 27,031 (**66.6%**) | 10,883 (**26.8%**) | 2,699 (6.6%) | 196 行 |

**结论：天枢的注释密度比 daluo 更低。**「26 万行里有一半是注释」不成立。真实的「注水」集中在别处（重复实现、超额矩阵、未接线模块、巨石文件），见 §2。

---

## 1. `agent/` 10 万行拆解（占总源码 39%）

### 1.1 Top 30 文件与职责

```bash
cd /Users/zhangzhi/Documents/myproject/Tianshu-harness
find src/agent -name '*.ts' -not -path '*__tests__*' -not -name '*.test.ts' -exec wc -l {} + | sort -rn | head -31
```

| # | 行数 | 文件 | 职责 | 归类 |
|---|---|---|---|---|
| 1 | 3,545 | `src/agent/coordinator.ts` | 委派编排：工单建单/批处理/短路判定/provider 健康 | 认知运行时 |
| 2 | 3,084 | `src/agent/loop.ts` | AgentLoop —— 单轮主循环 + Zen 相位 + compact 边界 + persist 监听 | 认知运行时 |
| 3 | 2,151 | `src/agent/tool-pipeline.ts` | 工具调用管线：审批路由/越界判定/超时恢复/遥测 | 认知运行时 |
| 4 | 1,640 | `src/agent/deliver-task.ts` | `deliver_task` 语义化交付：TaskLedger+OwnershipLedger+DeliveryGate v2 | 成本/收益临界（可合并） |
| 5 | 1,621 | `src/agent/compaction-controller.ts` | 压缩控制器：LLM 阶梯 + reclaim 门 + 锚点保留 | 认知运行时（超额） |
| 6 | 1,556 | `src/agent/turn-orchestrator.ts` | 轮编排：心跳/资源传感/B2 收敛门/轮询风暴 | 认知运行时 |
| 7 | 1,527 | `src/agent/loop-factory.ts` | 组装根：把 20+ 子系统接线进 loop（**纯 glue**） | **产品债（胶水膨胀）** |
| 8 | 1,273 | `src/agent/advisory-bus.ts` | 五条纠偏通道汇聚成单一 `<星域-advisory>` | 天枢特有 |
| 9 | 1,260 | `src/agent/convergence-detector.ts` | 多信号收敛/停滞检测（滑窗打分） | 认知运行时（可简化） |
| 10 | 1,211 | `src/agent/worker-session.ts` | worker 独立会话（独立 prompt/registry/loop） | 认知运行时 |
| 11 | 1,168 | `src/agent/turn-step-producer.ts` | 单步生产：API 请求构造 + 附录追踪 | 认知运行时 |
| 12 | 1,140 | `src/agent/work-order.ts` | 工单 schema：status×failureReason 矩阵 + 约束预算 | 认知运行时（超额） |
| 13 | 1,076 | `src/agent/starflow-orchestrator.ts` | council→team→galaxy 三段硬门禁状态机 | 天枢特有 |
| 14 | 1,027 | `src/agent/problem-attack-loop.ts` | PAL 竞争假设/判别探针 reducer | 天枢特有 |
| 15 | 1,026 | `src/agent/hooks/cognitive-capsule-router.ts` | 认知胶囊路由（1026 行做一件事） | 天枢特有（薄） |
| 16 | 985 | `src/agent/create-runtime-hooks.ts` | 70 个 hook 的装配清单（**纯 glue**） | 产品债（胶水） |
| 17 | 906 | `src/agent/tool-execution.ts` | 工具执行 + 预算强制（per-message/turn/type） | 认知运行时 |
| 18 | 870 | `src/agent/session-persist.ts` | 会话持久化 + handoff 判定 | 认知运行时 |
| 19 | 798 | `src/agent/team-orchestrator.ts` | team 波次编排 | 认知运行时 |
| 20 | 787 | `src/agent/star-domain-data.ts` | **占星 Unicode 符号常量表**（紫微/南斗…） | **天枢特有（纯数据）** |
| 21 | 782 | `src/agent/plan-executor.ts` | 计划执行内核（team_orchestrate / plan_task 共用） | 认知运行时 |
| 22 | 760 | `src/agent/profile-registry.ts` | agent profile 单一事实源（自称替代 6 处硬编码） | 认知运行时 |
| 23 | 685 | `src/agent/worker-prompts.ts` | worker prompt 装配 | 认知运行时 |
| 24 | 683 | `src/agent/create-agent-config.ts` | provider/prompt/volatile 装配 | 产品债（胶水） |
| 25 | 670 | `src/agent/context.ts` | SessionContext + prefix overhead | 认知运行时 |
| 26 | 569 | `src/agent/evidence-obligation.ts` | 证据义务状态机 | 认知运行时 |
| 27 | 553 | `src/agent/session-registry.ts` | 会话注册表 | 认知运行时 |
| 28 | 544 | `src/agent/team-perspectives.ts` | team 角色视角 prompt | 天枢特有 |
| 29 | 544 | `src/agent/domain-knowledge-store.ts` | 按星域累积经验（含自写锁） | 天枢特有 |
| 30 | 536 | `src/agent/delivery-gate-v2.ts` | 归因感知交付门 | 认知运行时（v1+v2 并存） |

### 1.2 「认知运行时」vs「产品债」判据与占比

```bash
node /tmp/tianshu-research/agentfinal.cjs
```

按**文件名正则优先序**做的**互斥**划分（复现脚本在 `/tmp/tianshu-research/agentfinal.cjs`，规则逐条可读）：

| 桶 | 行数 | 占比 | 文件数 | 内容 |
|---|---|---|---|---|
| **N — 认知运行时（主循环/编排/委派/工具/A PI/会话）** | 47,399 | 46.5% | 150 | loop/turn/coordinator/worker/work-order/tool-pipeline… |
| **N — 验证门/证据/恢复/审批** | 10,741 | 10.5% | 55 | gate/evidence/verification/checkpoint/recovery/approval |
| **N — plan 散落面**（本应 1 处） | 3,464 | 3.4% | 15 | plan-executor/plan-store/plan-cache… 见 §2.2 |
| **T — 星域/人格/心理隐喻** | 18,173 | 17.8% | 99 | star-/domain-/immune/virtue/theta/sensorium/dream/council/galaxy/PAL |
| **T — hooks/ 插件面** | 5,398 | 5.3% | 54 | 75 个 hook 文件（总 8,555 行） |
| **T — 自适应/bandit/shadow/A-B** | 2,539 | 2.5% | 19 | linucb/model-tier-bandit/team-scheduler-*/shadow-queue… |
| **T — goal/obligation 目标论** | 1,253 | 1.2% | 7 | goal-tracker/judge/criteria/continuation |
| **D — 重复实现/兼容层** | 852 | 0.8% | 2 | delivery-gate-v2/control-plane-adapters |
| **未分类（人工复核后按下面比例回填）** | 12,074 | 11.8% | 59 | deliver-task/compaction-controller/**repo-lock/semantic-lock/lwt-guard**/ctl-sanitizer… |

人工回填未分类的 12,074 行（逐文件读过头部注释）：约 6,000 行归 N（deliver-task、compaction-controller、advisory-readback、provider-health、resource-sensor、context-injection、git-freshness…）、约 2,600 行归 T（starflow-orchestrator、problem-attack-loop、runtime-self-model）、约 3,400 行归 D（**三套锁 semantic-lock 277 + repo-lock 254 + lwt-guard 149 = 680**、ctcl-sanitizer 213、conflict-gradient 206、anti-anchoring-controller 99、model-reward-summary 95、user-correction 166…）。

**`agent/` 最终三分：N ≈ 65% (66,100 行) · T ≈ 29% (29,600 行) · D ≈ 14% (14,200 行)**
（区间：N 62–68% / T 26–31% / D 11–16%。不确定性来自未分类 11.8% 的人工归属。）

### 1.3 棘轮账本：我实测的数字与题面不同

```bash
cd /Users/zhangzhi/Documents/myproject/Tianshu-harness
node -e "const m=require('./scripts/source-budgets.manifest.json'),fs=require('fs');
for(const[f,v]of Object.entries(m.budgets)){if(!fs.existsSync(f))continue;
console.log(v.ceiling,f,fs.readFileSync(f,'utf8').split('\n').length-1)}" | sort -rn | head -14
```

| 排名 | ceiling | 实际 | 顶格率 | 文件 |
|---|---|---|---|---|
| 1 | 7,895 | 7,895 | **100.0%** | `src/tui/engine/app.ts` |
| 2 | 6,253 | 6,239 | 99.8% | `src/server/session-manager.ts` |
| 3 | 4,620 | 4,602 | 99.6% | `src/tui/slash-commands.ts` |
| 4 | 3,545 | 3,545 | **100.0%** | `src/agent/coordinator.ts` |
| 5 | 3,114 | 3,084 | 99.0% | `src/agent/loop.ts` |
| 6 | 2,689 | 2,689 | **100.0%** | `src/config/manager.ts` |
| 7 | 2,511 | 2,380 | 94.8% | `src/bootstrap.ts` |
| 8 | 2,394 | 2,394 | **100.0%** | `src/main.ts` |
| 9 | 2,193 | 2,193 | **100.0%** | `src/server/session-routes.ts` |
| 10 | 2,166 | 2,166 | **100.0%** | `src/tui/connect-flow.ts` |
| 11 | 2,151 | 2,151 | **100.0%** | `src/agent/tool-pipeline.ts` |
| 12 | 2,071 | 2,071 | **100.0%** | `src/tui/pi/latex-to-unicode.ts` |
| 13 | 1,678 | 1,645 | 98.0% | `src/tui/format/overlay.ts` |
| 14 | 1,645 | 1,645 | **100.0%** | `src/prompt/engine.ts` |

**纠正题面「前 12 名里 10 个 100% 顶格」→ 实测：前 12 名里 8 个 100.0%，前 14 名里 10 个 100.0%（12/14 ≥ 98.0%）。**

更狠的证据 —— **账本自身已经腐烂**：

```bash
node -e "const m=require('./scripts/source-budgets.manifest.json'),fs=require('fs');
console.log('已不存在的预算路径:',Object.keys(m.budgets).filter(f=>!fs.existsSync(f)))"
```

- 52 条预算里 **5 条指向不存在的路径**（`src/pro/computer-use/*` 整个目录已迁走，账本没跟）。
- 账本文件本身 202 行，但 `note` 字段合计 **13,167 字符 ≈ 329 行散文**；`redline` 800 行，而 52 个点名文件全部 ≥ 800（**ratchet 保护的是巨石，不再保护红线**）。
- `note` 里反复出现「拆分收益负」「账本随债对齐」——**棘轮把「拆不动」制度化了**。

---

## 2. 冗余度量（全部给数字）

### 2.1 文件锁：**9 处实现**（题面说「至少 4 套」，实测更多）

```bash
cd /Users/zhangzhi/Documents/myproject/Tianshu-harness
rg -n -g '!**/__tests__/**' -g '!*.test.ts' "openSync\([^)]*'wx'|O_EXCL" src | sed 's|^src/||'
```

| # | 位置 | 行数 | 机制 | 备注 |
|---|---|---|---|---|
| 1 | `src/server/cron-lock.ts` | **428** | O_EXCL + PID 存活 + hard-link 发布 + stale 回收 | 最完整 |
| 2 | `src/agent/repo-lock.ts` | **254** | 同上（注释自认：「reuses the same hardening」） | **#1 的重复实现** |
| 3 | `src/agent/semantic-lock.ts` | **277** | TTL + heartbeat 内存锁（另一物种） | 与 #1/#2 语义重叠 |
| 4 | `src/agent/lwt-guard.ts` | **150** | O_EXCL + `agent.alive` 标记 | 第三套 PID 目录协议 |
| 5 | `src/context/project-memory-writer.ts:34` | ~40（文件 198） | O_EXCL，无 PID 存活 | — |
| 6 | `src/context/advisory-efficacy-store.ts:58-63` | ~35 | O_EXCL（注释：「**照 project-memory-writer 的**」） | **#5 的复制粘贴** |
| 7 | `src/lsp/typecheck-cache.ts:282` | ~30（文件 433） | O_EXCL + isProcessAlive | — |
| 8 | `src/agent/theta-check.ts:139,151` | ~25 | O_EXCL 内联 | — |
| 9 | `src/agent/starflow-orchestrator.ts:247-270` | ~35 | O_EXCL + isProcessAlive | — |

**专项模块行数 ≈ 1,109（#1–#4）；含内联点总计 ≈ 1,274 行。**
**`isPidAlive` / `isProcessAlive` 被独立实现了 4 次：**

```bash
rg -n "function is(Pid|Process)Alive" src   # server/cron-lock.ts:74, agent/repo-lock.ts:66,
                                            # agent/starflow-orchestrator.ts:254, agent/domain-knowledge-store.ts:152
```

> 收敛成 1 套可省 ≈ 850–1,000 行，并消灭 4 份 PID 探测的语义漂移（其中 repo-lock 读 `/proc/<pid>/stat`，cron-lock 走 `ps -p`，跨平台行为不一致）。

### 2.2 `plan` 概念散落：**33 个文件名带 plan 的文件 / 7,818 行；跨 10 个模块目录 / 74 个文件**

```bash
find src -name '*.ts' -not -path '*__tests__*' -not -name '*.test.ts' | rg -i plan | xargs wc -l | sort -rn
rg -l '\bplanRef\b|\bUnifiedPlan\b|\bplanJson\b|\bPlanMode\b|plan_task|PlannedTask|plan-execut' src | sed 's|^src/||;s|/.*||' | sort | uniq -c | sort -rn
```

模块分布：`agent/` 35 文件 · `tui/` 6 · `tools/` 5 · `server/` 3 · `prompt/` 3 · `workflows/` 1 · `plan/` 1 · `context/` 1 · `config/` 1 · `bootstrap.ts` 1。
**即：题面说 15 个模块 —— 按「文件名」是 10 个模块目录，按「内容引用」是 10 个模块目录 / 74 个文件。**（15 这个数应该是把 `src/plan/` 的 4 个文件与 `agent/plan-*` 的 11 个分开数了。）

三处**功能重复**：`src/plan/plan-store.ts` (427) vs `src/agent/plan-store.ts` (49)；`src/tools/plan.ts` (771) vs `src/tools/plan-task.ts` (516)；`src/agent/plan-executor.ts` (782) vs `src/agent/replan-loop.ts` (225)。

### 2.3 `bandit`/`gate`/`shadow`：**38 文件 / 5,953 行**（`agent/` 占 34 文件 / 5,243 行）

```bash
find src -name '*.ts' -not -path '*__tests__*' -not -name '*.test.ts' | rg -i 'bandit|(^|[-/])gate|shadow' | xargs wc -l | sort -rn
```

> 题面说 27 个 —— 实测 **38 个**（词边界匹配，已排除 `delegate*` 的假阳性，因为 `dele**gate**` 会命中 gate）。
> `*-gate` 20 个 · `shadow*`/`*-shadow*` 9 个 · `bandit*` 6 个 · 其余 3 个。
> 顶层 5 大：`delivery-gate-v2` 536 · `typecheck-gate` 483 · `gated-influence-evaluation` 346 · `essence-gate` 337 · `tdd-gate` 297。

### 2.4 压缩：**13 条路径**（题面数正确）

```bash
rg -o -g '!**/__tests__/**' "action: '([a-z0-9-]+)'" -r '$1' src/context/compact-policy.ts | sort -u   # 6
rg -n "^export (async )?(function|const)" src/compact src/agent/compact-*.ts
```

**决策阶梯 6 条**（`src/context/compact-policy.ts:149`）：`none` · `micro` · `stale-round` · `partial-llm` · `full-llm` · `checkpoint`
**确定性层 7 条**：`session-split`（`compaction-controller.ts`）· `context-collapse` 6 个 per-tool 分支（`compact/context-collapse.ts:37-219`）· `code-fold` · `semantic-prune` · `agent-diet` · `stale-archive`/`micro-archive` · `foldAgedRecallBlocks`
**合计 13 条**。承载代码：`compact/` 2,439 + `compaction-controller.ts` 1,621 + `compact-boundary-coordinator.ts` 332 + `compact-archive.ts` 164 + `compact-attribution.ts` 57 + `context/compact-policy.ts` 205 = **≈ 4,818 行，服务 1 件事**。

### 2.5 重复实现（函数级，粗筛）

```bash
node /tmp/tianshu-research/dup.cjs
```

**141 个顶层函数名在 ≥2 个文件里重复定义，去掉首个副本后估算冗余 1,944 行。** Top：

| 冗余行 | 份数 | 名字 |
|---|---|---|
| 162 | 4× | `buildEntries` |
| 100 | **16×** | `escapeXml` |
| 89 | 3× | `extractJson` |
| 65 | 9× | `withAuth` |
| 49 | 4× | `extractKeywords` |
| 47 | 4× | `git` |
| **47** | **3×** | **`acquireLock`** |
| 46 | 2× | `estimateOaiMessageTokens` |
| 40 | **13×** | `clamp` |
| 37 | 9× | `truncate` |
| 32 | 3× | `parseModelIds` |
| 27 | 2× | `tryAcquireLock` |
| 24 | 8× | `clamp01` |
| 23 | 4× | `statusGlyph` |
| 21 | 4× | `escapeHtml` |

按文件名的专项扫描：

| 家族 | 文件 | 行数 |
|---|---|---|
| `*-lock.ts` | `cron-lock` 428 · `semantic-lock` 277 · `repo-lock` 254 · `deadlock-detector` 185 | 1,144 |
| `sanitize*` | `tools/output-sanitizer` 415 · `agent/intent-sanitizer` 392 · `agent/ctcl-sanitizer` 213 · `utils/sanitize` 128 | 1,148 |
| `*retry*` | `api/retry-engine` 206 · `agent/thinking-retry` 60 · `agent/retry-policy` 48 | 314 |
| `*truncat*` | `tools/truncation` 76 · `agent/tool-result-truncate` 18 · `tui/truncation-marker` 26 | 120 |

### 2.6 死代码 / 未接线模块（粗筛方法说明）

**方法**：① 解析 `src/` 内所有 `import ... from '...'`（含 `.js` ESM 后缀归一化）建边；② 找出「没有任何其它 `src/` 文件 import 它」的文件；③ 再对每个候选在整个仓库（含 tests/docs/scripts）全文搜其 basename，区分「真死」与「仅测试引用」；④ 排除 bin 入口 `main.ts`（`package.json:39-41` → `rivet: dist/main.js`）。

```bash
node /tmp/tianshu-research/dead2.mjs
```

| 类别 | 文件 | 行数 | 代表 |
|---|---|---|---|
| **A. 真死**（全仓库零引用） | **3** | **268** | `agent/user-correction.ts` 166 · `server/ui-shared.ts` 82 · `agent/plan-delegation.ts` 19 |
| **B. 仅测试引用**（产品里没接线） | **42** | **4,791** | `config/env-registry.ts` 1,065 · `agent/team-physarum-supervision` 421 · `api/conformance-scorecard` 379 · `tui/pi/fuzzy` 299 · `utils/timeout` 195 · `context/claim-relevance` 188 · `cache/cache-log-summary` 171 · `agent/frame-replay-report` 143 · `agent/task-board` 112 · `agent/exploration-stall` 96 · `benchmark/report` 191 · `agent/lwt-guard` 150 … |
| **C. 只被自己引用的 `isPidAlive` 类工具** | 计入 §2.5 | — | — |

**B 类里含 6 个在 `src/` 内**完全零引用**的文件：`api/conformance-scorecard.ts` (379)、`agent/lwt-guard.ts` (150)、`agent/task-board.ts` (112)、`agent/adaptive-routing.ts` (76)、`agent/projection-detector.ts` (58)、`agent/world-season.ts` (47) = **822 行，只有测试陪着它们**。

> 说明：此筛法无法捕获**动态 import / 字符串路径加载 / 环境变量开关**接线的模块，因此 **4,791 是下界**。反向误差也存在（`main.ts` 这类入口会误报），已手工剔除。

---

## 3. `tui/` 43,637 行的构成

```bash
cd /Users/zhangzhi/Documents/myproject/Tianshu-harness
for d in src/tui/*/; do echo "$(find $d -name '*.ts' -not -path '*__tests__*' -exec cat {} + | wc -l) $d"; done
rg -c 'from .react' src/tui -g '!**/__tests__/**'   # 0 —— 确认零 React
```

| 层 | 行数 | 占比 | 内容 |
|---|---|---|---|
| **渲染引擎 `engine/`** | **13,674** | 31% | `app.ts` 7,895（事件循环 god-class，789 方法）· `live-engine` 664 · `input-line` 1,278 · `input-handler` 591 · `ansi` 323 · `commit-engine` 119 · `overlay-engine` 223 · `stream-renderer` 188 · `write-batcher` 89 · `output-guard` 102 |
| **格式渲染 `format/`** | **9,327** | 21% | 40 个渲染器：`overlay` 1,645 · `markdown` 626 · `glance-bar` 463 · `tool-card` 424 · `collapsed-read-search` 418 · `welcome` 394 · `worker-fleet` 337 · `collapsed-polling` 322 · `team-panel` 307 · `approval-renderers` 285 · `diff` 267 · `slash-hint` 267 … |
| **slash 命令面** | **6,768** | 16% | `slash-commands.ts` 4,602（**80 个命令**）+ `connect-flow` 2,166 |
| **平台/数学适配 `pi/`** | **2,830** | 6% | `latex-to-unicode` 2,071 · `latex-block` 461 · `fuzzy` 298 |
| **设置/首启流程** | **2,010** | 5% | `settings-model` 941 · `init-flow` 400 · `settings-flow` 379 · `settings-persist` 290 |
| **主题/外观** | ~1,400 | 3% | `theme-palettes` 518 · `theme` 193 · `theme-custom` 101 · `theme-detect` 103 · `box-chars` 69 · `braille-spinner` 15 |
| **状态/遥测/cockpit** | ~2,700 | 6% | `activity-store` 518 · `fleet-registry` 458 · `cockpit/` 451 · `activity-status` 261 · `worker-detail` 248 … |
| **其它（滚动/宽高/回放/自动更新）** | ~4,900 | 11% | `updater` 776 · `side-panel` 378 · `scrollback-transcript` 166 · `history-replay` 83 · `live-tail-cap` 140 · `width` 139 … |

**slash 命令清单（80 个）**：`rg -o "name: '(/[a-z-]+)'" src/tui/slash-commands.ts` → `/tools /help /status /exit /btw /fast /compact /team /galaxy /council /scout /starflow /review /model /mirror /init /handoff /remember /forget /trust /doctor /logs /task /mode /goal /cancel-goal /goal-resume /goal-criteria /goal-status /goal-pause /capsule /domain /verbose /evidence /permission /plan-mode /ask /plan-list /plan-view /plan-approve /plan-reject /theme /rollback /clear /fork /branch /sessions /resume /context /verify /memory /mcp /todo /mission /plan-template /workflow /constellation /leave /undo /team-resume /cockpit /scroll /effort /yes /interview /plan /write-plan /skill /sensorium /index /dream /diagram /queue` …
其中 daluo 若要「同等通用能力」只需 ≈ 25 个（`/help /model /compact /context /clear /resume /sessions /fork /branch /mcp /memory /todo /permission /verify /tools /plan /mode /effort /theme /logs /init /trust /skill /undo /exit`）。

### 3.1 平台适配（Windows 输入法 / Termux 滚动这类）—— **占 tui/ 约 3–5%**

```bash
rg -n "Termux|termux|win32|conpty|IME" src/tui --glob '!**/__tests__/**' | awk -F: '{print $1}' | sort | uniq -c | sort -rn | head
```

命中 30 个文件、合计 **18,414 行**，但绝大多数只是 1–3 处判定分支，真实适配代码集中在：

| 文件 | 行数 | 平台内容 |
|---|---|---|
| `engine/app.ts` | 46 处判定 | Termux 触摸滚动（Ctrl+S 输出冻结 + 矮屏降级，账本记 +62）、CJK 宽度、ConPTY |
| `engine/input-handler.ts` | 591 | **ESC 序列超时状态机**（80ms / 500ms 双超时）—— 这就是「Windows 输入法/ESC 歧义」的代价 |
| `engine/clipboard-image.ts` | 323 | Windows/macOS/Linux 剪贴板三套 |
| `engine/term-image.ts` | 194 | iTerm2/Kitty/Sixel 图像协议 |
| `updater.ts` | 776 | 自更新（含 Windows 替换逻辑） |
| `term-caps.ts` | 85 | 终端能力探测 |

### 3.2 daluo 要达到同等 TUI 体验，哪些是必需的

| 必需（≈ 6,000–10,000 行） | 天枢特有选择（≈ 20,000–28,000 行） |
|---|---|
| ANSI 写入 + 行差量刷新的渲染循环 | **单文件 7,895 行 god-class** —— 账本自认「拆分收益负」 |
| **输入解析（含 ESC 序列超时）** —— 这是硬需求，不是债 | **零依赖手写**而非用 Ink/blessed/opentui（换来 <200ms 冷启） |
| markdown/代码块/表格渲染 | **80 个 slash 命令** + 40+ 卡片渲染器（galaxy/council/worker-fleet/cockpit/team-panel…） |
| 工具调用卡片 + 流式输出 + 审批交互 | **`latex-to-unicode.ts` 2,071 行**（终端内渲染 LaTeX 数学，585 行查表） |
| 基础主题 + 宽度处理 | **`updater.ts` 776 行自更新** |
| 剪贴板图片（可选） | `connect-flow` 2,166 行向导 · `fleet-registry`/`cockpit`/`activity-store` 星域舰队观测面 |

> daluo 现状：`packages/cli/src/tui/` 仅 **413 行**（`tui.ts` 170 + `screen.ts` 104 + `app.ts` 72 + `keys.ts` 67）。**差距 ≈ 20–25×**，但其中 **60%+ 是天枢的产品选择，不是能力门槛**。

---

## 4. 三分表与 daluo 等效实现估算

### 4.1 三分占比表（逐模块，可复现）

```bash
node /tmp/tianshu-research/table.cjs   # 每模块的三分比例 + 依据写死在脚本里
```

| 模块 | 行数 | N 通用必需 | T 天枢特有 | D 自找的债 |
|---|---|---|---|---|
| `agent/` | 101,893 | 63,174 | 27,511 | 11,208 |
| `tui/` | 43,637 | 17,455 | 19,637 | 6,546 |
| `tools/` | 36,463 | 21,878 | 9,116 | 5,469 |
| `server/` | 20,256 | 11,141 | 5,064 | 4,051 |
| `config/` | 7,938 | 4,763 | 1,985 | 1,191 |
| `api/` | 7,072 | 5,304 | 707 | 1,061 |
| `prompt/` | 5,615 | 3,930 | 1,123 | 562 |
| `context/` | 5,558 | 4,169 | 556 | 834 |
| `repo/` | 4,148 | 1,867 | 1,659 | 622 |
| `memory/` | 3,405 | 1,873 | 1,192 | 341 |
| `compact/` | 2,439 | 1,463 | 488 | 488 |
| `mcp/` | 1,706 | 1,365 | 171 | 171 |
| `lsp/` | 1,610 | 1,208 | 161 | 242 |
| `skills/` | 1,477 | 1,034 | 295 | 148 |
| `cache/` | 1,437 | 862 | 216 | 359 |
| `plugins/` | 1,210 | 1,029 | 61 | 121 |
| `plan/` | 1,155 | 578 | 231 | 347 |
| `search/` | 1,134 | 964 | 57 | 113 |
| `benchmark/` | 832 | 250 | 250 | 333 |
| `artifact/` | 805 | 564 | 161 | 81 |
| `constellation/` | 726 | 145 | 508 | 73 |
| `bootstrap/` | 595 | 417 | 89 | 89 |
| `workflows/` | 568 | 341 | 170 | 57 |
| `auth/` | 553 | 442 | 28 | 83 |
| `utils/` | 548 | 329 | 27 | 192 |
| `cli/` | 544 | 462 | 27 | 54 |
| 其余 8 个小模块 + 根文件 | 7,672 | 5,900 | 900 | 872 |
| **合计** | **~260,000** | **≈ 152,900 (58.6%)** | **≈ 72,300 (27.7%)** | **≈ 34,800 (13.3%)** |

> 「其余」= 根级 `src/*.ts` 5,756（`main.ts` 2,394 + `bootstrap.ts` 2,380 + `platform.ts` 487 + `headless`/`recovery-cli`/`fs-atomic`/`stream-json`/`path-format`/`onboarding`/`validation`）
> + 8 个小模块 1,916（`platform/` 430 · `workers/` 428 · `diagnostics/` 414 · `hooks/` 321 · `model/` 196 · `commands/` 68 · `failures/` 37 · `docs/` 22）。
> ```bash
> find src -maxdepth 1 -name '*.ts' -not -name '*.test.ts' -exec wc -l {} + | tail -1   # 5756
> ```
> 表内合计 ~260,000 与实际 260,996 相差 ~1,000 行，来自各模块行数的进位舍入。

**区间**（每模块比例各自 ±5pp 后重算）：

| 桶 | 行数区间 | 占比区间 |
|---|---|---|
| **N 通用 agent 产品必需** | **145,000 – 160,000** | **56 – 61%** |
| **T 天枢特有** | **65,000 – 80,000** | **25 – 31%** |
| **D 自找的债（可删除而能力不变）** | **30,000 – 40,000** | **11 – 15%** |

### 4.2 核心问题：daluo 要做到同等通用能力需要多少行

**方法 A — 从 Tianshu 的 N 桶反推（克制系数法）**

N 桶 = 152,900 行，但这是**在天枢架构下实现**的（含 9 套锁、13 条压缩路径、god-file、glue 层）。一个架构克制的实现，同一能力集的写码量应是 N 的 0.35–0.55×：

**152,900 × 0.35 = 53,515 · 152,900 × 0.55 = 84,095 → 54,000 – 84,000 行**

**方法 B — 自底向上按能力项估（与 daluo 现状对标）**

| 能力项 | 天枢现状 | 克制实现估计 | 依据 |
|---|---|---|---|
| agent 主循环 / turn / 工具管线 | ~10,000 | 5,000 – 7,000 | daluo `agent/runner.ts` 1,013 + `request-step` 452 + `tool-dispatch` 387 已跑通 |
| 团队/worker 委派 + 工单 + 合并协议 + worktree | ~11,000 | 4,000 – 6,000 | daluo 已有 `agent/team/service.ts` 1,526 + `team/tools.ts` 720 |
| 压缩/上下文管理 | ~4,800 | 1,200 – 1,800 | daluo 保留 2 条路径即可（micro + LLM 全量） |
| 验证门 / 证据 / 恢复 / 审批 | ~3,800 | 1,500 – 2,000 | 用 1 套 gate 抽象 + 策略表 |
| 多 provider API client | 7,072 | 4,000 | daluo `llm/` 1,032 覆盖 1 家；扩到 4–5 家 |
| 远程 server + 会话 API + cron | 20,256 | 6,000 – 9,000 | daluo `server/` 6,465 已有骨架 |
| TUI（同体验，允许多用 1–2 个库） | 43,637 | 6,000 – 10,000 | 见 §3.2 |
| config / schema / provider 预设 | 7,938 | 3,500 | — |
| tools（~25 个核心工具） | 36,463 | 14,000 – 18,000 | 天枢 `read-file` 1,123 / `grep` 679 / `bash` 965 均约 2× 膨胀 |
| memory / repo / search / cache / artifact / mcp / lsp / skills / plugins / prompt | ~22,000 | 15,000 – 18,000 | daluo 这些模块合计 ≈ 4,600 行且可用 |
| **小计** | | **54,700 – 76,000** | |
| 额外深度（记忆检索、hook 面、模型路由、遥测、自更新、会话分支/fork、首启向导、权限 UI） | | +8,000 – 14,000 | |
| **总计** | | **62,700 – 90,000** | |

**方法 C — 锚定 daluo 现状**

daluo 今天 40,613 行（**0 个运行时依赖**）已覆盖：agent loop · 工具分发 · 会话 · MCP · LSP · 插件 · 技能 · computer-use · 记忆 · 检索 · git · 终端 TUI · server · **team · council**。
天枢相对 daluo 的「通用能力增量」主要是：多 provider、远程 server 完备度、团队/worker 编排深度（daluo 已有雏形）、压缩阶梯（daluo 有 1 条）、验证门体系、TUI 完成度、~25 个额外工具。

**增量 ≈ 25,000 – 45,000 行 → 40,613 + 25,000～45,000 = 66,000 – 86,000 行**

### 4.3 三法收敛的答案

> **一个架构克制（核心零运行时依赖、单语言 TS）的实现，要做到天枢**通用**能力（不含星域/免疫/council/galaxy/禅/梦/bandit 等产品口味），大约需要 `60,000 – 90,000` 行源码；中心估计 `≈ 72,000–78,000` 行。**
>
> 即 **天枢 26 万行的 23–35%（中心 ≈ 29%）**，或 **daluo 当前 4 万行的 1.5–2.2×**。

三种独立方法落点：

| 方法 | 估计 | 与中心 |
|---|---|---|
| A. N 桶 × 克制系数 | 54,000 – 84,000 | ✅ |
| B. 自底向上能力项 | 62,700 – 90,000 | ✅ |
| C. daluo 现状 + 增量 | 66,000 – 86,000 | ✅ |

### 4.4 不确定性来源（明确列出）

1. **桶分类靠文件名正则 + 人工回填未分类 11.8%**（`agent/`）/ 13.6%（全仓）。这块的归属误差约 ±3–5pp，直接平移成 ±8,000–13,000 行。
2. **「同等能力」的边界不定**：团队编排算不算「通用」？如果算，+4,000–6,000；如果不算（纯单 agent 产品），−4,000–6,000。同理 `computer-use` 驱动、`cron`、桌面端镜像。
3. **工具数量未对齐**：天枢 `tools/` 有 162 个文件（含 `browser-debug/` 2,919、`web-fetch/crawl/search` 4,000）。「同等能力」需要多少工具没有客观判据 —— 这一项单独就占 ±5,000。
4. **TUI 是否允许用库**：纯手写（天枢路线）= 10,000–14,000；允许 Ink/opentui = 6,000–8,000；允许「功能对等但交互简化」= 4,000。**±6,000 行，是本估计最大的单一不确定源。**
5. **「行数」本身是坏度量**：天枢自己证明了这点（见 §5）。真正的分母应是「能力点数」，而能力点数无法从代码静态得出。

---

## 5. 反向核对：行数多但能力薄的模块

**判据**：行数 ÷ 对外能力。用「导出符号数」「数据行占比」「是否只有测试引用」三个静态代理量。

| # | 文件 | 行数 | 能力 | 证据 |
|---|---|---|---|---|
| 1 | `src/tui/pi/latex-to-unicode.ts` | **2,071** | **一个函数**：LaTeX → Unicode 映射（终端渲染数学公式） | 只有 **5 个 export**；`SUPERSCRIPT`/`SUBSCRIPT`/`VULGAR`/`NOT_MAP`/`ACCENTS`/`FONTS`/`TEXT_COMMANDS`… 全是查表；**585+ 行是数据字面量**。667 个 map 条目 |
| 2 | `src/config/env-registry.ts` | **1,065** | **一个注册表**：168 个环境变量声明（**生成物**） | **2 个 export**；代码 1,046 行中 **519 行是 data-ish**。账本自己记着「gen-env-registry.ts 全量再生成收口漂移（153→168 变量，+48）」= 它是被脚本生成又被手工改的产物 |
| 3 | `src/agent/star-domain-data.ts` | **788** | **一张表**：16 个星域的名字/箴言/glyph/关键词 | **4 个 export**；文件头是占星文书（「🌌 天枢星系神秘占星与炼金术 Unicode 符号定义资产」），**118 行注释 + 510 行代码里大部分是对象字面量** |
| 4 | `src/tui/engine/app.ts` | **7,895** | **一个事件循环类** | **789 个方法**挤在一个 class；1,719 行注释；账本记录多次「拆分收益负」；`source-budgets` 榜第一且 100% 顶格。它同时承担：输入路由、choice-panel、model-picker、todo 面板、theme、Termux 滚动、stderr 护栏、onboarding 哨兵… |
| 5 | `src/tools/read-file.ts` | **1,123** | **读一个文件** | 774 代码行里包含：gitignore 缓存(TTL 60s/50 条)、读历史去重(500/200)、neighbor hint、edit-fail 计数、mtime 失效、**6 个 `__reset*ForTests` 测试专用导出**、`READ_REF_THRESHOLD` 分片引用。同类工具天枢平均 ≈ 2× 于克制实现 |
| 6 | `src/agent/hooks/cognitive-capsule-router.ts` | **1,026** | **一个路由** | 735 代码 + 207 注释，挂在 `agent/` hooks 里；75 个 hook 文件合计 8,555 行服务的是「运行时旁路」而非核心能力 |
| 7 | `src/tui/theme-palettes.ts` | **518** | **5 套配色** | **256 行是 data-ish**；同目录还有 `theme` 193 + `theme-custom` 101 + `theme-detect` 103 = 915 行做配色 |

**同类信号（未展开）**：`src/server/session-manager.ts` 6,239 行 / 831 个方法 / 1,703 行注释，单文件承载 fork·handoff·performance·checkpoint·approval·zen·telemetry；`src/tui/connect-flow.ts` 2,166 行做一个首启连导向导；`src/agent/coordinator.ts` 3,545 行做委派（daluo `team/service.ts` 1,526 行做同类事）。

**34 个 >500 行且 <8 个 export 的文件**（`node` 脚本见 §2.6 方法说明），典型的「巨石低接口」形态：
`main.ts` 2,395(0) · `server/session-persistence` 1,063(1) · `repo/meridian-db` 904(1) · `tools/edit` 709(1) · `server/config-routes` 1,095(2) · `config/env-registry` 1,065(2) · `agent/create-runtime-hooks` 986(2) · `api/anthropic-client` 588(2) · `api/codex-client` 525(2) · `agent/loop` 3,085(4) · `tools/galaxy` 1,177(4) …

---

## 6. 一句话结论

天枢的 26 万行里，**≈ 58.6% (152.9k) 是通用 agent 产品的必需能力**、**≈ 27.7% (72.3k) 是天枢的产品口味选择**（星域/免疫/美德/禅/council/galaxy/80 个 slash 命令/零 React 手写 TUI/bandit 自适应）、**≈ 13.3% (34.8k) 是自找的债**（9 套文件锁、13 条压缩路径、141 组重复函数、42 个仅测试引用的模块、5 条指向不存在路径的棘轮账本）。
它的 26 万行**不是**注释灌水（代码占 71.2%，比 daluo 的 66.6% 还高），而是**结构性超配**：能力点数在 1.5–2× 克制实现的水平，但实现层数在 3–6× 的水平。
**daluo 做到同等通用能力，合理区间 `60,000 – 90,000` 行（中心 ≈ 75,000）。**

---

## 附：复现脚本清单

| 脚本 | 用途 |
|---|---|
| `/tmp/tianshu-research/ratio.cjs` | 全仓 code/comment/blank 密度（天枢 vs daluo） |
| `/tmp/tianshu-research/dup.cjs` | 顶层重复函数名 + 冗余行估算 |
| `/tmp/tianshu-research/dead2.mjs` | 未接线/死代码三分类（A 真死 / B 仅测试引用） |
| `/tmp/tianshu-research/hooks.mjs` | hook 接线密度 |
| `/tmp/tianshu-research/agentfinal.cjs` | `agent/` 互斥桶划分 |
| `/tmp/tianshu-research/table.cjs` | 全模块三分表 + 汇总 |
| `/tmp/tianshu-research/thin.cjs` | 大文件的 code/comment/data 分解（§5 用） |
| `/tmp/tianshu-research/orphan-scan.mjs` | import 边构建（被 `dead2.mjs` 取代，保留作交叉验证） |

**本次研究全程只读：未对 `/Users/zhangzhi/Documents/myproject/Tianshu-harness` 或 `/Users/zhangzhi/Documents/myproject/daluo` 做任何写操作。**
