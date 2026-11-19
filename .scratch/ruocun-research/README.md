# 若存 × 大罗 对比研究

> **素材**：若存 RuoCun `v1.0.0-3-g2e7eaa3`（2026-11-18 发布，`/Users/zhangzhi/Documents/myproject/RuoCun`）
> × 大罗 daluo `master@067cee4c`（`/Users/zhangzhi/Documents/myproject/daluo`）。
> **产出**：2026-11-19，6 路并行静态取证 + lead 抽查合并；本文件是总览，逐维度证据在 `01–06` 六份报告里。
> **口径**：只读静态分析，未跑两仓任何测试 / 构建 / 模型调用；带数字的结论都给取数方式，抽查记录见 §6。

## 0. 一句话结论

**不是「谁全面更强」，是「大罗内核更硬、产品化与证据面有缺口；若存工程完整度与教学性极强、形态上限明确」。**

- 大罗在两处有**代差级领先**：主循环（游标驱动的 step 表 vs 若存 567 行 while 里 95 个 `if`/32 个 `return`）、
  工程闸（15 道静态闸 + 每次真跑「塞违规必红」的元闸 + pre-commit 强制 vs 若存只有 mypy/ruff/pytest 三件套）。
- 若存在四处**大罗真实缺口**上更硬：崩溃一致性（副作用前落执行意图、能分辨「未执行 / 已部分执行」）、
  上下文回查（归档 ID 精确取回原文）、记忆生命周期后半段（合并 / GC / 证据绑定）、对外可核查成绩单。
- 六个维度里五个是「双向互补」而非单向碾压——本次主要收获不是抄，而是**每边各补对方那半边**（见 §4）。

## 1. 方法与限制

| 项 | 说明 |
|---|---|
| 取证 | 6 路 agent 并行，各读一个维度：只读源码 / spec 静态分析，不跑测试 |
| 证据规则 | 每条行为断言必须带 `path:line`；给不出写「未核实」；禁止把通用情况当当前事实 |
| 合并 | lead 抽查 12 条高风险断言（§6），修正 1 处计数错误；其余按各报告原文合并 |
| 限制 | 若存是 Windows x64 / CPython 3.11 发布物，本机 3.12 无依赖 ⇒ 无法真跑；两仓的线上站点 / 发布状态未核实 |
| 不做什么 | 不把若存当依赖、不给「大罗应复刻若存」清单；只回答「学什么 / 不学什么 / 判据是什么」 |

## 2. 两仓速览

| 项 | 若存 RuoCun | 大罗 daluo |
|---|---|---|
| 定位 | Coding Agent **工程参考实现** + 22 章中文源码课程（面向想读懂完整工程的开发者） | 自研 agent **产品内核**（事件溯源 + 决策点 + 声明式编排），CLI/TUI/Server/Web/SDK |
| 语言 / 规模 | Python 3.11，291 文件 45,673 行 `src/` | TypeScript，15 个包，约 97.5k 行 `src/`（含 web） |
| 会话真相 | **SQLite 单库**：`meta.checkpoint` 存全量 messages 快照 + revision CAS（`src/ruocun/session/durable_store.py:71-100`、`:1169-1229`） | **append-only JSONL 事件 + fold**（`packages/core/src/session/event-log.ts:240-301`、`fold.ts`） |
| 测试 | 34 个 `.py`（32 个测试文件），静态可复算 **336 项**（271 + 23 处 parametrize 展开 65），测试/源码行比 ≈ 0.11 | 585 个测试文件、静态计数 **6,452** 命名用例，测试/源码行比 ≈ 1.26；闸本身另有 20 个测试文件 |
| 质量门 | mypy strict（不含 `tests/test_*.py`）+ ruff（规则面窄）+ pytest；**无 pre-commit / 无 CI / 无闸自证** | `npm run check` = typecheck + 15 道静态闸 + 全量测试；元闸每次真跑「违规必红 / 合法必绿」；pre-commit 强制 |
| 对外评测 | TB 2.1 自测 **71/89**（79.78%），逐题 CSV/JSON/xlsx + 口径 + 成本；五题缓存命中 99.34% vs dsh 99.07% | 无对外 benchmark 成绩；TB n=7 / SWE n=5 样本小，明确**不报通过率**（`spec/eval-harness.md:106-111`） |
| 文档 | 22 章课程 + 学习地图 + 5 份指针式 `docs/*.md`（143 行）；README 首屏 7 徽章全链口径 | 254 份 spec（47,401 行）+ 5 章 HTML 站点（8 千行）+ 10 篇 postmortem；README 171 行、0 次提到 docs |
| 发布 | 已发 v1.0.0，hash 锁 + 平台标签 wheel + 安装物测试 | 未首发；发布工程有意延后（`spec/engineering-skeleton.md:34-41`） |

