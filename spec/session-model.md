# 会话内模型切换（M2-7）：模型是**会话属性**，且落进日志

> 状态：**proposed（2026-09-16）**。上游证据：dsh `packages/api/session-controller/src/commands.ts:133`
> （`selectModel`）+ `src/catalog.ts`（`buildModelCatalog`）+ `src/index.ts:254/263` 两个 `@Remote`。
> **本片有一次契约演进**（新事件 `session/model-changed`），按 `spec/session-event.md` 的演进法则与
> `session/renamed` 的先例做：schema + fold + 判据同一提交。

## Problem Statement

模型由**环境/配置**决定（`DALUO_LLM_MODEL` / `config.json`），一个进程一个模型。页面上换不了：
想用便宜模型闲聊、用强模型啃难题，得杀服务改环境重开。dsh 那边这是**会话属性**（Session-local），
所以我们照它的形状做。

## Solution

### 决策 1：模型切换**落进会话日志**（新事件 `session/model-changed`）——一处与上游的分歧

上游 `selectModel` 只做两件事：`agents.selectForNextRequest(agent, selected)`（**运行态**，下一个请求生效）
+ `agentDefaultModel.saveSelection(selected)`（**全局默认**，失败只 warn）。**它不往会话日志里写**。
也就是说：在 dsh 里，「这条回答是哪个模型产的」在会话记录里**查不到**（只有当前默认值）。

我们**落日志**，因为在这个产品里那是要能审计的事实——与 `@` 引用那次的同一条理由：
真相是日志，而「谁产出了这句话」是事实不是显示状态。派生规则很轻：
**某条事件生效的模型 = 它之前最后一条 `session/model-changed`**（没有就是配置默认值）。

- 形状：`{ type: 'session/model-changed', model: string }`，`model` 非空（空模型名是用户错误，schema 层 fail loud）。
- fold：元数据事件（同 `session/renamed`）——投影 `state.model` 最新值、**不进 messages**、**compaction 不触碰**。
- 不进 messages 的后果要说清：模型切换不会以「某条消息」的身份出现在对话里（它不是对话内容，是会话配置）。

### 决策 2：模型目录 = provider 的 `/models` + 兜底；**探不到不是错误**

上游把「每个 provider 的模型清单」做成了 provider 分组 + **isolated provider failures**（一个 provider 炸
不影响目录）。我们是单一 endpoint，对应物就是：**清单取不到时回 `{ models, failure }`，不是 500**
（页面据此知道自己看的是**不完整**清单，而不是「就这些模型」）。

- 清单来源：`GET {baseUrl}/models`（OpenAI 兼容；复用同一个 baseUrl/apiKey/超时/fetch 注入）。
- 兜底并入：设置里的 `models.known`、**当前值**、配置默认值——**当前值永远在列表里**（否则 UI 会出现
  「当前模型不在可选列表」这种自相矛盾的显示）。
- 排序去重，`failure` 里给可读原因。

### 决策 3：校验口径（借上游「校验靠解析」）——**验过就说验过，没验就说没验**

上游 `selectModel` 先 `llm.resolveCallConfig` 解析，解析不过 → `session/model-unavailable`。
我们对应：

- `model` 非空必填（400 `bad-request`）。
- **清单取到了** ⇒ 要求成员资格，不在清单里 → 400 `model-unavailable`（这就是「验过」）。
- **清单取不到** ⇒ **接受任意非空名**，但响应里 `checked: false` + 原因（**不假装验过**）。

### 决策 4：生效粒度 = **下一个请求**（不打断正在跑的）

上游 `selectForNextRequest` 的语义原样借：切换是给**下一次** LLM 调用用的。`/chat` 开跑时决定用哪个客户端：

```
会话日志里的模型（最近一条 session/model-changed）
  ?? 设置 models.default
  ?? 客户端自带的模型（配置/环境）
```

