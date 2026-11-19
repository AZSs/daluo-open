# 长上下文与记忆：产品对标 + daluo 位置（2026-11-03）

> **这份文档是什么**：把 9 个主流 agent 产品在「长上下文」与「记忆」两块的公开做法，逐条对照 daluo 现状，
> 标出 `already` / `daluo 更强` / `gap` / `不采纳`。
>
> **不是什么**：不是需求清单。上游有 ≠ 我们要有——每条先找 daluo 的等价物，找不到才进 gap。
>
> **事实源**：`.scratch/agent-gap-research/C-competitors.md`（2026-09-21 抓取官方文档，逐条带 URL；
> 该文件注明「文档没写到的一律标未见文档」）。daluo 现状为 2026-11-03 源码核对；
> 初版的三处误判已由独立验证者复核后更正（见各行的「原判…已撤销/已更正」注记）。
> 本文不重复粘贴 URL，引用时回该文件对应小节。

## 1. 长上下文

| 机制 | 谁有 | 做法要点 | daluo 现状 | 判定 |
|---|---|---|---|---|
| 自动压缩 | 8/9（Aider 例外） | 接近窗口上限时把旧历史折叠为摘要 + 保留近窗 | `compactSession`（`packages/core/src/session/compaction.ts`），三条驱动路径统一经 `compaction-policy.ts` 的 `compactOnce`（结构门钉「引擎调用面只许 1 处」） | already |
| 压缩阈值可配 | Claude Code / Codex / Gemini | CC 用 `/autocompact <token>`；Codex `model_auto_compact_token_limit`；Gemini 用比例 | `compaction.*` 五个设置键（阈值 / 保留条数 / 保留 token / 摘要来源），见 `spec/token-meter.md` | already |
| 阈值作用域 `total` / `body_after_prefix` | 仅 Codex | 统计对象可选「完整上下文」或「扣掉已携带压缩前缀后的增量」 | 本仓按剩余窗口扣输出预留算阈值，**未见**「扣掉前缀」这一维（`compaction-policy.ts` 只决定保留条数，不决定阈值口径） | gap（P2） |
| 压缩提示词可换 | Codex | `compact_prompt` / 文件加载 | `CompactOptions.summarize` 回调由调用方注入；`summary` 可显式覆盖；模板在 `packages/core/src/session/compact-prompt.ts` | already（形态不同） |
| 压缩事件可观测 | CC `PreCompact`/`PostCompact`；Codex hook；Cursor `preCompact` | 手动 / 自动可区分；Cursor 额外暴露「压多少条」「是否首次」 | `compaction/summary` 事件（`summary` / `keepMessages` / `shadowedToolCallIds`）+ `compaction/reclaim` 裁决留痕；无外部 hook 事件面 | already（事件层）；外部 hook 面未核实 |
| 压缩后逐机制生存表 | 仅 Claude Code | 逐条列明系统提示 / 规则文件 / auto memory / plan / 文件重读 / skill 正文 / 后台任务在压缩后还在不在 | `spec/compaction.md` 演进「压缩后重注的**显式清单**」（2026-09-21）已有 6 行表，逐项覆盖系统提示 / goal-plan-todos / 动态 context 块 / 最近读改文件 / skill 正文 / 后台任务；模型侧另有 `foldedNote`（`packages/core/src/session/summary-mark.ts`）说明折叠了多少、原文可检索 | already（**原判 gap 已撤销**：清单在 spec 层已有；若要再进模型提示词属增强，不是缺口） |
| 摘要质量分层 | 全部 | 规则摘要 vs LLM 摘要 | **自动路径缺省 LLM 语义摘要**（`P0-3`，2026-11-19 改判）；`DALUO_SESSION_LLM_SUMMARY=0` / 设置 `compaction.llmSummary: off` 退回规则摘要（`RULE_SUMMARY_MAX_CHARS = 800`）；摘要失败/空/放不下 ⇒ `rule-degraded` + 出声；用户显式 `/compact` 必走 LLM（`spec/compaction.md`） | already，但见 G-2 |
| 降级主动披露 | 仅 Cline | 明说「回退到规则截断」 | `warnSummaryDegraded` + `summarySource: 'rule-degraded'`；回执写明原因（`spec/tui.md`） | already |
| 反复压缩防抖 | CC thrashing 报错 | 数次尝试后停 | `MAX_COMPACTIONS = 3` 熔断 + reclaim 闸的 `cooling-down` / `below-reclaim-floor` 拒绝并说明原因 | already（更细） |
| 大读取交给子代理 | CC 等 | 子代理读大文件只回摘要 | 子代理独立上下文、**不 fork 父对话**（`TODO.md` G5-05 收口记录）⇒ 父上下文不被撑大 | already |
| 工具输出分段预算 | 仅 CC | 成功内联 30k / 失败 head+tail / 超大给路径 | 工具结果 `previewOf` 保留头尾（结论与报错在末尾）；token 预算见 `spec/agents-md` 与 `spec/budget.md` 相关面 | already（形态不同） |
| 提示缓存失效清单 | 仅 CC | 列明哪些动作打掉前缀缓存 + 双 TTL 桶 | 以「断裂归因」形态在：`prompt/cache-break` 事件 + `packages/core/src/agent/cache-break.ts` 单一来源文案 + `daluo usage` 只在真断过时多打一行（`spec/agent-parity-roadmap.md` G1-05 已登记） | already（**原判「未核实」已更正**） |
| 显式拒绝自动压缩 | 仅 Aider | 把 token 决策权完全交给用户 | 本仓走自动压缩 | 不采纳（与「长会话可续」目标冲突） |