## 3. 六个维度 · 结论与胜负

> 逐项对照表、证据链、可执行判据见对应报告；这里只留结论。

### 01 · 架构与主循环 → [`01-architecture.md`](01-architecture.md)

**双向差距。** 主循环形状大罗代差领先：游标 step 表（`scheduler.ts:233-249`，10–11 个具名 step，装配在 `runner.ts:1048-1093`）
vs 若存一个 `while`（`src/ruocun/agent/loop.py:223/291`）+ 95 个 `if`/`elif` + 32 个返回点 / 10 个状态码。
**但若存的崩溃一致性更硬**：副作用工具先落执行意图再调 handler（`src/ruocun/tools/tool_batch.py:226`），三态 `started/result_committed/outcome_unknown`（`session/contract.py:144-153`），
恢复时能分辨「未执行 / 已部分执行」（`session/recovery.py:66-70`），未知结果未确认前会话 `blocked`（`conversation.py:447-448`）。
大罗在源码注释里如实承认分辨不了这两种情况（`packages/core/src/session/recovery.ts:20-33`）——这是能力缺口，不是该被接受的终局。
另外若存优：回合让出 `waiting`（`TaskWait`）、子代理「前台→后台」交接、续跑前校验身份摘要（`resume_agent.py:24-58`）、副作用严格串行 + 前批失败跳过。

### 02 · 上下文压缩 / 前缀缓存 / 召回 → [`02-context-cache.md`](02-context-cache.md)

**互补缺口，不是代差。** 大罗优：token 估算有 provider 实测锚点 + EMA 自校准、保留窗口条数∩token 二维、回收代价闸（<2k 或 <5% 不提交）、逐工具 schema 级缓存断裂归因、前缀不变有测试钉住、压缩裁决四数入事件可复盘。
**若存优三处**：① 自动压缩**缺省 LLM 语义摘要**（`context_runtime.py:271-287`），大罗缺省 800 字规则截断、要开 env 才用 LLM（`compaction.ts:216`、`context-budget.ts:110-119`）；
② **先裁历史工具结果再摘要**的分级回收（8k→头 4k+尾 1k+归档指针，`compact.py:127-176`），大罗只有摘要一条路；
③ **被折叠原文按归档 ID 分页回查**（`session/archive.py:344-400`、`tools/archive_read.py`），大罗 `session_search` 不索引 tool/result，压缩掉的工具结果没有可寻址出口，且 `summary-mark.ts:37-39` 对工具结果的承诺过度。
若存另有「预算按真实外发请求体算」与「对外缓存对标表」，大罗分别是「只判历史」与「只有自家 78 会话 99.0%」。

### 03 · 记忆与经验沉淀 → [`03-memory.md`](03-memory.md)

**互补。** 大罗强在「记忆是一等真相」：项目级 `memory.jsonl` + fold、**无源不写入**（机器渠道必须指向会话证据，`packages/memory/src/memory.ts:92-103`）、记忆是可授权对象（撤销后连提取的 LLM 调用都不发，`boundary.ts:47-49`）、锁文件跨进程、防「模型自我总结→召回→再总结」的用户依据闸与精华闸。
**若存强在经验的生命周期后半段**，恰是大罗的空白：按域阈值**合并**（`memory/consolidate.py:93-97`）、**留存衰减 GC**（`gc.py:32-50`）、每条经验必须给「适用条件 / 做法 / 证据」三段且 quote 必须是证据原文**连续子串**、写前绑定源码版本哈希（`agent/controlled_learning.py:306-357`）、沉淀前先判「值不值得发那次 LLM」+ 每次启动最多 6 次（`reflection_runtime.py:137-147`）。
大罗现状：`daluo gc` 明确 `memory.jsonl` 永不入候选（`packages/cli/src/gc.ts:7-9`），`consolidation/dream` 只有枚举没有写者，`MemoryFact` 没有命中计数/时间衰减。

