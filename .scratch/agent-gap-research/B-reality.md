# 天枢（Tianshu Harness）技术主张核实报告

> 核实日期：2026-09-21（Asia/Shanghai）
> **主证据源**：本机源码副本 `/Users/zhangzhi/Documents/myproject/Tianshu-harness`
> （git HEAD `cfeaceaa0096011c23fbb263a102bfa1f47f24c4`，2026-09-06，`package.json` version `3.13.0`；`git status` 干净、0 个未跟踪文件 → 本地内容 == 公开仓内容）
> **辅助源**：GitHub REST API（经 `gh` 认证，避开未认证 60/h 限流）、npm registry、官网抓取、HN Algolia、搜索引擎
> **铁律**：只读，未修改任何代码。查不到即写「查不到」；官方声称与我亲眼所见分别标注。

---

## 0. 证据源清单

| 来源 | 内容 | 取得方式 |
|------|------|---------|
| 官网 4 页 + 首页/产品/FAQ/concepts/vision | 主张原文 | `curl -L https://tianshuharness.com/oss` 等 → `pandoc -t plain` |
| 本地源码 | 实现事实（主） | `git log` / `find` / `wc -l` / `grep` |
| GitHub API | star/fork/issue/贡献者/时间线 | `gh api repos/...` |
| npm registry | 版本/下载量/包体 | `npm view tianshu-tui` / `api.npmjs.org` |
| HN Algolia / DuckDuckGo / sov2ex | 第三方评价 | HTTP API |

### 从 4 个指定页面提取到的全部 GitHub URL（共 2 个仓库、1 个账号）

```
8 次  https://github.com/huiliyi37/Tianshu-harness
1 次  https://github.com/huiliyi37/dsh-tianshu-tui
组织：无。只有用户账号 https://github.com/huiliyi37（没有 GitHub Organization）
```

命令：`grep -ohE 'https?://github\.com/[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)?' *.html | sort | uniq -c`

---

## 1. 仓库真实规模与活跃度（客观数字）

### 1.1 `huiliyi37/Tianshu-harness`（开源主仓）

```bash
gh api repos/huiliyi37/Tianshu-harness
```

| 指标 | 数值 |
|------|------|
| stars | **808** |
| forks | 56 |
| watchers / subscribers | 808 / **1** |
| open issues | **54** |
| 主要语言 | TypeScript |
| 许可证 | Apache-2.0 |
| 仓体积 | 74,634 KB |
| created_at | 2026-06-09T13:40:47Z |
| pushed_at | 2026-09-20T23:53:11Z |
| 贡献者 | 10（带 anon）；有提交的 8 人 |

贡献者分布（`gh api repos/huiliyi37/Tianshu-harness/contributors`）：

```
huiliyi37      390 commits   <- 作者本人，占绝对多数
yeshilei-QWQ     7
zhengbiaofeng    6
HarriethWiKk     2
MikaTian-arch    1
jiangsx496       1
lei454577-web    1
yq04             1
```

公开仓提交节奏（本地 `git`）：

```bash
git rev-list --count HEAD            # 284
git log --oneline | grep -c sync     # 136
git log --oneline -- src | wc -l     # 140
git log --reverse --date=short --format='%ad %s' | head -1
# 2026-06-09 initial: open-source baseline of Tianshu terminal coding agent
```

- 公开仓 **284 个提交**，其中 **136 个提交信息字面含 `sync`**（如 `sync: v3.12.0 from dev repo`），只有 140 个提交触碰过 `src/`。
- 官网首页宣称「**6,576 commits · 117 天持续开发**」→ 那是**私有开发仓**的数字；公开仓查不到、也不是 284。

### 1.2 `huiliyi37/dsh-tianshu-tui`（TUI 插件）

| 指标 | 数值 |
|------|------|
| stars | 281 |
| forks | 12 |
| open issues | 0 |
| created_at | 2026-08-13 |
| pushed_at | 2026-09-19 |
| 贡献者 | 4 |

### 1.3 npm 发布物 `tianshu-tui`

```bash
npm view tianshu-tui version license dist.unpackedSize dist.fileCount
curl -s https://api.npmjs.org/downloads/point/last-week/tianshu-tui
```

| 指标 | 数值 |
|------|------|
| 最新版本 | **3.22.0** |
| 首次发布 | 2026-06-29T01:25:42.737Z |
| 最后修改 | 2026-09-19T03:12:09.725Z |
| 包体（解包） | 10,891,275 B（约 10.9 MB） |
| 文件数 | **253** |
| 周下载量（2026-09-13~19） | **1,190** |
| 累计下载（2026-08-01~09-21） | 10,762 |
| license | Apache-2.0 |

已发布版本序列（`npm view tianshu-tui versions`）：

```
3.5.1 3.6.0 3.7.0 3.8.0 3.9.0 3.11.1 3.11.2 3.12.0 3.14.0 3.15.0
3.16.0 3.16.1 3.17.0 3.18.0 3.18.1 3.19.0 3.20.0 3.21.1 3.22.0
```

注意：**没有 3.10.x，也没有 3.13.0** —— 与下面 2.1 节的「3.10–3.14 缓存不稳定」互相印证。

npm 包描述与官网口径不同：

> `Cognitive runtime (CVM) for coding agents - stable, evidence-gated delivery; prefix cache works with **all models (98-99% hit rate)**`

官网页与 `concepts` 文档把前缀缓存说成 **DeepSeek V4 专属适配**；npm 描述改成「all models / 98–99%」。两处口径不一致。

---

## 2. 逐条核实主张

### 主张 1：「前缀缓存长会话稳态命中 95–99%」

**【主张原文 + 出处】**

- 官网首页 `https://tianshuharness.com/`
  特性卡：「长会话低成本 —— 前缀缓存工程让上下文命中率稳定在 **95–99%**；命中与未命中价差至多 50×，长项目的输入成本可降约 97%。」
  数据条：`cache hit 95–99%`
- `README.md:310`
  「实战命中率：长会话稳态 95–99%。…真实工程会话的逐请求日志（**5 个会话、2,001 请求、6.45 亿 input tokens、账单从 ¥880 压到 ¥20**）与复算命令见 docs/reference/observability-harness.md。」
- `docs/reference/observability-harness.md`（234 行，`date: 2026-08-28`）：给出 5 个会话明细表（99.3%~99.6%）、主样本 15 个子会话逐段命中表、成本公式、`jq` 复算命令。