## 2. 记忆

| 机制 | 谁有 | 做法要点 | daluo 现状 | 判定 |
|---|---|---|---|---|
| 自动记忆 | CC / Codex / Gemini / Cline | 跨会话写入、按需召回 | `MemoryLog`（`packages/core/src/memory/memory.ts`）：append-only JSONL + `invalidate` 不删 + `supersededBy` 链 | already |
| 记忆分类 | CC 四类 | user / feedback / project / reference | 同名四类（`memoryType`） | already |
| 召回预算 | CC 索引前 200 行 / 25KB | 单次加载有界 | 自动召回每轮 ≤5 条、每会话 ≤20 条、单块 ≤4000 字符 | already（更细） |
| 生成节流 | 仅 Codex | 空闲才生成、跳过短命会话 | 自动提取经 essence-gate（`admit` 必须给出非空 `transferableTo`），失败静默只留审计事件 | already |
| secret 脱敏 | Codex / CC | 写入前脱敏 | `scrubMemoryText` 在写入口；PEM 私钥**整块**替换（头行到同型 END 尾，无 END 退化为头行）+ 8 类 token 前缀，`packages/core/src/memory/scrub.ts` 注释记 2026-10-31 修正 | already（**原判 gap 已撤销**：delta-sync 的 P0-1 在登记后已修） |
| 记忆三层归位 | 仅 Gemini | 项目共享 / 项目私有 / 全局偏好 | 两级（projects / global）+ 会话用 `session_search` | 不采纳（两级够用，三层增加加载语义） |
| 方法论式 Memory Bank | 仅 Cline | 一组结构化 md + 手工检查点 | `SkillRegistry` + `/lessons` 写回 `CLAUDE.md` 生成块 | 部分等价 |
| 失效可审计 | — | 多数产品直接覆盖写 | invalidate-don't-delete + 取代链 + `revivedFrom` | **daluo 更强** |

## 3. 差距清单（只列可执行项）

> 初版列的 G-1 经独立核查后**撤销**（等价物已存在，不是缺口）；保留编号以免与 TODO 的既有引用错位。

### G-1 ~~压缩后「什么活、什么死」没有对外说法~~（**已撤销**，2026-11-03 独立核查）
- 撤销理由：`spec/compaction.md` 演进「压缩后重注的**显式清单**」（2026-09-21）已逐项覆盖本条目点名的
  系统提示 / 规则文件 / 自动记忆 / plan / 最近文件，且 `compaction.test.ts` 有覆盖重注的判据（该文件 24 passed）。
  原判定只看了 `foldedNote`，漏了 spec 层清单 ⇒ 不是缺口。若要再进模型提示词属增强，不是本表 gap。

### G-2 `ruleSummary` 没有主题级检索线索（P1，工作量 M，行为变更）
- 现象：`ruleSummary` 把全部折叠消息拼成一段后**整体截到 800 字**（`RULE_SUMMARY_MAX_CHARS = 800`，
  取头 399 + `…` + 尾 399），不是「头 800 + 尾 800」。关键信息落在中段时会被截掉；2026-11-03 演示已复现
  （首轮前 700 字铺垫、暗号在末尾 ⇒ 压缩后投影不含暗号）。
- 落点：`packages/core/src/session/compaction.ts` 的 `ruleSummary`；`spec/compaction.md` 演进节。
- 判据：新增用例——关键信息位于第 2/3 条消息中段时，摘要仍包含可检索线索（名词/路径级，不是原句）；
  既有 `compaction.test.ts` 文本断言全绿。
- 风险：摘要变长会吃保留窗口 token 预算；需先定「线索长度上限」，否则是拿 budget 换召回率。

### G-3 压缩阈值作用域（P2，S）
- Codex 的 `total` / `body_after_prefix` 针对的是「反复压缩时阈值抖动」。本仓目前无此概念。
- 触发条件：真出现「压完立刻又超阈值」的实测，再引入；否则只是多一个旋钮。

### G-4 比例阈值（P2，S）
- Gemini 用模型窗口的百分比（默认 0.5）而非绝对 token。本仓接多模型时，绝对阈值需要按模型改；
  比例阈值可自动适配。触发条件：接入 ≥3 个窗口差异显著的 provider。

## 4. 复现（长上下文演示）

```
npx vitest run packages/core/test/session/long-context-demo.test.ts
```

输出（2026-11-03 实测，1 passed / exit 0，独立验证者 verified）：
压缩前 120 条含暗号 → `compactSession({keepMessages: 10})` 后 11 条、暗号不在 → 摘要带
`〔压缩边界〕本次折叠了 110 条消息` → `session_search` 命中 `demo-session.jsonl#2` 原文。

**2026-11-12 复跑：读数变了，判据也随之改（原断言过期，不是产品退化）**——摘要已改成
**抽取式**（`〔前文摘要〕` 里直接带着第一轮那句原话，`暗号在上下文` 仍为 `true`），所以
「压缩必丢原话」不再成立、也不再当契约。演示现在只断言两条**实现无关**的：上下文确实收敛
（120 → 11 条）+ 原文仍能按关键词从会话日志捞回（`session_search` 命中）。抽象式摘要（靠
检索补原文）与抽取式（直接带原句）都合法，把「暗号不在」写成断言等于钉死其中一种。