### 04 · 工具 / 权限 / 沙箱 → [`04-tools-permissions.md`](04-tools-permissions.md)

**大罗优权限协议 + 沙箱执行两层，若存优覆盖面。** 大罗：五选项结构化审批（含改后批准必须重过 policy+schema）、`allow-session` 真写可撤销账本、请求来源 `origin`/`parentToolCallId`、`ask/requested|answered` 进事件日志、拒绝熔断、Guardian 审查、三平台沙箱链 + 探针 + `DALUO_REQUIRE_SANDBOX` fail-closed、子进程 env 脱敏、决策点三阶段。
若存：**工具面约 42 个**（含定时/工作树/监控/通知/`message_parent`；大罗内核约 22 + MCP/LSP + team 13）、**20 条带中文理由的危险命令模式** vs 大罗 4 条字符串 + 2 条 program 规则、过宽 allow 规则自动降 ask、Hook 五类事件 + intent 回执防重放、Windows 受管沙箱（依赖 SHA256 校验）、bash 破坏性操作前自动备份 db 文件、按询问率排序的权限统计。
若存缺：权限选项只有 y/n/a（`session` 类型有分支无生产者）、沙箱缺省关、单次结果预算无批聚合。

### 05 · 工程与测试 → [`05-engineering-tests.md`](05-engineering-tests.md)

**大罗强一档，差在「机制 vs 纪律」。** 大罗的闸体系是同类工程里少见的：15 道静态闸全部登记进注册表（含「违规退出码 / 失效退出码 / 能真造违规的夹具」），元闸每次 `npm run check` 真跑三条（三向穷尽 / 违规必红且合法必绿 / 码不混用），闸坏了退出码 2 与发现违规 1 分开；盲区用 AST 双向穷尽登记（8 条）、真跑面 10 域强制表态；postmortem 时间线每条证据可机验；测试密度是若存的 11 倍。
**若存优三处**：① 测的是**装出来的 wheel**（`docs/development.md:23-30` + 发行版元数据断言 `tests/test_package.py`），大罗 6,452 用例全跑源码直跑、装包只在 `release:verify`；
② 工程命令跑在合成 HOME 里且**父进程凭证出现在输出里即 exit 90**（`tools/run.py:68-87`），大罗测试主动 load `.env` 却无判据；
③ 依赖闭包更紧（exact pin + 三份 `--require-hashes` 锁 + 强制平台标签）与**对外可核查的 89 题成绩单**。
两边都缺：lint/format（大罗自认，`spec/gate-red-proof.md:111`）、覆盖率、CI。

### 06 · 课程与文档 → [`06-course-docs.md`](06-course-docs.md)

**分层胜负。** 若存优读者侧：22 章问题驱动课程 + 学习地图三索引 + 先修/后续双向织网，每章固定「学习效果检测（折叠详答）/ 双岗模拟面试追问链 / 这一篇带走什么」，22/22 机械一致；README 首屏 7 个徽章每个链到口径落点，数字主动自曝局限（「项目自测」「各一次试次」「5 次请求缺用量」）。
大罗优真实性侧：`scripts/check-docs-site.ts` 六类检查，含**摘录正文必须等于所指行**（被真实缺陷逼出来的第 6 类）与「声明了历史里不存在的 commit 算错误」；254 份 spec 决策记录层 + 符号漂移闸。
**互补缺口**：若存课程锚点与 60 文件源码快照**没有任何机器校验**（无 CI，靠人工复制；当前 diff 0 行），主线下一次改动会静默腐坏；大罗**读者入口断裂**（README 0 次提 docs、docs 与 spec 互不链接、5 章无自测闭环、页脚基准 commit 是「未核自述」）。

## 4. 大罗该学的（合并去重，按优先级）

> 每条给「学什么 / 落点 / 可验证判据」的完整版在各维度报告 §4。这里只排优先级，判据一句话。

### P0（10 条：安全、正确性、可核查性，缺了会真出事 / 真说不清）