**【核实结果：机制证实；「95–99% 稳态」作为可独立复核的结论 —— 无法核实（数据集不在仓库内）；且最新版本被官方自己回退，该结论对 3.10–3.14 已明确不成立】**

**【证据】**

(a) 机制真实存在，代码可查（证实）：

- `src/cache/` 28 个文件 2,391 行；`src/compact/` 30 个文件 4,634 行。
- `src/cache/billed-hit-rate.ts:1-16` 注释诚实区分两种口径：`usage-aggregator.ts` 的 `hitRate` 只算 main 行，`computeBilledHitRate` 才算「实际账单」。
- `src/cache/__tests__/billed-hit-rate-regression.test.ts` 是**真实的回归门禁**，但 fixture 是**人工合成**的：`6 main rows @90% + 3 side-path rows @10% → billed 67.1%`，断言 gap > 15pp。它守的是「解析/聚合别悄悄漏掉 side-path」，**不是**长会话命中率基准。

(b) 有复现脚本，但规模与目标都不支撑「长会话 95–99%」（部分证实）：

- `scripts/verify-cache-hit-rate.ts`（227 行）真实可跑，需 `DEEPSEEK_API_KEY`，**只模拟 5 轮**对话，且脚本自己写的判定门槛是：
  `目标: >= 60% (合格) / >= 80% (良好) / >= 90% (优秀)`
  → 脚本目标阈值是 **90%**，不是 95–99%，也不是长会话。
- `scripts/verify-summary-cache-hit-rate.ts`（170 行）、`scripts/prefix-budget.ts`（129 行）、`scripts/audit-usage-ledgers.ts`、`scripts/analyze-compact-events.ts` 均真实存在。

(c) 声称的 2,001 请求原始数据集不在仓库里（关键缺口）：

```bash
find . -name 'cache-log*.jsonl' -o -name 'sensorium.jsonl' -o -name 'pheromones.json' | grep -v node_modules
# 输出：空
ls src/cache/__fixtures__/
# 输出：regression-session.cache-log.jsonl   <- 唯一落盘样本，且是合成 fixture
```

`observability-harness.md` 第四节自己写明数据落点是 **`~/.rivet/sessions/<slug>/<sessionId>/`**（用户本机目录），并声明「本文只引用遥测与计数字段…样本是快照」。该目录不在 git 跟踪范围（`.gitignore` 含 `.rivet/sessions/`、`.rivet/cache-log.jsonl`）。
→ 第三方**无法从公开仓复现这 5 个会话**；文中贴出的 2 行原始 JSON 与 `jq` 公式可复用，但不能验证 644.8M tokens / ¥19.96 的聚合结论。

(d) 官方自己宣告回退 —— 最硬的反证：

`latest.json`（`version: 3.15.0`，`pub_date: 2026-09-06`）原文：

> 「v3.15.0（稳定基线版）——**回退到 v3.9.0 基线**接管更新链：**3.10–3.14 前缀缓存不稳定（命中率下降/反复碎裂）**叠加滚动跟随与写工具挂起问题，本版回到实测稳定的 3.9 行为基线（**仅版本号推进，无代码改动**）。已知取舍：无 3.10+ 的修复…根因修复验证通过后将在后续版本重新带回。」

配套证据：`git log` 首行即 `latest.json v3.15.0 四平台`；提交 `13afb99d` 明写「**稳定基线回退版**」；npm 版本序列缺 3.10.x 与 3.13.0。
→ 至少在 **2026-09-06**，作者认为 3.10–3.14 的缓存工程**是坏的**。这与官网上同时展示的「95–99% 稳态 + v3.21.1」并存，属于**宣传口径与实际版本状态脱节**。

(e) 碎裂原因官方有明确定位（证实，说明问题被理解）：

`docs/guides/troubleshooting.md:110` 列出四种前缀碎裂原因：① 切模型 `/model`；② 切星域 `/domain`；③ 改工具集（preset/MCP 增减）；④ 压缩边界。README「禅模式」节另述晋升瞬间 `tools` 字段跳变导致「命中率砸低，下一轮立即回到 99% 稳态」。

(f) 「56% 崩溃 → 99.6% 稳态」的四轮迭代故事，其出处文档不存在于仓库：

`CHANGELOG.md:212-219` 与 `docs/INDEX.md:726` 引用 `docs/analysis/2026-06-02-cache-optimization-journey.md`，但：

```bash
ls -d docs/analysis
# ls: docs/analysis: No such file or directory
```

→ 该「优化实录」在公开仓中**查不到**。

---

### 主张 2：「16 星域认知姿态」

**【主张原文 + 出处】**

- 官网首页 `https://tianshuharness.com/`
  「**16 星域工作姿态** —— 审查、交付、探索、精简……每种星域对应一种真实的工作方式（**不同的提示词、工具范围与决策阈值**），按任务阶段一键切换。」「16 星域 · 16 种工作姿态」
- `docs/concepts`、`docs/reference/observability-harness.md`
  「星域 = 一套可切换的**认知纪律**，不是角色扮演皮肤。16 个内置域各是一种工程方法论的封装，进入某个域后有三样东西真实改变：**系统提示词**、**工具白名单**（worker 工具与域 `toolWhitelist` 求交集，太一域内置 16 件最小工具档）、**决策阈值**（`courageThreshold`…破军 0.25 最敢闯、太一 0.95 最审慎、瑶光 0.7 要证据）。」

**【核实结果：证实（16 个域真实存在且真实接线）。但「工具白名单」这一项 —— 证伪：16 个域的 whitelist 完全相同】**

**【证据】**

(a) 16 个域，精确可数（证实）。`src/agent/star-domain-data.ts:21`：

```ts
export type StarDomainId = 'tianshu' | 'pojun' | 'tianfu' | 'tianliang' | 'tianquan'
  | 'tianji' | 'tianxuan' | 'fu' | 'wenqu' | 'kaiyang' | 'yaoguang' | 'huagai'
  | 'qiming' | 'changgeng' | 'qisha' | 'taiyi'
```

数出来**正好 16 个**。每个域是结构化对象（同文件 787 行），字段含 `volatileBlock`（该方法论的系统提示词）、`courageThreshold`、`decisionStyle`、`keywords`、`toolWhitelist`、`systemPromptSuffix`、`uiPersona`、`motto`、`alias`、`plain`、`tagline`。

(b) 决策阈值真实且逐域不同（证实）。`courageThreshold` 实测值：

