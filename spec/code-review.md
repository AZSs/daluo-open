# 内置评审闭环（code-review）

> 状态：**设计（2026-12-02）**。
> 一个完整能力：内置 `code-review` 技能给出**结构化发现**，三端都把它呈现出来，`--fix` / `--comment`
> 由钩子按参数与托管方拼段落。依赖 `spec/builtin-skills.md`（内置来源）与 `spec/skill-hooks.md`（钩子）。

## 要解决什么

评审的价值在**可核对的发现**，不是一段「看起来很有道理」的散文。缺三块就成不了闭环：

1. **结构化输出**：发现必须是 `{severity,file,line,title,detail}` 的数组，能被呈现层消费，而不是让模型自由发挥；
2. **三端呈现**：CLI/TUI 与 Web 各有一套「工具结果长什么样」，发现要**逐条带文件:行号与严重度**，
   而不是一大坨文本；
3. **参数化**：`--fix`（先报告再改）、`--comment`（发回 PR/MR）、力度档（`low|medium|high|max`）
   与托管方（`gh`/`glab`）决定正文段落——这些由 `spec/skill-hooks.md` 的钩子拼。

## 用户故事

- 作为**提交前自查的人**，我要**评审结论按严重度逐条列出、每条带文件与行号**，以便**不用在散文里找「哪一行有问题」**。
- 作为**在 CI 里跑评审的人**，我要**`--comment` 能把结论发回 PR/MR、`--fix` 能先报告再改**，以便**评审结果落在合并流程里，而不是只在终端里出现一次**。
- 作为**在桌面端看结果的人**，我要**发现以卡片呈现、能按严重度扫一眼**，以便**快速判断这次改动能不能合**。

**独立测试**：`packages/core/test/agent/report-findings.test.ts`（工具与校验）、
`packages/core/test/skill/code-review-skill.test.ts`（正文与钩子）、`packages/web/test/findingsCard.test.ts`
（卡片渲染）、`packages/cli/test/tui-findings.test.ts`（TUI 呈现）。

## 验收场景

- AC-1：假设评审给出 3 条合法发现，当调用 `report_findings`，则工具以结构化 `data.findings` 返回这 3 条，且每条带 `severity` 与 `file`。
- AC-2：假设某条发现的 `severity` 不在 `critical|high|medium|low` 里，当调用工具，则**整批被拒**并回传合法取值，不静默丢弃坏条目。
- AC-3：假设某条发现缺 `file` 或 `title`，当调用工具，则整批被拒并点名缺的是哪一条的哪个字段。
- AC-4：假设传入空的 `findings` 数组，当调用工具，则被拒并提示「没有发现就不要调用」。
- AC-5：假设内置技能表已装载，当列出技能，则包含 `code-review`（来源 `bundled`），且正文含「只报能指明输入/状态/时序的问题」这条判据。
- AC-6：假设调用内置 `code-review` 时给了 `--fix`，当加载技能，则正文出现「先报告、再应用修复」段落；假设没给 `--fix`，则该段落不出现。
- AC-7：假设托管方是 GitLab，当加载技能，则发回评审的段落用 `glab`；假设是 GitHub 用 `gh`；假设是 `unknown`，则段落要求先确认平台、不瞎猜。
- AC-8：假设力度档写成 `ultra`，当加载技能，则正文最前出现点名告警并列出合法档位。
- AC-9：假设一轮评审的 `report_findings` 结果进入 TUI，当渲染该工具行，则正文每条形如 `[severity] 文件:行号 — 标题`，展开后可见 `detail`（TUI 画的就是工具结果文本，不另解析 `data`）。
- AC-10：假设同一结果进入 Web，当渲染消息，则出现发现卡片，每条带严重度徽标与 `文件:行号`。

## 机制

### 1. `report_findings` 工具

- 输入 `findings: Finding[]`，`Finding = { severity, file, line?, title, detail?, confidence? }`；
  `severity` 四档固定，`confidence` 可选 `high|medium`。
- 校验**全量前置**：任何一条不合法 ⇒ 整批拒绝（错误信息点名 `findings[i].字段` 与合法取值）。
  只报第一条坏项即可（模型据此重发），但**不许**「过滤掉坏的、返回好的」——那会把「3 条」变成 2 条还看着正常。
- 返回：`{ kind:'success', output: 人读摘要, data: { findings } }`。`data` 是呈现层的唯一输入（不给就退回文本）。
- 空数组拒绝：没有发现时**不该调用**工具（模型直接说「没发现问题」）。

### 2. 内置 `code-review` 正文

- 来源：Claude Code 2.1.332 的 `/code-review` 结构（Phase 0 收 diff → Phase 1 找候选 → Phase 2 反驳 →
  Phase 3 定严重度 → Phase 4 产出），移植时保留判据性内容，去掉对 CC 内部工具的引用。
- 正文只写「怎么评审」，**参数相关段落由钩子拼**（见 `spec/skill-hooks.md`）：
  `--fix` 的应用修复段、`--comment` 的发回 PR/MR 段（按托管方选 `gh`/`glab`）、力度档说明与非法档告警。
- `disable-model-invocation` 不设：提示词里说一句就能触发（产品承诺）。

### 3. 三端呈现

- **CLI/TUI**：工具**已经**把结果格式化成 `[severity] file:line — title` 行（`detail` 缩进跟随），
  TUI 的工具卡原样画这段文本并按既有规则折叠/展开——壳不解析 `data`，也不重排。
- **Web**：`Thread` 对 `report_findings` 的工具结果渲染发现卡片（严重度徽标 + `文件:行号` + 标题，
  卡头显示条数与最高严重度，默认展开）；卡片只在 `data.findings` 形状合法时出现，否则**回落纯文本**——
  校验失败的错误原文也必须可见（否则等于静默失败）。
- 两端都**不解析 `output` 文本**：`data` 缺失即回落纯文本，而不是用正则从散文里抠文件行号。

## 边界情况

- **`line` 缺失**：合法（结构性发现），渲染成 `文件 — 标题`，不写 `:undefined`。
- **`detail` 很长**：由工具结果的既有截断预算管（`maxResultSizeChars`），不在本 spec 另设阈值。
- **同一文件多条发现**：不合并、不排序（保持模型给出的顺序；呈现层按严重度排序是产品选择，见 TUI 测试）。
- **`--comment` 但没有任何发现**：不调用 `gh`/`glab`，直接结束——空的评审评论是噪音。
- **托管方 `unknown`**：钩子段落要求先确认平台，不默认 `gh` 或 `glab`。

## 非目标（明确排除）

- **评审结论的自动修复质量**：`--fix` 只负责把「应用修复」段落交给模型，修复本身由既有编辑工具与测试完成。
- **评审结果入库**：发现不写事件日志（它是工具结果，随会话日志自然保留）。
- **把 `gh`/`glab` 封装成工具**：发评论走模型的 bash 调用与既有权限判定，本 spec 不新增网络工具。