| # | 学什么 | 来源 | 落点（大罗） | 判据一句话 |
|---|---|---|---|---|
| P0-1 | **副作用前落 `tool/intent` 事件**，恢复时分「未执行 / 结果未知」两码 | 01 | `session/event/schema.ts` + `agent/tool-dispatch.ts` + `session/recovery.ts` | 有 call 无 intent ⇒ `tool-not-started`；有 intent 无 result ⇒ `tool-outcome-unknown`；二次闭合幂等 |
| P0-2 | **未知副作用未处置前拒推进**（结构化 `stopReason:'unknown-outcome'`） | 01 | `session/fold.ts` + `agent/runner.ts` | 未处置的日志再 `run()` 返回 stopReason 且不 append 新 result |
| P0-3 | **自动压缩缺省走语义摘要**，规则摘要退为降级 | 02 | `session/context-budget.ts:110-119` + `session/compaction.ts` | 长会话自动压缩后摘要仍含「暗号」名词；`compaction/summary.usage` 非空 |
| P0-4 | **先裁历史工具结果再摘要**的分级回收（>8k 留头 4k+尾 1k+指针） | 02 | `session/compaction.ts` 候选产出处 + `reclaim-gate.ts` | 30k tool result 单测：summarize 零调用、投影 token 显著降、闸仍过 |
| P0-5 | **折叠区间可寻址回查**（seq 区间 + 分页读原文；`session_search` 覆盖 tool/result） | 02 | `session/summary-mark.ts` + `session/search.ts` + 工具出口 | 压缩后按指针取回原文逐字节等于日志原事件 |
| P0-6 | **记忆维护**：合并 + 留存 GC（当前为零） | 03 | 新增 `packages/memory/src/maintenance.ts` + `packages/cli/src/gc.ts` | 1000 事件 / 200 条同主题合并后条目降且可查历史；`daluo gc` 出计划 |
| P0-7 | **自动沉淀加证据结构 + 引用校验**（condition/action/evidence，quote 必须是原文子串） | 03 | `packages/memory/src/auto-memory.ts` + `essence-gate.ts` | 伪造 quote 被拒并落 reject reason；无 condition 降级 reject；156 例零回归 |
| P0-8 | **危险命令带理由模式表**（20+ 条，含 rm -rf / 写裸盘 / chmod -R / git push -f / curl\|sh / fork 炸弹） | 04 | `agent/policy.ts` 的 `DEFAULT_FORBIDDEN*` + `spec/policy.md` | 每条 1 正例 1 反例；deny 文案含该条理由 |
| P0-9 | **装出来的包有常跑 e2e** + **测试输出凭证泄漏探针**（exit 90 式硬判据） | 05 | `scripts/verify-install.ts`（`--smoke`）+ `vitest-setup.ts` / 新 `check-evidence-secrets.ts` | `bin` 指错路径 ⇒ 闸红；注入假 key 打印 ⇒ 闸红 |
| P0-10 | **README 首屏讲文档站 + 引用有闸；docs↔spec 互链进闸** | 06 | `README.md` + `docs/index.html` + `check-docs-site.ts` 第 7 类 | 删任一 spec ⇒ `check:site` 退出码 1；README 必须链 `docs/index.html` |

（P0 共 10 条；其中 P0-9 合并了报告 05 的两条 P0。）

### P1（按维度列，共 17 项：把「能跑」推到「跑得稳、说得清」）

- **01**：副作用工具串行 + 前批 exec 失败即跳过后续副作用；子代理「前台→后台」交接；续跑前校验身份摘要（worktree/权限/工具面/预算变了就拒）。
- **02**：压缩阈值纳入静态 system + 工具面开销；保留窗口内的超长 tool result 也做头尾裁剪。
- **03**：自动沉淀前的成本闸 + 每进程分析上限（对齐若存 6 次）；召回命中计数与时间衰减进排序（双方都缺）。
- **04**：`win32` 沙箱缺口运行时可见（当前空链 + spec 记缺口）；过宽 allow 规则降 ask；Hook 补 `SessionStart/End` 与幂等回执；bash 破坏性操作（如 db 文件）执行前快照/备份；权限裁决统计（询问率排序）。
- **05**：工程命令用合成 HOME 隔离用户配置（`run-evals.ts` 现在读真实 `~/.config/daluo/config.json`）；lint/format 入闸；外部 benchmark 结果仓内归档 + 口径字段（学形态不学 71/89 这个数）。
- **06**：每章补「带走要点 + 3 道折叠自测题」；数字必带口径锚点（学写法不抄数字）。

### P2（可选）

回合让出 `waiting` 步骤（替轮询）；`/lessons` 闭环进记忆库；对外缓存命中对标表（复用 `cache-observability.ts` 稳态口径）；工具面补定时/工作树/通知类；注释里不写会漂的计数（`vitest.config.ts:68` 写 478，实测 585）；依赖锁走 `npm ci` 判据；课程页脚基准 commit 可核或删；课程源码快照改成「每章可复现命令」（比复制更硬）。