| 域 | 阈值 | 域 | 阈值 |
|----|------|----|------|
| pojun 破军 | **0.25** | wenqu 文曲 | 0.45 |
| tianxuan 天璇 | 0.35 | qiming 启明 | 0.40 |
| tianji 天机 | 0.50 | fu 辅 | 0.50 |
| changgeng 长庚 | 0.50 | tianfu 天府 | 0.55 |
| kaiyang 开阳 | 0.55 | tianshu 天枢 | 0.60 |
| huagai 华盖 | 0.60 | tianliang 天梁 | 0.65 |
| yaoguang 瑶光 | **0.70** | tianquan 天权 | 0.80 |
| qisha 七杀 | 0.80 | taiyi 太一 | **0.95** |

与文档举的「破军 0.25 / 太一 0.95 / 瑶光 0.7」**完全对得上**。

(c) 接线真实（证实）：

- `/domain` 斜杠命令：`src/tui/slash-commands.ts:1585`、`:4188`（真实注册）
- 会话内换域：`src/main.ts:1480`、`:1511` → `setSessionDomain({ id, name, volatileBlock, motto, courageThreshold })`
- 注入冻结前缀：`src/agent/loop.ts:1219-1221`
- 阈值被勇气钩子消费：`src/agent/create-runtime-hooks.ts:350`；`src/agent/loop-factory.ts:676` `getCourageThreshold: () => self.sessionDomain?.courageThreshold ?? 0.5`
- 测试覆盖：`src/agent/__tests__/star-domain.test.ts`、`domain-tiers.test.ts`

(d) 「工具白名单也切换」—— 证伪。对 16 个域的 `toolWhitelist` 数组做集合比对：

```
tianshu only: []        # 与 taiyi 的差集为空
taiyi only: []          # 反向差集也为空
distinct whitelists: 2  # 逐形态比对下仅 2 种字符串形态，内容集合恒等
```

16 个域全部声明**同一份 45 个工具**的白名单。唯一例外是太一域多一个 `toolPreset: 'taiyi'` 字段（`src/tools/tool-preset.ts:19` 定义为「16 个，评测档…太一星域最小工具集」），运行时把工具面收窄到 16 件。
→ **「系统提示词 + 决策阈值」两样真实切换；「工具白名单」对除太一外的 15 个域是空差异**。文档「三样东西真实切换」的表述与代码不符（至少对 15/16 个域成立）。

(e) 命名易混提示：`src/constellation/`（9 文件 1,179 行）**不是** 16 星域实现，它是 `Project Constellation`（项目工程编年史：milestone / architecture shift / agent mark，落盘 `.rivet/constellation.json`，见 `src/constellation/schema.ts:4-12`）。查证时容易误判，特此标注。星域的真实实现位于 `src/agent/star-domain-data.ts`、`star-domain.ts`、`domain-tiers.ts`、`domain-voice.ts`（合计 1,277 行）。

---

### 主张 3：「认知虚拟机 CVM 在运行时拦截模型的结构性退化」

**【主张原文 + 出处】**

- 官网 `https://tianshuharness.com/docs/ecosystem-repos`（what-is-tianshu 页）
  「认知虚拟机（Cognitive VM，CVM）是天枢的核心架构：**72 个运行时 hook 横跨 5 大阶段**，在模型输出与真实动作之间加一层可观测、可纠偏的认知运行时。」
- 官网首页
  「天枢的思路是在模型外面加一层运行时（认知虚拟机 CVM），**在每轮交互中实时检测并拦截这些行为模式**——不换模型、不动权重。」
- `docs/reference/observability-harness.md:20`
  「CVM 是什么。认知虚拟机：运行时的一层拦截器，横跨 5 个生命周期阶段、**按需装配 60+ hook 模块**。」
- `docs/CVM运行时对Agent模型的实证影响.md:264`
  「Layer 4: RuntimeHookPipeline（**19 hooks**）→ trap-and-emulate，拦截退化行为」

**【核实结果：证实（骨架真实：5 阶段 + 71 个 hook 工厂确有代码）。但「拦截」的默认强度需澄清：CVM 向量层默认在 shadow 模式（只观测、不动作）】**

**【证据】**

(a) 5 大阶段 —— 精确证实。`src/agent/runtime-hooks.ts:8`：

```ts
export type RuntimeHookPhase = 'preTurn' | 'afterPerception' | 'postTool' | 'postTurn' | 'postSession'
```

数出来**正好 5 个**，与文档一致。

(b) hook 数量 —— 大体证实（71 vs 宣称 72）：

```bash
ls src/agent/hooks/*.ts | grep -v __tests__ | wc -l   # 75 个模块文件
```

对装配函数 `src/agent/create-runtime-hooks.ts:340 createDefaultRuntimeHooks()` 的函数体做工厂调用计数：

```
factory call occurrences in function body: 71
unique factories: 71
hooks.push calls: 64
conditional spreads: 4     # 条件装配
```

→ **71 个不同 hook 工厂**在装配函数中被实例化，量级与「72 个 hook」吻合（差 1，可能是文档口径含某个条件分支）。
但**仓库内部三处自相矛盾**：`72`（官网 / what-is-tianshu）、`60+`（`observability-harness.md:20`）、`19`（`docs/CVM运行时对Agent模型的实证影响.md:264`）。至少 `19 hooks` 这一处与代码明显不符。

(c) 拦截规则可枚举、确定性。README 所说的「结构性退化」在代码里对应一组具名判据：

| 退化模式 | 判据实现 | 位置 |
|---------|---------|------|
| 被质疑就认错（谄媚） | `sycophancy-trap.ts` | 见主张 4 |
| 原地转圈（doom loop） | `doomLoopLevel: 'none'｜'warn'｜'blocked'` | `src/agent/strong-expert.ts:178,224`；`src/agent/loop.ts:1867` |
| 验证债务 | `EvidenceTracker.hasVerificationDebt()` | `src/agent/evidence.ts:184` |
| 因果坍缩/重复 | `convergence-detector`、`dead-end-detector.ts`、`reasoning-spiral-hook.ts` | `src/agent/hooks/` |
| 视角锁定 | `perspective-locked`（CV2 阈值，注释自承「仅 shadow 运行，初值为工程判断」） | `src/agent/hooks/cognitive-capsule-router.ts:670` |
| 盲写 / 正则误用 | `edit-failure-recovery-hook.ts`（连续 3 次 not found 强制 read_file） | CHANGELOG v2.17.3 有实录 |

(d) 关键澄清：CVM 向量层默认模式是 shadow（只出遥测、不拦）。`src/agent/hooks/cognitive-capsule-router.ts:594-600`：

