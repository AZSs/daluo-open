# 系统提示词设计（对齐上游实读）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。本 spec 记录提示词的结构决策与「为什么这么写」，依据是 10 个参考项目的**实读原文**（claudecode / codex / dsh / sirius / sirius-base / Tianshu / opencode / pi / wave-agent / spica），非推测。

## 规模定位（实读实测）

| 项目 | 主提示字符 | 结构 |
|---|---|---|
| codex | 6,647–24,204 | 5 份模型 md + 40+ context fragment |
| Tianshu | 14,190 | XML 标签 + 命名 rule |
| claudecode | ~11,500 | 7 静态节 + 缓存边界 + 13 动态节 |
| opencode | 7,390–15,372 | 8 份厂商分档 `.txt` |
| wave-agent | ~6,500 | 7 常量拼接 |
| sirius | 6,152 | `#` 7 节 |
| dsh | 4,692 | 33 section 注册点（工具引导 ~3,800） |
| sirius-base | ~3,300 | section 注册表 |
| pi | 1,369 | 工具自带 guideline 聚合 |
| **daluo** | **1,978**（完整装配 3,667） | 12 模块 |

> 改造前 daluo 是 **1,051**（倒数第一，仅大于 spica 的 877——而 spica 是网文写作工具，域不同）。

## 关键决策

### 1. 补「如实报告」+「安全与谨慎」（P0）

daluo 此前**完全没有**这两块，而上游普遍有：

| 约束 | 上游出处 | daluo 现在 |
|---|---|---|
| 如实报告（never claim "all tests pass" when output shows failures） | claudecode / wave | ✅ 写入 CORE_SYSTEM |
| 破坏性操作需确认（rm -rf / git reset --hard / force push / 改 CI） | claudecode / wave / Tianshu `<security>` | ✅ 写入 CORE_SYSTEM |
| **一次授权 ≠ 所有上下文授权** | claudecode | ✅ 写入 CORE_SYSTEM |
| 不用破坏性动作抄近路（--no-verify 绕过检查） | claudecode | ✅ 写入 CORE_SYSTEM |

> 「一次授权不等于所有上下文授权」是 claudecode 原文（`A user approving an action once does NOT mean that they approve it in all contexts`）——daluo 此前在 policy 层有 profile/ask，但**提示词层无对应表述**，模型不知道这条原则。

### 2. 环境信息节（P1）

对齐 claudecode `# Environment` / opencode `<env>` 7 字段：模型 / 工作目录 / 是否 git 仓库 / 平台。

**为什么放静态 system 而非动态 context 块**：这几项在**会话内不变**（cwd/platform/model/是否 git），放进 system 不破坏前缀字节稳定。

**date 仍走动态块**——它随天变（跨午夜续跑），进 system 会破坏前缀稳定。

> dsh **刻意不做**这一节（`.agents/notes` 明确列 out of scope），claudecode/opencode/wave 都做——daluo 取多数派。

### 3. 工具偏好按**在场条件**渲染（P2）

**改造前**：单一静态模块「定位文件用 glob、搜代码内容用 grep…」——**即使某工具没装配也会说**。

**改造后**：`renderToolPreference(hasTool)` 按工具名逐一判断，不在场的不提；一个工具都没有则整节不出现。

上游依据：
- **dsh**：11 个工具引导 section，每个带 `ctx.tools.get(name, scope) === undefined ? '' : '...'`
- **pi**：纪律下沉到各工具文件（`read.ts:214` 自带 `promptGuidelines`）

**实测效果**（真 LLM 同一任务）：

| | 改造前 | 改造后 |
|---|---|---|
| bash 调用 | 24 次（21 次 shell 裸干） | **0 次** |
| grep 工具 | 5 次 | 1 次 |
| 总工具调用 | **54** | **1** |

> 改造前的 54 次调用是为审一个文件——模型全程用 `bash grep` 而非 `grep` 工具，尽管提示词明确禁止。改造后一次到位。

### 5. 工具描述的定位与「跨调用习惯」的出口

**实读结论：三家走三条路**

| | 做法 | read 描述 | bash 描述 |
|---|---|---|---|
| claudecode | 全塞进 `prompt()`（语义 + 跨调用习惯 + git 流程 + sandbox 策略） | 1,215 | **~10,100** |
| dsh | **按所有权规则拆分**：`description` 放逐调用语义 + 独立 `section` 放跨调用习惯 | 58 + 175 section | 1,206 + 120 section |
| codex | 描述近乎为零（82/108），prose 全推到系统提示 `.md` | — | 82 |
| **daluo** | 描述精简（~1,000 合计），跨调用习惯放系统提示 | 155 | 70 |