## 5. 大罗不该学的 / 口径不同

| 若存做法 | 为什么大罗不学 |
|---|---|
| SQLite 单库当会话真相（`durable_store.py:71-100`）；Markdown 当记忆真相（`memory/store.py:127-131`） | 踩大罗红线（JSONL 是唯一事件真相）。**可学的是写法**：intent + revision CAS + operation-id 幂等，在 JSONL 上的等价物是「append 校验 + 操作幂等回执」，不是搬存储 |
| 主循环 `while` + 状态码 `if` 链（`loop.py:223/291`，95 个 if） | 大罗红线③已判过：分支必须是 Step。若存靠 27 例测试锁住，但形态上限在——加一类自愈只能继续塞 |
| 外部进程 Hook 当第二套拦截渠道（`hooks/hooks.py:238-293`） | 唯一 DI 是 `@daluo/cordis`，再引一套分发器 = 红线。**学回执语义**（block / 最强 permissionDecision / updatedInput / additionalContext），映射成决策点返回类型 |
| LLM 分类器当缺省放行器（若存 `auto` 模式先让分类器放行副作用操作） | 大罗取舍是确定性 policy 先行、LLM 只做审查（`guardian.ts`）；把「批不批」交给同一模型会削弱可解释性 |
| 单次调用 16k 硬预算、无批聚合（`tools/spill.py:10`） | 大罗 A 级 50k + B 级 200k + 落盘 stub + sha256 指纹更完整，不要为对齐而削 |
| 全部测试跑安装物 | 若存单包 336 项可行；大罗 585 文件 / 6,452 用例是生产力选择。只学「发布物小批 e2e」 |
| 复制课程源码快照（`docs/learning/source/course/` 60 文件） | 用复制换「锚点不失效」= 造第二真相源且无机器一致性保证。大罗用「摘录 + 行号 + 闸」更硬 |
| 写数字但不给口径 | 若存敢写 99.34% / 71-89 / 336 是因为每处配口径链接与局限自述。两种都对（不写数字指命令 / 写数字带口径），**混着来才错**：只抄数字不抄口径 = 自造宣传 |
| Windows-only 平台标签 wheel、第三方固定版本 CLI 当沙箱底座 | 若存产品形态是 Windows 单平台；大罗要学「摘要校验 + 缺失即失败」判据，不是引外部依赖（红线：参考不是依赖） |
| 若存 `uses/lastUsed` 语义（名为命中却只在合并时 +1） | 已存在的口径瑕疵，照抄会把 GC 判据建在错数据上 |

## 6. lead 抽查记录（12 条断言，逐条给命令结果）

| # | 被抽查的断言 | 抽查结果 |
|---|---|---|
| 1 | 若存主循环 95 个 `if`/32 个返回点 | `grep -cE "^\s+(if|elif) " loop.py` = 95；`grep -c 'TurnResult("'` = 32 ✓（while 在 `:223` 与 `:291`，报告原只引 291） |
| 2 | 若存副作用先 intent 再 handler | `tool_batch.py:226` `journal.intent(...)` 在 handler 调用之前，且 `:232` 注释「执行意图已经落盘」✓ |
| 3 | 大罗自认分辨不了「未执行/已部分执行」 | `recovery.ts:20-33` 原文「本仓的事件模型里没有独立的 tool/call 事件……**分辨不了**这两种情况」✓ |
| 4 | 大罗有 15 道静态闸 + 元闸 | `ls scripts/check-*.ts` = 15；`package.json:18` check 链 = typecheck + 15 + test；`gate-registry.ts` 14 条 + `MIN_注册表=14` ✓ |
| 5 | 大罗缺省规则摘要、LLM 摘要要 env | `compaction.ts:216` `RULE_SUMMARY_MAX_CHARS = 800`；`context-budget.ts:101` 缺省 `false` ⇒ 规则摘要 ✓ |
| 6 | 大罗记忆自动提取缺省装 | `packages/cli/src/{run,chat}.ts` + `tui/session.ts` + `server/src/chat-routes.ts` 均装配 `autoExtractBoundary`；`memory-knob.ts` 缺省开 ✓ |
| 7 | 大罗 `win32` 沙箱空链 | `sandbox.ts:33` 注释「win32 是空链」+ `:44` `win32: []` ✓ |
| 8 | 若存危险命令 ~20 条带理由 | `bash_safety.py:15-90` 内 20 个 `return "…"` 中文理由 ✓ |
| 9 | 若存沙箱缺省关 | `sandbox_policy.py:64` 非 win32 或 `SANDBOX!=1` 直接 `return None` ✓ |
| 10 | 若存受控学习缺省 off | `agent/runtime.py:290` `default="off"` ✓ |
| 11 | 大罗 README 0 次提 docs；5 章无自测 | `grep -c -i docs README.md` = 0；`grep -l "练习\|面试\|思考题" docs/chapters/*.html` = 0 ✓ |
| 12 | 若存课程快照当前与主线一致 | `diff -r docs/learning/source/course src/ruocun`：内容差异 0 行，只有 140 条 `Only in src/ruocun` ✓ |