```ts
/** RIVET_CVM_VECTOR 闸门解析：'0'/'off' 关闭，'active' 开放主动送达，缺省 shadow。 */
export function cvmVectorMode(env: NodeJS.ProcessEnv = process.env): CvmVectorMode {
  const raw = env.RIVET_CVM_VECTOR
  if (raw === 'off' || raw === '0') return 'off'
  if (raw === 'active') return 'active'
  return 'shadow'
}
```

同文件 `:581` 注释：「`off/shadow/active` 闸门：**shadow 只产出 decision（telemetry），绝不**〔动作〕」。
`docs/reference/observability-harness.md` 自己贴出的样本遥测行也印证：

```json
{"kind":"cvm-vector-decision","turn":24,"mode":"shadow","classification":"verification-debt","ruleId":"CV1",...}
```

→ 该被当作「CVM 拦截台账」展示的记录，`mode` 是 **shadow**，即**记录而未拦截**。文档把它计入「**84 次认知拦截**」，把「决策记录」等同于「拦截」，属**话术放大**。
同类默认 shadow 的子系统还有：`src/agent/control-plane-adapters.ts:36`、`src/agent/hooks/problem-attack-hook.ts:39`、`src/agent/bandit-promotion.ts:76-78`（bandit 系列默认 shadow，见 `src/config/default.ts:169-172`）。

(e) 但也存在真实的硬拦截（不全是 shadow）：见主张 4 的 `deliver_task` 交付门禁（返回 `isError: true` 硬失败）。

---

### 主张 4：「拦住模型『被质疑就认错、没验证就说完成』」

**【主张原文 + 出处】**

- 官网首页
  「它还能拦住 AI 从训练里带来的坏习惯——**被质疑就认错、原地转圈、没验证就说「已完成」**——让同一个模型像可靠的同事一样工作。」
- 官网 `https://tianshuharness.com/docs/open-source-ecosystem`（product 页）
  「实时识别并拦截「被质疑就认错、原地转圈、没验证就说完成」这类训练带来的行为模式」

**【核实结果：证实（两个方向都有真实实现，且实现方式比宣传更克制、更诚实）】**

**【证据】**

(a) 「被质疑就认错」→ `src/agent/sycophancy-trap.ts`（80 行，完整可读）：

```ts
const WINDOW_SIZE = 5
const CONSECUTIVE_THRESHOLD = 3
// 触发条件：连续 3+ 轮 agree + confidence 单调递减
const allAgreed = recent.every(t => t.agreedWithUser)
const monotonicallyDecreasing = confidences.every((c, i) => i === 0 || c < confidences[i - 1]!)
```

触发后的动作（`buildChallengeHint()`）是**注入一句温和提示**，而非硬拦：

> 「你最近几轮没有验证就推进了改动，且你对当前方向的信心在下降。是否需要先读取相关文件确认？**如果你的判断有依据，保持立场即可。**」

模块头注释（`:11-20`）自承设计边界，值得原文引用：

> 「不指控『你在讨好』——指控会导致为了质疑而质疑 / 不指令『去质疑用户』——用户的指令可能完全正确 / 只提醒『你最近没有验证就推进了』」

→ **代码在「拦截」这个词上比文案保守**：不阻断，只在认知投影里投一句提示。诚实，但与「拦住」的字面含义有落差。

升级路径：`src/agent/hooks/courage-hook.ts:98-99` 在谄媚陷阱触发时进入「宪法级」注入，绕过冷却、强制注入义务性指令。该 hook 由 `isStarSoulEnabled()` 门控，`src/agent/star-soul-gate.ts:16-19` 默认返回 `true`（未设环境变量即启用）。
测试：`src/agent/__tests__/sycophancy-trap.test.ts`（含「confidence 稳定/上升时不触发」的反例用例）。

(b) 「没验证就说完成」→ 交付门禁，这是真正的硬拦截。

判据：`src/agent/delivery-gate.ts` 的 `buildDeliveryGate(state)` 产出 `canClaimComplete`：

```ts
// 有改动但无验证证据
return { status: 'unverified', severity: 'warn', canClaimComplete: false,
         blockingReason: 'Files were modified without passing verification evidence.',
         nextAction: 'Run relevant targeted tests, typecheck, or build before claiming completion.' }
```

执行：`src/agent/deliver-task.ts:905`

```ts
lines.push('', 'Cannot commit: delivery gate is RED.')
...
return { content: lines.join('\n'), isError: true }   // <- 工具调用硬失败，模型拿不到"已交付"
```

同文件另有多道并列硬门：`Cannot commit: evidence firewall`（`:870`，引用未独立核验的 scout/delegate 断言）、`Cannot commit: redundancy obligations not met`（`:890`）、`Cannot commit: impacted tests were never covered`（`:938`）。
逃生口：`params.input.force === true`（`:864`、`:935`），但**证据防火墙明确声明 force 不豁免**（`:871` 注释「force 不豁免：这是当前交付的证据义务，不是预存量失败」）。
验证债务单一判据：`src/agent/evidence.ts:184 hasVerificationDebt()`，被 `loop.ts:2725` 注明为「W3 单一口径」。

→ 这一条**证实**，且是整套「CVM」里少见的**默认不可绕过的硬机制**。

(c) 「原地转圈」：`doomLoopLevel` 三级（`none/warn/blocked`）真实存在并被 UI 消费（`src/tui/cockpit/state.ts:43-45`、`src/tui/format/cockpit.ts:54`），`src/agent/recovery-trigger.ts:147` 在 `blocked` 时触发恢复。**证实**。

---

### 主张 5：「开源」

**【主张原文 + 出处】**

- 官网首页
  「天枢 Tianshu Harness 是**开源**的 AI 编程智能体…终端 CLI、桌面端与编辑器插件共享同一内核，**Apache-2.0 开源**。」数据条：`license Apache-2.0`
- `README.md` / `LICENSE`（10,725 字节 Apache-2.0 全文）

**【核实结果：证实 —— 开的是真核心（不是 README 壳）；但公开仓是私有开发仓的「定期同步镜像」，且公开文档大量缺失】**

**【证据】**

(a) 不是壳，是真核心（最关键的一条，结论正面）：

```
src/ 合计      2479 个 .ts 文件 / 522,157 行
  非测试部分    1095 个文件 / 260,996 行
  测试部分      1384 个文件 / 261,161 行   （其中 *.test.ts 1376 个）
```

目录级行数（`find <dir> -name '*.ts' -exec cat {} + | wc -l`）：

