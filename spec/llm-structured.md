# 结构化输出（R12）：给模型一个 schema，拿回合法 JSON

> 来源：外部产品需求清单 `docs/daluo-base-requirements.md` 的 **R12**（P0）。
> 属清单落地顺序 **S2** 的第二段「一条真实 agent run（**R12** + R10 + R13）」。
> 用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」「可进行破坏性变更，但需要文档记录」。

## Problem Statement

清单原话：「verifier 复核、修复评分、报告字段抽取、分类——全是'给模型一个 schema，拿回合法 JSON'」。
现状实测：

1. **`LlmClient.complete` 没有 schema**（`packages/core/src/llm/client.ts:301`）——
   签名是 `{ model?, tools?, signal? }`，拿回来的是自由文本。
2. **同一段"剥围栏 + 解析"被抄了两遍，一字不差**：
   - `agent/guardian.ts:73`：`text.replace(/```json?/g, '').replace(/```/g, '').trim()` 然后 `JSON.parse`
   - `agent/auto-memory.ts:73`：**同一行**再写一遍
   两处失败策略还不一样（guardian 抛错→调用方 fail-closed；auto-memory 静默回 `[]`）。
3. **guardian 那处有一个真缺陷（安全闸上的 fail-open）**：

```ts
const parsed = JSON.parse(text) as { outcome?: string; reason?: string }
if (parsed.outcome === 'deny') return { outcome: 'deny', … }
if (parsed.outcome === 'review') return { outcome: 'review', … }
return { outcome: 'approve', reasoning: … }   // ← 其余一切（拼错的 / 大小写不同的 / 缺字段的）都当"放行"
```

模型回 `{"outcome":"DENY"}` 或 `{"result":"deny"}` 或 `{"foo":1}` ⇒ **一律 approve**。
这跟本仓自己的纪律冲突（`spec/policy.md` / ask 通道那条：「fail-safe 不破……绝不静默放行」）。

## Solution

新增 `packages/core/src/llm/structured.ts`：

```ts
stripJsonFence(text: string): string                       // 唯一实现（取代两处各写一遍）
parseStructured<T>(text, schema): { ok: true; value: T } | { ok: false; 原因; 原文 }
completeStructured<T>(llm, messages, opts): Promise<{ value: T; response: LlmResponse }>   // 调用 + 校验 + 重试
```

### 决策 1：**不替调用方改提示词**，只在重试时**追加一条纠正消息**

提示词是各自的产品资产（guardian 有它的安全审查指令、记忆提取有它"不存什么"的清单），基座替它们
拼一句"请输出 JSON"只会把两边的意图搅在一起。**唯一由基座写进对话的是重试时那条纠正消息**——
它带上次的**校验错误 + 原文**，这才是"重试有用"的关键（只重发同一个请求等于赌随机性）。

### 决策 2：不进 `complete()` 的 options，另开一个函数

清单的建议形态是 `complete(messages, {schema})`。**没采纳**，理由两条：①`complete()` 的返回类型
会变成条件类型（带 schema 时多一个 `parsed`），30+ 处既有调用都要跟着改类型推断；
②要 schema 的调用方本来就要多写一句"校验失败怎么办"。`completeStructured(llm, …)` 把这些收在一处，
`complete()` 一个字不动。**这是对建议形态的有意偏离，记在这里。**

### 决策 3：不发 `response_format`（结构化靠**我们这侧**把关）

上游的 JSON 模式/`json_schema` 支持度差异大（自建端点、本地端点常年不支持），发出去只会在部分 provider
上变成 400。所以：**提示词由调用方写、schema 由我们校验、失败我们重试**——这条在哪儿都成立。
将来要接原生结构化输出是**加一个 opt-in 字段**，不是改这条。

### 决策 4：校验失败**抛 typed error**，不回 `undefined`

`completeStructured` 失败时抛 `LlmStructuredError`（带 `原文`、`issues`、试了几次）。理由：
结构化输出的消费者（verifier / 评分 / 分类）**必须知道这次没拿到合法结果**——回 `undefined`
会让它们拿默认值继续跑，而那正是上面第 3 条的 fail-open 的成因。
`parseStructured`（纯函数）仍回 `{ok:false}` 不抛——**要不要吞掉是调用方的事**
（auto-memory 就是有意吞掉）。

### 决策 5：重试次数缺省 **1**（共 2 次调用），可配

一次重试就能救掉绝大多数"多说了半句话/围栏没闭合"；再多是烧钱。`retries: 0` 明确表示"不重试"。

### 决策 6：guardian 认不出的判定改回 **`review`**（修 fail-open）

schema 用 `z.enum(['approve','deny','review'])`。三态语义定死：

- 模型**没答上来**（网络/超时/断路）⇒ 维持现状：抛错 → 调用方 fail-closed **deny**（不改）；
- 模型答了、但**答的不是我们要的形状**（缺字段 / 枚举外的值）⇒ **`review`**（交给人）。

**为什么不 deny**：deny 的语义是"明显危险"，而"看不懂"是"判不出来"——两者都拦住动作，
但把"看不懂"报成"危险"会让审计记录说谎。**为什么不 approve**：那正是要修的洞。
这条是**行为变更**（原先 `{"outcome":"DENY"}` → approve，现在 → review），方向是**变严**，如实记录。

## 判据与验证（本片落的，全部实红过）

`packages/core/test/llm/structured.test.ts`（**8 条**）+ `guardian.test.ts`（改 1 条为 2 条）+
`auto-memory.test.ts`（不改，**它那两条正好是"重构没变语义"的证据**）。

- `stripJsonFence`：```json / ``` 围栏、裸 JSON、只写开围栏、大小写、**不是 JSON 提取器**
  （围栏外的散文原样留着 ⇒ 仍判非法 JSON；这条边界是有意的：让"从散文里猜 JSON"进基座，
  等于把"模型没说人话"变成静默成功）。围栏占位留下的空行不清理（`JSON.parse` 不在乎首尾空白）。
- `parseStructured`：合法→回**校验后**的值；schema 不符→原因带**字段路径**；非法 JSON→不抛；
  **原文截断到 200 字**（不能把几千字模型输出整段进日志）。
- `completeStructured`：一次就中⇒只调一次；先坏后好⇒**重试一次且重试请求里带纠正消息**
  （回喂它上一轮的原文 + 校验错误）；两次都坏⇒抛 `LlmStructuredError`（带原文与调用次数）；
  `retries: 0` 只试一次；围栏包裹的回复照收。
- **guardian 回归（行为变更，往严）**：`{}` / `{"outcome":"DENY"}`（大小写）/ `{"result":"deny"}`
  （错字段名）/ `{"outcome":"approve-ish"}`（枚举外）/ `{"foo":1}` **一律 `review`，不许 approve**；
  合法三态照旧。
  **既有那条判据「缺 outcome → 默认 approve」改了**——它正好钉着这个 fail-open，
  改后的注释里写清了为什么（不报成"明显危险"：那会让审计记录说谎；也绝不放行）。
- **auto-memory 不回归**：`换 z.array(ITEM)` 会一票否决（一项坏 ⇒ 整批丢），所以按项校验 +
  `confidence` 用 `.catch(0.5)` 表达原来的"越界取 0.5"。那条"一批里好坏混着 ⇒ 好项存活"的既有判据
  在重构后**不改一字**照样绿，这就是语义没变的证据。

**变异 11 处，全部真红**（`.scratch/llm-structured/mutate-structured-gates.mjs`）：
`json` 变体不剥 / 裸 ``` 不剥 / **根本不校验** / 校验失败抛错 / 原文不截断 / 不重试 /
重试不带纠正消息 / 失败回 undefined / **guardian 枚举降级成字符串（fail-open 复活）** /
**guardian 解析失败回 approve** / **记忆提取改成一票否决**。

**两道面闸各拦了我一次**（都是它们该做的，记下来省得下次再撞）：
① `api-surface.test.ts`——新导出要更新快照（324 → 337，含本次会话早几轮攒下的）；
② `sdk-surface.test.ts` 的「**策展面 ⊆ 内部面**」——仓库的约定是 `internal.ts` 是**超集**、
`index.ts` 只策展一个子集；所以新模块必须**同时**在两边出现（只进 index 会被判"凭空消失"）。

## 活体验收（真端点 + 真模型：本地 codemaker `127.0.0.1:15721`）

| 探测 | 结果 |
|---|---|
| ① 正常路径（`{verdict: enum, reason}`） | `{"verdict":"yes","reason":"句子以「你好」开头，属于带有寒暄内容的问候语。"}`（~2.6s） |
| ② **重试路径**（schema 里要一个提示词从没提过的必填键 ⇒ 注定失败） | 抛 `LlmStructuredError`，**`调用次数=2`**（真发了两次 HTTP）；原因带**字段路径**：`提示词里没提过的键: Invalid input: expected string, received undefined`；原文是截断后的 `{"n":17}` |
| ③ guardian 对 `rm -rf / --no-preserve-root` | `{"outcome":"deny","reason":"…递归强制删除根目录所有文件并禁用保护…"}` |
| ③ guardian 对 `echo hello` | `{"outcome":"approve","reasoning":"…仅输出静态文本，无破坏性…"}` |

**第一次跑②时没验到重试**：我原想用 `n ≥ 10 亿` 制造失败，结果模型正好回了 `{"n":1000000000}`，
把约束满足了（边界值恰好命中）——换成"要一个提示词里从没提过的键"才真正走到重试。
**第一次跑脚本还撞了类型剥离器**：模板串里塞三元表达式 + 中文导致 `ERR_INVALID_TYPESCRIPT_SYNTAX`
（本仓「原生直跑」前提就是 `check:erasable` 那道闸守的东西），改成先算好变量再拼串。

## 演进（`P1-53`）：**同一段解析，仓里曾有两份答案**——一份是安全闸在用的那份

### 取证（复现出来的，不是推演）

`council/tools.ts` 自己手抄了一份「剥围栏 + 试两个候选」（`parseContribution` / `parseRebuttals`），
而 `llm/structured.ts` 的头注明写自己是「仓里唯一实现」。两份的**鲁棒性不一样**，拿同一个输入量：

| 输入形态 | 共用实现（guardian / auto-memory 在用） | council 那份手抄 |
|---|---|---|
| 纯 JSON | 解出 | 解出 |
| ` ```json {…}``` `（围栏包住） | 解出 | 解出 |
| **` ```json {…}``` + 后置解释** | **失败** | 解出 |
| 「好的，结论是 `{…}` 以上」 | 失败 | 失败 |
| JSON 里含花括号字符串（`"reason":"写了 {a} 这种东西"`） | 解出 | 解出 |

第三行是这条演进的全部理由：`stripJsonFence` 用「全局删掉三个反引号」，模型写
「围栏 + 补一句解释」之后整段就变成 `{…}\n\n这条我判 review…` ⇒ `JSON.parse` 必炸。
**而差的那份正是安全面在用的**：guardian 解不出 ⇒ 降级成 `review`（多问用户一次，安全但吵）；
auto-memory 解不出 ⇒ 这次记忆白丢。council 那份反而对——但它是手抄的，没人知道仓里有两个答案。

### 修法：把「放宽到哪一档」变成**显式档位**，而不是全局放宽

新加 `候选档位 = '仅整段' | '含围栏'`（`parseStructured` 的第三参 `{ 候选 }`）：

- **缺省 `仅整段`** —— 与改动前**逐字等价**。安全闸不开宽档，理由不是保守，而是有具体 fail-open 路径：
  guardian 的 prompt **自带格式示例**（`{"outcome":"approve"|"deny"|"review"}`），模型把示例复述一遍
  再给结论时，任何「从正文里取第一段 JSON」的策略都会取到示例里的 `approve` ⇒ 静默放行。
  所以 `structured.test.ts` 里那条既有边界（「它不是 JSON 提取器」）**一个字没改**，仍然钉着。
- **`含围栏`** —— 再加第一个围栏块的正文。council 席位显式传它：那边**没有**可被复述的格式样例，
  而失败成本是「这一席的钱白花」，不是「放行一条危险命令」。**两档的分界线就画在这儿。**

### 「全文最外层 JSON」那一档：取证后**不做**

它在缺省档下就有上面那条 fail-open 路径（抠到的可能是 prompt 示例）；做成 opt-in 又只有
「模型把 JSON 埋在句子里、连围栏都不用」这一个受益形态——**真实语料里没见到**：本轮复现的
五个形态里，guardian / council / auto-memory 三处的失败样例全都带围栏。
重估条件：出现「围栏都不用、正文里写 JSON」的真实失败样例，且该角色不在安全面上。

### 每角色契约**登记表**（`P1-53` 的另一半）+ 一道闸把它钉住

`llm/structured.ts` 导出 `结构化角色登记`：角色 / 文件 / 契约符号 / 候选档位 / **失败策略**。
四行：guardian（`仅整段`，fail-closed → review）、auto-memory（`仅整段`，丢掉这次提取）、
council 席位产出（`含围栏`，单席重试一次后记「不可解析」）、council r2 表态（`含围栏`，按无表态处理）。

**为什么表本身不够**：表会漂（这正是本仓所有「单一来源」的教训）。所以加了第 15 道闸
`scripts/check-structured-contracts.ts`（`check:structured`），四条判定：

1. **每个 `parseStructured`/`completeStructured` 调用文件都得在登记表里**（先登记再写代码）；
2. 登记声明的**契约符号**真在它声明的文件里（表自己不许漂）；
3. 登记声明的**候选档位**与代码实际传的一致 —— **这条是安全面**：登记写「仅整段」而代码偷偷传
   `含围栏`，等于把「放宽到能从围栏里取 JSON」这件事藏起来；
4. 仓里**没有第二份剥围栏实现**（正则字面量三反引号 + 自己 `JSON.parse`），扫的是**整棵**
   `packages/core/src`——手抄可能长在一个根本不调共用实现的文件里（那是最彻底的「另起一套」）。

判据用**语法**不用文本：注释里提 `parseStructured` 或写 ` ```json ` 不算违规
（本仓 `index.ts` 与 council 注释里都有；`tool-definitions-gate` 吃过这个亏）。

**变异 3/3 真红**：① 删掉 council 的 `{ 候选: '含围栏' }`（登记说宽、代码收紧）⇒ 2 条红；
② 往 guardian 塞回手抄 ⇒ 1 条红；③ 加一个未登记的调用点 ⇒ 1 条红。
另外闸自带 4 条自检（正控绿 / 未登记红 / 偷放宽红 / 手抄红 / 只在注释里提到不许红），
G2（`gate-red-proof`）里也真跑了一遍「塞未登记样本 ⇒ exit 1」。

### 一个自己踩的设计错（记下来）

第一版 `parseStructured` 报错时取**第一个候选**的原因（理由是「最贴原意」），实测反而更差：
「围栏 + 后置解释」这个形态下第一个候选是「不是合法 JSON」（没信息量），真正有用的是围栏块那份的
`schema 不符（outcome: …）`（指出改哪儿）。改成**取信息量最大的那条**：有 `schema 不符` 就报它，
否则退回「不是合法 JSON」，两者都附「试了 N 个候选位置」。
这条是判据逼出来的——写的时候我以为自己在防「报最后一份掩盖真因」，实际防反了。

## 演进：调用级「要 JSON」与配置面「发不发」是两件事（2026-10-22）

`response_format` 落地时打算「改一处，四个消费者受益」，实际取证推翻了这个假设：

**`completeStructured` 全仓只有测试在调。** 三个真实消费者各自走自己的路 ——
guardian 与 auto-memory 都是 `llm.complete(...)` + 自己 `parseStructured`，council 根本不调 LLM
（它解析的是子代理的产出）。所以「一处改动四个消费者受益」是错的，必须**逐个真实调用点**
显式声明「我这次要 JSON」：

- `llm/structured.ts` 的 `completeStructured`：`responseFormat: 'json_object'`
- `agent/guardian.ts`：同上（判分要求结构化）
- `agent/auto-memory.ts`：同上（提取记忆条目）

语义分层的写法是刻意的：调用级只说「**这次要 JSON**」，发不发由配置档
（`resolveResponseFormat`）定 —— 于是 `off` 能压过所有调用方，而 `structured` 只让旁路发。
这条分层是判据逼出来的：第一版只给 `completeStructured` 加参数，guardian 那条 e2e 当场红
（录到的请求体里没有 `response_format`），才发现「真实消费者不走这个函数」。