**抽查中修正 1 处**：报告 04 原写「大罗危险命令兜底只有 5 条字符串」，实测 `policy.ts:95-112` 是 **4 条字符串**（`mkfs` / `dd if=` / `shutdown` / fork 炸弹）+ 2 条 program 规则；已就地改报告。

**顺带发现的 spec 漂移（未改，供你决定）**：`spec/tools.md:5` 仍写「真实执行不沙箱（用户拍板 v1）」，而实际缺省已挂 OS 沙箱（`packages/core/src/plugin/builtins.ts:144` `enableBashSandbox: true`；`spec/sandbox.md:3` 已 accepted）——建议把那行改成「沙箱见 spec/sandbox.md」。

## 7. 未核实清单（合并去重）

1. **两仓都没跑过任何测试/构建/模型调用**（BRIEF 禁止）：所有「有/没有某行为」都是静态读码结论，非运行时探测。
2. **若存 336 项 / 89 题 / 99.34% 的原始运行记录不在本仓**：336 是静态复算（271 + parametrize 65），89 题只有汇总 CSV/JSON，逐题可复算性未核实；缓存数字自述「各一次有效试次、推理力度与协议不同」，无法复跑。
3. **若存发布的 wheel 是 Windows-only**：本机 Python 3.12 无依赖，未真跑；「测试必须已装 wheel」由文档 + 无 `pythonpath` 推断。
4. **大罗 6,452 用例 / 全量 `npm run check` 是否全绿未核实**（未跑）；`vitest.config.ts:68` 的 478 已漂成 585。
5. **沙箱真实强制边界未验证**（未跑 `sandbox-exec`/`bwrap`）；只引用源码与 spec 的声明。
6. **若存线上课程站点可达性未核实**（web_fetch 端点 404，非页面 404）。
7. **大罗文档站是否已发布、5 章页脚声明的基准 commit `3efdfa5` 是否在历史里**：页面自述「本副本无 .git，未能本地核对」，未核实。
8. **两边记忆/召回质量、压缩摘要质量均无可复现评测读数**：本报告不做「更好用」的量化断言。
9. 若存 `session` 审批档是否另有生产者（`managed_deck` 未读全）、若存 bash AST 解析器质量、大罗外部 hooks 幂等与 MCP 工具策略门控：均未读完，见各报告 §6。

## 8. 文件索引

- [`BRIEF.md`](BRIEF.md) —— 取证口径、6 维入口、输出模板（先读它再看分报告）
- [`01-architecture.md`](01-architecture.md) —— 架构与主循环（163 行）
- [`02-context-cache.md`](02-context-cache.md) —— 上下文压缩 / 前缀缓存 / 召回（153 行）
- [`03-memory.md`](03-memory.md) —— 记忆与经验沉淀（199 行）
- [`04-tools-permissions.md`](04-tools-permissions.md) —— 工具 / 权限 / 沙箱（200 行）
- [`05-engineering-tests.md`](05-engineering-tests.md) —— 工程与测试（186 行）
- [`06-course-docs.md`](06-course-docs.md) —— 课程与文档（140 行）

> 建议的下一步（等你拍板，未擅自改 TODO）：把 §4 的 P0 十条按 `CLAUDE.md`「spec 先行 + TODO 即更新」登记进 `TODO.md`，
> 先做 P0-1/P0-2（崩溃一致性）与 P0-8（危险命令表）——前者是大罗自认的能力缺口，后者是本次发现的最便宜安全缺口。