| 模块 | 文件 | 行数 | 职责（据代码/文档） |
|------|------|------|------|
| `agent/` | 1019 | 220,175 | 主循环、CVM hook 装配、交付门禁、星域、证据 |
| `tui/` | 387 | 81,785 | 终端渲染引擎、斜杠命令、主题、cockpit |
| `tools/` | 332 | 69,532 | 工具实现与四档 preset、输出过滤 |
| `server/` | 129 | 39,627 | 会话管理、桌面端 sidecar、路由 |
| `api/` | 74 | 15,073 | 流式 API 客户端、多提供商路由 |
| `config/` | 53 | 13,812 | 配置 schema / manager / watcher |
| `prompt/` | 57 | 12,765 | 提示词引擎（冻结前缀 / 增量附录） |
| `context/` | 71 | 12,171 | 认知账本、压力监控、信息素 |
| `repo/` | 39 | 7,560 | 仓库索引 / 图谱 |
| `memory/` | 37 | 5,638 | 自适应记忆 |
| `compact/` | 30 | 4,634 | 上下文压缩 |
| `lsp/` | 16 | 2,857 | LSP 诊断 |
| `mcp/` | 21 | 2,717 | MCP 集成 |
| `plugins/` | 11 | 2,573 | 插件系统 |
| `skills/` | 5 | 2,529 | 技能 |
| `cache/` | 28 | 2,391 | 前缀缓存（账本/建议/回归门禁） |
| `plan/` | 7 | 1,933 | 计划 |
| `benchmark/` | 14 | 1,669 | 评测执行器 / 报告 |
| `search/` | 13 | 1,616 | 语义检索 |
| `artifact/` | 5 | 1,257 | 产物 |
| `bootstrap/` | 7 | 1,186 | 项目模板 |
| `constellation/` | 9 | 1,179 | 项目编年史（≠ 16 星域） |
| `auth/` | 17 | 1,072 | 认证 / 密钥 |
| `utils/` | 12 | 1,048 | 工具函数 |
| `workflows/` | 2 | 993 | 工作流 |
| `platform/` | 8 | 856 | 平台适配 |
| `diagnostics/` | 4 | 795 | 诊断 |
| `cli/` | 7 | 776 | CLI 入口 |
| `workers/` | 4 | 573 | 子代理 worker |
| `hooks/` | 4 | 484 | 用户 hook 注册表 |
| `model/` | 6 | 366 | 模型元数据 |
| `commands/` | 1 | 68 | 命令 |
| **`failures/`** | **2** | **67** | 注意：见 3.3 节，非「失败案例库」 |
| `docs/` | 2 | 47 | 文档工具 |

另有仓内非 `src` 资产：`vscode-extension/`、`website/`、`plugins/`、`prompts/`、`runtime-assets/`、`completions/`、`benchmark/`、`scripts/`（60+ 脚本）。
→ **这不是「只有 README/文档」的壳**。核心运行时、TUI、工具层、门禁逻辑都在公开仓。

(b) 但公开仓是私有仓的同步镜像（限制条件）：

```bash
git rev-list --count HEAD            # 284
git log --oneline | grep -c sync     # 136   <- 提交信息字面含 "sync"
git log --oneline -- src | wc -l     # 140
```

提交信息实例：`sync: v3.12.0 from dev repo——README 禅模式章节 + 轮询风暴熔断…`、`sync: from dev repo`、`revert: latest.json 恢复 3.11.1——上次 sync 误以开发仓根 3.9.0 旧副本覆盖`。
官网宣称的 `6,576 commits · 117 天` 属于私有仓，公开仓不可见。

(c) 公开文档是内部文档树的子集，缺口极大：

```bash
# docs/INDEX.md 中链接 .md 文件 1036 个，缺失 920 个（缺失率 88.8%）
git ls-files docs | wc -l    # 161 （公开仓实际跟踪的 docs 文件数）
```

缺失示例：`docs/analysis/2026-06-02-cache-optimization-journey.md`（缓存优化实录，被 CHANGELOG 与 INDEX 引用）、`docs/superpowers/plans/*`（大量设计计划）、`docs/tasks/*`。
→ **被引用、但公开仓里读不到**：关键的「优化实录 / A-B 实验数据 / 复盘」类文档基本都在缺失之列。

(d) npm 发布物 ≠ 源码树：`dist.fileCount = 253`、`unpackedSize = 10.9 MB`，是构建后的 bundle，`src/` 不在包内。想读源码只能走 GitHub。

(e) `.gitignore` 中值得注意的排除项：`.github/workflows/`（但 `ci.yml` 已被跟踪，故仍生效）、`docs/sessions/`、`.superpowers/`、`.rivet/knowledge/`（注释自承「公开仓：禁止 knowledge 回灌」）、`docs/research/*.md`、`failure-samples/**/transcript.raw.jsonl`、`scripts/swebench-*.sh`（注释：「不发布；sync 脚本只同步指定目录，天然不进公开仓」）。

---

### 主张 6：「与 Claude Code / Codex 等的对比评测」

**【主张原文 + 出处】**

- 任务给定的表述是「**比任何 agent 都强，吊打其他产品**」。
- **我在指定的 4 个页面 + 首页 + product + faq + concepts + vision-guide 中，查不到这句话。**

```bash
grep -rn "吊打\|比其他\|超越\|最强\|领先\|唯一\|行业第一\|state-of-the-art\|SOTA\|10x" *.txt
# 全部 0 命中
```

官网唯一带对比性质的表述是 A/B（同模型自身对照，非跨产品）与一句产品对照文案「聊天式工具 vs 天枢」。

**【核实结果：跨产品对比评测 —— 查不到；A/B 自身对照 —— 声称存在但数据源无法在仓库中核实】**

**【证据】**

(a) 跨产品对比：查不到任何公开数据 / 方法 / 脚本。

- `README.md` 中 Claude / Codex 只作为**模型提供商**出现：`:251`（其他提供商用法相同）、`:714`（Codex OAuth PKCE 配置表）、`:723`（`rivet config setup codex`）。
- `https://tianshuharness.com/docs/claude-code` 明确撇清：「本页讲的是天枢如何配合 Claude 完成代码任务，**不是独立的 Claude Code 集成**」「天枢**不会**直接替你接管 Claude Code，而是通过模型路由把 Claude 用在最适合的代码任务上」。
- 全仓无「Tianshu vs Claude Code / vs Codex」的评测脚本、结果文件或数据集。

(b) A/B 自身对照：声称已执行，但数据源在仓库中不存在。

官网首页数据条 + `docs/CVM运行时对Agent模型的实证影响.md`（284 行）声称：