机制用现成的 `LlmClient.withModel(model)`（同一 endpoint、同一 fetch/超时/重试，只换 model）——
它本来就是为团队异构议事会做的（`runner.ts:575` 的成员 `model` 字段），是这条能力的**同源先例**。

### 决策 5：同时存为默认（`models.default`），但失败不回滚选择

上游同款（切换也更新默认，失败只 warn）。我们的选择**已经落进会话日志**，所以即使设置写失败，
这个会话的模型也不会丢——如实回 `defaultSaved: false`，不假装存上了。

## Testing Decisions

1. **契约**：新事件的 schema 解析（空 model 拒）；fold 投影 `state.model` 为最新值；**不进 messages**；
   `current === foldSession(events)` 不变式仍成立；compaction 不触碰（沿用既有 compaction 判据的写法）。
2. **客户端的两个能力**：`withModel` 换 model 但**保住注入的 fetch/超时/重试**；
   `listModels` 解析 OpenAI 形状、非 2xx/坏 JSON → 抛（由端点转成 `failure` 而不是 500）。
3. **端点**：`GET /models` 清单 + 当前值在列表里；provider 失败 → 200 + `failure`（**不是 500**）；
   `POST /session-model` 落事件（读回日志核对）+ 写默认 + 返回 `checked/defaultSaved`；
   不在清单里 → 400 `model-unavailable`；空名 → 400；无 cookie → 401。
4. **端到端（最强的一条）**：切到 X 之后，**该会话的下一次 `/chat` 请求真的打到 X**
   ——用注入的 fetch 捕获请求体的 `model` 字段断言（不是看返回值，是看**真发出去的请求**）。
5. **变异**：①切换不落事件 ②`/chat` 不看会话模型（恒用配置默认）③清单取不到时也拒绝（把 `failure`
   当硬错）④不在清单里也放行（成员资格失效）。
6. **活体**：真服务上 `GET /models`、切一个会话的模型、发一条消息，核对请求里的 model 与会话日志里的
   `session/model-changed`；再切回来。

## Out of Scope（本片不做，附理由）

1. **推理档位（reasoning effort）/ 多 provider**：上游有 `provider` + `reasoningEffort` 两维；我们是单
   endpoint，加这两维要么引多 provider 注册表（另一片），要么给不存在的旋钮做 UI（空壳）。
2. **模型的上下文窗口随切换更新**：`contextWindowTokens` 目前随三键一起声明（2026-09-15 用户裁定），
   属于「配置提供商的属性」。切换模型时窗口要不要跟着改是**另一个判断**（我们不知道新模型的窗口），
   本片不猜；**如实记**这条缺口。
3. **每会话的 fallback 链 / 温度等采样参数**：同上，等有真实需求再定口径。
4. **模型目录的缓存与后台刷新**：上游每次 `modelCatalog()` 现取（provider 清单在其本地注册表里）；
   我们现取一次网络请求。真觉得慢再加缓存（先把语义钉住）。

## 演进：模型目录**按提供方分组**、选择**一体**、成员资格改 **advisory**（2026-09-19，用户实测驱动）

> 这一节已迁出（2026-11）：正文见 `session-model-history.md`（同名小节）。

## 演进：`message/assistant` 带上「当轮实际用的模型」（2026-10-13，`G8-30` 第 1 段）

> 这一节已迁出（2026-11）：正文见 `session-model-history.md`（同名小节）。

## 演进：切换入口从**只要 HTTP 页面**扩到 **CLI/TUI**（2026-10-16，TUI 刀16）

> 这一节已迁出（2026-11）：正文见 `session-model-history.md`（同名小节）。

## 演进：换模型可以**跨提供方**（`session/model-changed` 增加可选 `provider`）（2026-10-19，TUI 刀53）

> 这一节已迁出（2026-11）：正文见 `session-model-history.md`（同名小节）。

## 演进：模型路由与能力卡 —— 能力卡**已在**，自动路由**不做**（`P1-27` 取证，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `session-model-history.md`（同名小节）。