**daluo 与 codex 同路**（描述精简 + prose 集中），**不是缺陷**——codex 的核心工具描述合计仅 ~550 字符，比 daluo 还短。

**但有一个真实缺口**：dsh 的编辑规则分两处放（description 说"这是什么调用"，section 说"跨调用怎么做"）。daluo **只有 description 这一处出口**，且部分规则只存在于实现里（模型看不到）：

| 规则 | daluo 实现处 | 此前模型可见？ |
|---|---|---|
| edit `old_string` 不唯一 → ambiguous | `edit-core.ts:32` | ❌ |
| edit `not found` → 文件可能已变 | `edit-core.ts:29` | ❌ |
| edit `old===new` → 拒 | `edit-core.ts:25` | ❌ |
| multiedit 顺序应用 + 全量校验后写 | `multiedit.ts:66-76` | ❌ |

**落地**：这几条补进 `FILE_GATE_SYSTEM`（已有机制，不新增 section 层）。约 300 字符。

> 改动过程中**发现并修正了一处我自己写错的描述**：起初按 dsh/pi 的语义写成「multiedit 各条相对**原始文件**匹配」，实读 `multiedit.ts:67` 发现 daluo 是**顺序依次应用**（后一条看到前一条的结果）。以实现为准改写——教训：写提示词也必须核对实现，不能照抄上游语义。

**不抄 claudecode 的 10,100 字符 bash 描述**：那里面塞了 git 工作流、sandbox 策略——与 daluo「系统提示集中」的架构冲突，且这些内容 daluo 已分别放在 policy 层与 `RESULT_BUDGET_SYSTEM`。

### 4. 代码纪律补充（P3）

| 约束 | 上游出处 |
|---|---|
| 改前先读（do not propose changes to code you haven't read） | codex / claudecode / sirius |
| 不加超范围改动（Don't add features beyond what was asked） | claudecode / sirius / codex |
| 注释保持克制（DO NOT ADD ***ANY*** COMMENTS unless asked） | opencode / codex |

## 与上游的取舍（明确不做）

| 上游做法 | daluo | 理由 |
|---|---|---|
| 按模型族校准（Tianshu `MODEL_CALIBRATIONS`） | 不做 | daluo 是模型无关的 agent；绑定单一模型族与定位冲突（**留待有多模型实测证据再议**） |
| 按厂商分档 prompt（opencode 8 份 `.txt`） | 不做 | 同上 |
| 子代理 prompt 字节级裁剪（Tianshu `static-subagent.ts`） | 不做 | daluo 子代理复用同一 prompt（`enableSubagent` 控制工具面） |
| 注意力过滤（Tianshu `attention-filter.ts`） | 不做 | 属产品壳，当前排低 |
| XML 标签分节（Tianshu） | 不做 | daluo 用自然语言 + 列表；无证据表明 XML 更优 |
| prompt 外置到配置（spica `sirius.json`） | 不做 | 集中单文件的好处 dsh 踩过坑（YAML 里两份在漂移） |

## 做对的地方（勿改）

1. **身份在最前**——dsh 踩过「persona 渲染在工具引导之后」的坑（`2026-07-05` note），daluo 顺序正确
2. **动态内容走 user 侧**——与 claudecode/dsh/sirius-base 一致（只有 opencode/sirius 走 system）
3. **中文无忧**——Tianshu 用 14,190 中文字符，证明中文 prompt 完全可行
4. **单文件集中**——避免 dsh 的「工具引导分散在 YAML、两份漂移」

## Testing 判据

`test/agent/prompt.test.ts`（26 例）：新增 6 例锁死本次补强——
- 如实报告（含「绝不」「未验证」）
- 安全与谨慎（可逆性 / rm -rf / git reset --hard / 一次授权）
- 代码纪律（改前先读 / 不加超范围 / 注释克制）
- 环境节按传入渲染（未传则不出现）
- 工具偏好按在场工具渲染（不在场的不提）
- 一个工具都没有 → 整节不出现

> 顺带修正一处**脆测试**：token 自校准原断言写死 `> 0.25`，依赖 system prompt 长度——提示词增补后失效（0.2472）。改为「EMA 被更新 + 仍在合理量级（0.2~0.3）」，不写死绝对值。