> 「A/B 实证 · 同一模型开关 CVM（2026-05，DeepSeek-V4-Flash，**第三方模型审查**）」
> 任务完成率 **4/5 → 5/5**；主动异议次数 **0 → 3**；意图理解优于字面执行 **1 → 4**
> A 组 `test/ab-control`（STAR_SOUL=0）vs B 组 `test/ab-experiment`（STAR_SOUL=1），审查者 Claude Opus 4.7

核实动作与结果：

```bash
git branch -a | grep ab-control            # 无输出 —— 该分支在公开仓不存在
find . -name 'results-2026-05-19*'         # 无输出
find . -name 'star-soul-ab-validation*'    # 无输出
```

该文档自述的数据源清单（`results-2026-05-19.md`、`tasks-round2.md`、`star-soul-ab-validation.md`、`wave7-8-retrospective.md`、`multi-model-team-session-retrospective.md`、`starspine-phase1-implementation-retrospective.md`、`genome-immune-team-architecture-design.md`）**逐一在公开仓中不存在**。
→ A/B 的**实验开关是真实的**（`src/agent/star-soul-gate.ts` 读 `STAR_SOUL`，默认 true；`create-runtime-hooks.ts:350` 用 `isStarSoulEnabled()` 门控 courage-hook），**可复现的实验方法**（同模型开关对照）**是合理的**，但**结论数字无法从公开仓独立复核**。
另注该文档内部数字自相矛盾：`:264` 写「prefix cache 锚定 + claim 持久化 [**99.6%** 命中率]」，`Layer 4` 写「RuntimeHookPipeline（**19 hooks**）」，与官网「72 hooks」、`observability-harness.md`「60+」三处不一致。

(c) SWE-bench 评测工具链真实存在，但没有落盘结果：

```bash
ls scripts/ | grep swe
# swebench-eval.sh  swebench-helpers.ts  swebench-worker.ts  swebench-run.ts  swebench-run.test.ts
git ls-files scripts/ | grep swe   # 五个文件均已跟踪
wc -l scripts/swebench-run.ts      # 502
```

`CHANGELOG.md` 记「v2.16.4（2026-07-14）**swebench 评测工具链**（`0178dda3`）— 完整的 SWE-bench 评测脚本、worker 与进度解析，支持 `--domain` 参数注入星域 prompt」。
→ 工具链**证实**；**SWE-bench 分数 / 结果文件在公开仓中查不到**（`find . -iname '*swebench*'` 只返回脚本本身）。

(d) `src/benchmark/` 与 `benchmark/` 的真实内容很薄：

```bash
find src/benchmark benchmark -type f
# src/benchmark/{executor,run-metadata,report,task-suite,types,runner,store}.ts + 7 个测试
# benchmark/tasks/provider-conformance.json
# benchmark/tasks/r1-local-coding-smoke.json      <- 仅 2 个任务集
```

两个任务集的题目是 `ls-inspect`、`ls-find-function`、`ls-failing-test`、`pc-streaming-response`、`pc-tool-calling` 这类**冒烟级任务**（超时 30–60 s），**不是**编码能力基准。
→ 「有 benchmark 基建」为真，「有公开的竞争力评测」为假。

---

## 3. 客观工程质量指标

### 3.1 测试规模 —— 强（可用官网数字交叉验证）

| 项 | 本地实测（v3.13.0） | 官网页宣称（v3.21.1） |
|----|-------------------|---------------------|
| 测试文件 | **1,376** 个 `*.test.ts` | — |
| 测试用例 | **17,017** | **17,127 用例 0 失败** |
| 测试行数 | **261,161** | 「测试≈源码 1:1」 |
| 源码行数（非测试） | **260,996** | — |

命令：`grep -rhoE "\b(it|test)(\.(only|skip|each|todo|concurrent))?\(" --include='*.test.ts' src | wc -l`

→ 测试用例 17,017（旧版）vs 网站 17,127（新版）：**量级吻合，属可交叉验证的诚实数字**。「测试≈源码 1:1」也**精确成立**（261,161 / 260,996）。
→ 但「**0 失败**」我**未运行测试套件验证**（1,376 个测试文件、耗时不可控），且见 3.5 节的反向证据。

### 3.2 构建 / CI / 类型严格度 —— 中上

`tsconfig.json`：

```json
"strict": true,
"noUncheckedIndexedAccess": true,
"forceConsistentCasingInFileNames": true
```

→ **严格度真实**：`strict` + `noUncheckedIndexedAccess` 都属于「会让代码更难写」的选项，不是摆设。

`.github/workflows/ci.yml`（**真实存在且已跟踪**，`git ls-files .github` 可确认）：`npm ci` → `npm run typecheck` → `npm test` → `npm run build`，Node 24，`concurrency` 取消中间态；另有 `windows-smoke` job（仅在 `src/tools/**` 变更时触发，跑 Git Bash 真实执行链）。`.github/workflows/vscode-extension.yml` 独立构建插件。

`package.json` scripts 反映工程化程度（节选）：

```
typecheck / lint (oxlint) / budgets:check / test:{unit,integration,fast,desktop,incremental}
structure:check / cache:audit / prefix:budget / tokens:audit / docs:check
probe:thresholds / probe:control-health / probe:test / probe:typecheck
```

含 `structure:check`（架构守卫测试）、`budgets:check`（`scripts/verify-source-budgets.ts` + `scripts/source-budgets.manifest.json` 源码预算棘轮）、`docs:check`（文档索引校验）。

**lint 配置可疑**：`npm run lint` 调用 `oxlint src scripts`，但根目录**没有 `.oxlintrc.json`**：

```bash
find . -maxdepth 2 -name '.oxlintrc*' -not -path './node_modules/*'   # 无输出
```

→ 实际运行时用的是 oxlint 默认规则集，规则强度未经项目钉定。（对比：姊妹仓 `dsh-tianshu-tui` 里**有** `.oxlintrc.json`。）

### 3.3 `src/failures/` 是什么 —— 不是「失败案例库」，是一个 67 行的写样例工具

```bash
ls -la src/failures/
# __tests__/   sample.ts
```

`src/failures/sample.ts` 只导出一个 `createFailureSample(root, input)`：把一次失败按 `task.md / model.md / transcript.redacted.jsonl / expected.md / actual.md / root-cause.md / fix.md` 落成一个目录，含 `redactSecrets()` 对 `sk-…` 脱敏。
→ 它是**「怎么记录一个失败样本」的辅助函数**，不是积累了案例的语料库。
配合 `.gitignore` 里的 `failure-samples/**/transcript.raw.jsonl`，可推断真实失败语料**不进公开仓**。
另注 `.gitignore` 含 `.rivet/playbook.jsonl`（复盘 playbook）与 `docs/research/*.md`，同样属于「产物不公开」。

### 3.4 文档体量 vs 代码体量

- `CHANGELOG.md` 60,769 B；`README.md` 23,280 B（另有 `README.en.md` 77,653 B、`README.ja.md` 114,162 B、`README.ko.md` 102,611 B —— **四语 README**，国际化投入真实）。
- `docs/` 161 个跟踪文件，含 `INDEX.md`（140,800 B）、`MINDMAP.md`、`stars/`、`seed-capsule-*.md`、`prompt-changelog/`。
- 但索引指向的 1,036 篇中有 920 篇缺失（见 5(c)）。

### 3.5 反向信号（诚实列出）

- **main 分支 CI 恒红**。`gh api` 拉到：
  `#241 [open] fix(ci): 修复 main 恒红三处（孤儿 fork 测试 / env registry 缺注册 / ratchet 账本）  2026-09-21`
  `#230 [closed] fix(ci): 让 main 的 CI 转绿——runner 正则行尾归一 + 跨仓 license/integrity 测试缺文件跳过 + ratchet 账本对齐  2026-09-19`
  → CI **配置了但长期需要专门修复**，与官网「17,127 用例 0 失败」的静态印象不完全一致。
- **发布回退**：`latest.json` v3.15.0 明写「仅版本号推进，无代码改动」，即**用旧代码推进新版本号**（作者主动披露，属诚实，但对用户是风险）。
- **跨仓耦合**：`#230` 提到「跨仓 license/integrity 测试缺文件跳过」——测试中存在依赖**另一个仓库**的用例，在公开仓会跳过而非失败，削弱测试信号的完整性。
- **单点依赖**：8 位贡献者中 7 人合计 21 个提交，作者 390 个提交；`subscribers_count = 1`。

---

## 4. 文档说的 vs 源码里真有的 —— 不一致清单

| # | 文档 / 官网表述 | 出处 | 源码 / 实测事实 | 判定 |
|---|--------------|------|--------------|------|
| 1 | 16 星域切换「**三样东西**真实改变：系统提示词、**工具白名单**、决策阈值」 | 官网首页、`docs/reference/observability-harness.md` | 16 域 `toolWhitelist` **完全相同**（45 项，差集为空）；仅 `taiyi` 额外有 `toolPreset` 收窄到 16 件 | **不符**（15/16 域） |
| 2 | 「**72 个** 运行时 hook」 | 官网 what-is-tianshu | 装配函数 71 个工厂调用；`src/agent/hooks/` 75 个模块文件 | 基本相符（±1） |
| 3 | 「**60+ hook 模块**」 | `observability-harness.md:20` | 同上 | 相符（保守口径） |
| 4 | 「RuntimeHookPipeline（**19 hooks**）」 | `docs/CVM运行时对Agent模型的实证影响.md:264` | 71 | **不符**（文档陈旧） |
| 5 | 「**99.6%** 命中率」 | 同上 `:264` | 同仓另一文档主张「95–99% 稳态」；`latest.json` 说 3.10–3.14 命中率**下降** | **仓内自相矛盾** |
| 6 | 前缀缓存「**长会话稳态 95–99%**」 | 官网 + `README.md:310` | 复现脚本 `verify-cache-hit-rate.ts` 只跑 **5 轮**，目标阈值写 **>=90%**；2,001 请求数据集**不在仓内** | 无法核实 |
| 7 | 官网「95–99%」与 npm「**all models** 98–99%」 | 官网首页 vs npm 描述 | 概念文档说这是 **DeepSeek V4 专属**适配 | **口径冲突** |
| 8 | 官网「**6,576 commits · 117 天**」 | 官网首页 | 公开仓 **284** commits，其中 136 条 `sync:` | **不符**（实为私有仓数字，未标注） |
| 9 | `CHANGELOG`/`INDEX` 引用的「缓存优化实录」 | `CHANGELOG.md:212`、`docs/INDEX.md:726` | `docs/analysis/` 目录**不存在** | **缺失** |
| 10 | A/B 实证「已完成」（4/5→5/5） | 官网首页 + CVM 实证文档 | `test/ab-control` 分支与 `results-2026-05-19.md` **均不存在于公开仓** | 无法核实 |
| 11 | 「CVM 实时检测并**拦截**」 | 官网首页 | CVM 向量层默认 `shadow`（`cognitive-capsule-router.ts:594-600`），只出遥测；文档把 shadow 期决策计为「**84 次认知拦截**」 | **措辞放大** |
| 12 | 「测试 **0 失败**」 | 官网首页 | 未运行验证；且 `#241`/`#230` 显示 main CI 长期需专门转绿 | 未能证实 |
| 13 | `docs/INDEX.md` 作为「文档索引」 | 仓内 140 KB 索引 | 1,036 链接中 **920 缺失**（88.8%） | **索引与内容脱节** |

---

## 5. 第三方真实评价

### 5.1 结论：查不到独立第三方测评

| 渠道 | 查询方式 | 结果 |
|------|---------|------|
| Hacker News | `curl -s "https://hn.algolia.com/api/v1/search?query=tianshu%20harness"` | **nbHits = 0** |
| Hacker News | `?query=tianshuharness` → **0**；`?query=tianshu+agent+harness&tags=comment` → **0** | 无任何提及 |
| Hacker News | `?query=tianshu` | 7,571 命中，但**全部无关**（如 TiānshūBench 天书Bench、天文/古籍主题），非同指 |
| DuckDuckGo | `html.duckduckgo.com/html/?q=%22tianshuharness%22` | 仅 **2 条**，且都是**作者自己的推广**（两条抖音视频） |
| V2EX | `sov2ex.com/api/search?q=tianshu harness` | 无天枢相关主题（返回的是其他 Harness 项目话题） |
| Reddit | `reddit.com/search.json` | 请求被拒（非 JSON），**未取得数据** |
| 官网「讨论区」 | `GET /discuss`、`/community`、`/forum` | 全部返回 **200 但内容是首页**（SPA 兜底），**无社区讨论实体** |

诚实标注：Bing 与 DDG lite 返回 302/202 被拦，未取得结果；知乎未直接抓取。若要覆盖这两个渠道，需换用可用检索入口重跑。

### 5.2 有真实第三方参与的 GitHub 渠道（唯一可证实的第三方输入）

Issue / PR 区有**非作者的活跃参与者**（`gh api repos/huiliyi37/Tianshu-harness/issues?state=all`）：

```
#241 [open]   fix(ci): 修复 main 恒红三处                          by yeshilei-QWQ  2026-09-21
#240 [closed] fix(desktop): 最大化还原后侧栏宽度锁死…              by yq04          2026-09-21
#239 [open]   希望适配 response 协议格式                            by XUN1973       2026-09-20
#238 [open]   [enhancement] 排队/引导消息不携带附件…                by liuchsong     2026-09-20
#235 [open]   [bug] sec: shell 执行的原生 GUI 输入注入不在审批门覆盖范围… by liuchsong 2026-09-20
#234 [closed] fix(prompt): 未受信项目的 AGENTS.md / .rivet.md 不再注入 by EarthxxRhythm 2026-09-19
#231 [closed] feat(mcp): MCP 服务器连接级审批门                     by EarthxxRhythm 2026-09-19
#227 [closed] fix(config): 搜索 API key 迁到 secrets-store…          by EarthxxRhythm 2026-09-19
```

**这些是真实的第三方工作**（外部账号提 issue、提 PR、被合并），说明项目**有外部使用者与协作者**。但需注意：

- 这些 PR 的内容风格（一条 PR 同时修多个 issue、`#227~#234` 同日连号提交）与「AI 批量代理提交」特征相符，**我无法判定**其是否为人工作业。
- 它们是**使用反馈与缺陷补丁**，**不是「第三方独立测评」** —— 没有任何一条构成对「天枢 vs 其他 agent」强度的第三方结论。

---

## 6. 总体结论

### 真有代码 / 真有发布物的（可亲手验证）

1. **开源核心是真的**：`src/` 2,479 个 TS 文件 / 52.2 万行（非测试 26.1 万行），`agent/`、`tui/`、`tools/`、`server/`、`prompt/`、`cache/` 全部实体存在，Apache-2.0 全文在仓。**不是 README 壳**。
2. **16 星域是真的**：`star-domain-data.ts:21` 的 `StarDomainId` 精确 16 个成员，逐域配置提示词、`courageThreshold`（0.25–0.95，与文档举的例子逐一对得上）、别名、座右铭、UI 气质；`/domain` 命令、会话注入、勇气钩子消费全部接线并有测试。
3. **CVM 骨架是真的**：5 个 hook 阶段（`runtime-hooks.ts:8`）+ 71 个 hook 工厂装配（`create-runtime-hooks.ts:340`），另有 60+ 脚本、CI、架构守卫测试、源码预算棘轮。
4. **「没验证就说完成」的硬拦截是真的**：`deliver-task.ts:905` 返回 `isError: true`，且证据防火墙明确声明 `force` 不豁免。
5. **「被质疑就认错」的检测是真的**：`sycophancy-trap.ts`（连续 3 轮顺从 + 信心单调递减 → 注入提示），实现比文案更克制、注释自承边界。
6. **测试规模是真的**：1,376 个测试文件、17,017 个用例、测试行数与源码行数约等于 1:1（261,161 / 260,996），与官网 17,127 量级吻合。
7. **SWE-bench / benchmark 基建是真的**：`scripts/swebench-run.ts`（502 行）+ worker + eval.sh 已入库。
8. **发布物是真的**：npm `tianshu-tui` 3.22.0，253 文件 / 10.9 MB，2026-06-29 首发，周下载 1,190；GitHub 808 星 / 56 fork / 54 open issues；有外部账号提 issue 与 PR 并被合并。

### 只有 PPT 和文档、拿不到实证的

1. **「95–99% 长会话稳态命中率」**：机制、脚本、观测口径都在，但支撑它的 5 会话 / 2,001 请求原始日志**不在仓内**（落点是作者本机 `~/.rivet/sessions/`），第三方无法复现；随附复现脚本只跑 5 轮、目标阈值写 >=90%。**且 `latest.json` 明写 3.10–3.14 缓存不稳定、v3.15.0 整体回退到 3.9 基线（无代码改动）**。
2. **「56% 崩溃 → 99.6% 稳态」的四轮优化实录**：`docs/analysis/2026-06-02-cache-optimization-journey.md` **在公开仓不存在**。
3. **A/B 实证（4/5→5/5、异议 0→3）**：实验开关真实，但 `test/ab-control` 分支与全部 7 份数据源文档**在公开仓均不存在**。
4. **跨产品对比评测（vs Claude Code / Codex）**：**查不到**任何脚本、数据或结论。官网 `claude-code` 页反而明确说「不是独立的 Claude Code 集成」。
5. **「比任何 agent 都强，吊打其他产品」**：**在我抓取的 4 个指定页面 + 首页 + product + faq + concepts + vision-guide 中，这句话不存在**（`吊打/超越/最强/领先/唯一/SOTA/10x` 全部 0 命中）。若该说法来自站外（社交平台），我未取得可靠原文，**不予采信也不予否认**。
6. **「CVM 实时拦截」的字面强度**：CVM 向量层默认 `shadow`（只写遥测、不动作），文档却把 shadow 期决策记录称为「84 次认知拦截」。真正不可绕过的硬拦截在**交付门禁**那一条，不在 CVM 向量层。
7. **「测试 0 失败 / main CI 健康」**：`#241`（open）与 `#230`（closed）两份 PR 标题直指「main 恒红」与「让 main 的 CI 转绿」。

### 文档与代码的实质落差（最重要的一条）

**公开仓是私有开发仓的定期同步镜像**：284 个公开提交里 136 条是 `sync: ... from dev repo`；`docs/INDEX.md` 索引的 1,036 篇文档中 **920 篇（88.8%）不在公开仓**，且缺失的正是最有信息量的那一类（优化实录、A/B 数据、复盘、研究草稿）。所以：

> **代码开源得很实在（52 万行可读可跑），但「证据」没有开源。** 所有对外宣称的数字（命中率、A/B 提升、成本节省、提交量）其原始数据都停留在私有仓或作者本机，公开仓只留下结论与口径说明。这是本次核实中**最一致的模式**。

### 第三方评价现状

**HN 0 命中、V2EX 查无、搜索引擎只搜到作者自己的短视频推广、官网「讨论区」是 SPA 兜底空壳。** 目前不存在独立第三方对「天枢强度」的验证性评价；存在的第三方输入是 GitHub 上的 issue/PR（真实的缺陷报告与补丁，如 `#227–#234` 同日一批），这证明「有人在用」，但**不构成「吊打其他产品」的证据**。
