# 页面侧插件面（声明式 seam）：插件交数据，内置渲染器画

> 状态：**proposed（2026-09-16）**。承接 `spec/plugin-system.md`（宿主侧装载已落地）。
> 用户 2026-09-16 拍板的方向：**不送第三方浏览器代码进页面**（`spec/web-desktop.md` 三态登记 §③ 第 3 条，
> 理由：本仓页面 CSP 是 `default-src 'none'; script-src 'self'`，而这页同时握着 bash 与工作区写权限），
> 页面扩展走**声明式数据 + 同源片段**两条路。本片做**第一条**里的最小的那一种：
> 插件给页面**贡献设置行**，行背后连着**宿主侧的真行为**。

## Problem Statement

宿主侧插件现在能给进程加能力（决策点拦截、服务），但**页面看不见它**：
用户在网页里无法知道「我装了什么插件」，更没法配置它。而设置面板的四行是硬编码的
（`packages/server/src/ui.ts:277-291` + `POST /settings` 的白名单），插件一行都插不进去。

## Solution

### 领域语言

**插件行（plugin row）**：插件向页面贡献的一行设置——`{id, label, kind, options?, get, set, note?}`。
它**自带宿主侧读写**（`get`/`set` 是插件的函数），所以「这一行是什么」和「改了会发生什么」在同一处声明。
_Avoid_: 让插件交 HTML/JS/CSS 片段（那正是被否掉的路线）、把插件行混进 `/settings` 的白名单。

### 决策 1：插件贡献**数据 + 宿主侧行为**，页面里不跑插件代码

```ts
export interface PluginUiRow {
  id: string                 // 全局唯一（重复报错，同条目 id 的口径）
  label: string              // 行标题（页面直接显示）
  kind: 'toggle' | 'select'
  options?: readonly { value: string; label: string }[]   // select 必需
  get(): unknown                                                    // 宿主侧现问现值
  set(value: boolean | string): void | Promise<void>                // 宿主侧改值
  note?: string              // 一行说明（页面用 .fnote 画）
}
```

这条设计**就是**「数据 + 内置渲染器」：页面拿到的是 `{label, kind, options, value}` 这类可渲染的数据，
渲染器（内置）决定它长什么样；行为完全在宿主侧。于是「页面可扩展」与「页面里不跑第三方代码」
两件事同时成立——不是折中，是这两个要求本来就只需这一条路。

### 决策 2：注册面是 ctx 上的服务 `pluginUi`（**本仓第一次用 cordis Service**）

`PluginUiRegistry` 作为服务挂在装配用的 ctx 上，插件用 `inject: ['pluginUi']` 消费。

**为什么这里用 Service，而 `ToolRegistry` 当时**不**用**（`spec/tool-registry.md:12` 明写「它是普通类」）：
两个注册表的**生命周期归属不同**。`ToolRegistry` 是 **per-run** 的（一次 run 一份，与 fiber 生命周期错位，
所以当时刻意不做 Service）；而 UI 行的生命周期**就是**装配的生命周期——
`inject: ['pluginUi']` 天然表达「注册表不在时这个插件不装」，装配顺序由 cordis 的注入机制保证，
fiber 卸载时注册项随 disposer 一起消失。**同一件事在两种生命周期下答案不同**，不是前后矛盾。

**首次提供服务的口径**：`ctx.reflect.provide(name, value)`（由一个小小的内置插件在 `apply` 里调用，
所以它自己也有 fiber 与生命周期）。这条要用判据钉住：**服务必须在用户插件之前提供**，
否则 `inject: ['pluginUi']` 的插件会停在 PENDING——正好复用 `spec/plugin-system.md` 决策 5 的审计把它报出来。

### 决策 3：两个端点，沿用 `/settings` 的既有口径

| 端点 | 形状 | 口径 |
|---|---|---|
| `GET /plugin-ui` | `{ rows: [{id, label, kind, options?, value, note?}] }` | 每次现问 `get()`（插件是唯一真相，不缓存） |
| `POST /plugin-ui` | `{ id, value }` → 该行新值 | **服务端为准**（不做乐观更新，与 `setPref` 同口径） |

- **值一律按 kind 校验后才交给插件**：`toggle` 只收 `boolean`；`select` 只收 `options` 里出现过的值；
  都拒绝 ⇒ 400 并说明原因。**为什么严格**：插件作者拿到的应当是合法形状——宿主替插件猜值，
  等于把「什么算合法」复制到两个地方，早晚漂移。
- 未知 `id` → **404**（不静默成功）；`set` 抛 → **400** 带原因（不吞）。
- 认证与信任围栏沿用既有中间件（`spec/b-transport`：同源 + cookie），**不新开免认证面**。

### 决策 4：页面**只画不判定**，没有插件行时整块不出现

- 容器 `#plugin-rows`（在设置面板里，`#set-file` 那行之后），行的标记复用既有类
  `.setrow / .setlabel / .setctl`（`packages/server/src/ui.ts:277-291`）——**同一套样式，不另起一套**。
- `select` → `button.seg[data-v]`（与主题那行同款，`aria-pressed` 由 `setSeg` 管）；
  `toggle` → 两个 seg（「开」/「关」）；`note` → `.fnote`。
- 没有插件行 ⇒ 整块 `hidden`（**不铺空壳**：一个空标题也是空壳）。
- **本片只做有界值**（toggle / select）。`text` 一类自由输入要另定「写进去是什么、多长、失败怎么回显」，
  有真实需求再加（见 Out of Scope）。

### 决策 5：失败如实显示，且**不假装成功**

改动失败（400/404/网络）→ `note('插件设置没生效：' + 原因)`，并**重拉一次** `/plugin-ui` 拿服务端真值
（与 `setPref` 同款：以服务端为准）。**为什么重拉**：乐观更新会在失败时留下一个和真相不符的界面，
而这一行的值往往关系着真实行为（见判据 5 的开关）。

## Testing Decisions

1. **注册表**：注册后 `list()` 里有它（含 `get()` 的现值）；重复 `id` 报错；未注册 `id` 的 `set` 报错；
   `get` 抛错**不吞**（如实报「哪一行坏了」，同理 `set`）；
   `disposer` 幂等且注销后该行消失（阳性对照：不注销时在）。
2. **值校验**：`toggle` 收 `true/false`、拒 `'yes'`/`1`/`null`；`select` 只收 `options` 里的值；
   两条各配**变异**（去掉校验 ⇒ 用例转红）。
3. **装配顺序**：`pluginUi` 服务在用户插件之前提供 —— `inject: ['pluginUi']` 的插件是 `active`；
   **阳性对照**：把服务那条去掉，同一个插件在审计里变成 `pending`（复用决策 5 的报错路径，不另写判据）。
4. **端点**（`packages/server/test/server.test.ts`）：GET 无插件 → `{rows: []}`；有插件 → 行含
   `label/kind/options/value`；POST 改值 → 值真变了**且插件的 `set` 副作用生效**；未知 id → 404；
   非法值 → 400；未认证 → 401。
5. **行为接通（跨层判据，本片最硬的一条）**：fixture 插件 `fixtures/plugins/bash-guard-switch.ts`
   ——页面里那个开关打开后，**同一个装配的决策点**上 `bash` 被拒；关掉后放行。
   这条把「页面上的数据」与「agent 的真行为」接在一起，缺了它本片就只是画了一行 UI。
6. **页面接线**：`/ui.js` 里出现 `/plugin-ui`（GET 与 POST）、容器 id、零 `innerHTML`、
   `[hidden]` 守卫仍成立、脚本仍可解析（前几片的结构门同款）。
7. **活体 + 真跑**（`spec/web-ui.md` 判据 6 的三步：**重建 dist → 重启 serve → 活体核验**）：
   真浏览器打开设置面板看到插件行 → 点开关 → 值变了（页面 `aria-pressed` 与服务端 `GET /plugin-ui` 两边对得上）；
   然后**同一个进程里真跑一次会话**证明 bash 真被拒（evidence 取自会话日志，不看 stdout 自述）。
   **边界如实记**：这个开关的状态是**进程内**的（插件实例自己持有），所以验证必须在**同一个进程**里做
   ——`POST /plugin-ui` 打开的开关，另起一个 CLI 进程跑会话时它又是关的。CLI 面能验的是「插件装载 + 拒绝生效」
   （`spec/plugin-system.md` 判据 7 那条），**不是**「网页开关的跨进程状态」（那是「插件自己持久化」的事，
   见 Out of Scope 7）。

## Out of Scope（附理由）

1. **页面里跑插件代码**（第三方 JS/HTML 片段）：**2026-11-02 部分修订**——本仓现在允许安装在同一
   信任域的插件向内建页面贡献**同源脚本 / 素材挂载 / 动态 JSON**（`spec/plugin-page.md`，用户授权
   「daluo允许，更改文档」）。仍然不做的是 dsh 式客户端插件体系（bundle 加载器 / slot / HMR）、
   内联脚本与外部源；边界与信任论证见新 spec。
2. ~~**同源片段（第二条合法路线）**：插件交自己的 `/plugin.js`。**有能力但不做**~~ —— **已落（2026-11-02）**：
   落成了更窄、可审计的三件（`script` / `assets` / `json`），不做「插件交任意片段」的开放形态。
3. **其它贡献种类**（侧栏面板、hero 提示、会话行动作、对话区节点）：形状可扩（`kind` 加值），
   但每一种都要**先有真实用途**再定；本片只做设置行。
4. **自由输入型行**（`text`/数值）：见决策 4。
5. **插件行的排序/分组/搜索**：行数是个位数之前不值得设计。
6. **插件的 UI 权限模型**（谁能注册、能不能注册到别人的区）：今天插件 = 配置作者 = 同一信任域
   （与「能写 `daluo.plugins.ts` 就能跑任意代码」同一层级），**不假装有隔离**。
7. **把插件行存进 `settings.json`**：值属于插件（它自己维护真相），宿主不替它存——
   想持久化就自己存（插件本来就有写文件的权限）。

## 演进

### 1. 落地（2026-09-16，本笔）

- `packages/core/src/plugin/ui.ts`：`PluginUiRegistry`（cordis **Service**，本仓第一次）、
  `rowProblem` 形状校验、`normalizeValue` 按 kind 严格校验、`pluginUiProvider()` 这条内置条目。
- `packages/core/src/plugin/assembly.ts`：装载顺序定稿为 **注册表 → 用户插件 → 内置**；
  `DecisionAssembly` 多一个 `ui`。
- `packages/server/src/server.ts`：`GET/POST /plugin-ui`；**决策点装配改为按活动根缓存**
  （`decisionFor()`）——这样 `/plugin-ui` 与 `/chat` 用的是**同一份**注册表，
  顺带把「每条 /chat 装配一次 + 每次打一遍审计」的噪音去掉（根切换时弃旧的）。
- `packages/server/src/ui.ts`：`#plugin-rows` 容器 + `renderPluginRows/loadPluginRows/setPluginValue`
  （复用既有 `.setrow/.setlabel/.setctl/.seg/.fnote`，全程 `textContent`；认不出的 kind **如实说**）。
- 判据：core 8 条（注册/校验/顺序/阳性对照）+ server 6 条（端点 + **跨层**）+ 页面判据 23
  （接线、容器缺省 hidden）；**变异 3 条全红**（去掉值校验 / 注册表排到最后 / 未知 id 当成功）。
- 样例插件 `fixtures/plugins/bash-guard-switch.ts`：一个**连真行为**的开关（打开后 agent 的 bash 被拒）。

### 2. 活体验收（2026-09-16）

重建 dist（1016.9 KB）→ 重启 serve（用户的 3000 换新构建，**没有塞演示插件**）+ 另起一个带插件配置的
临时实例（3010）→ 真浏览器打开设置面板：

| 步骤 | 实测 |
|---|---|
| 面板里出现插件行 | `#plugin-rows` 可见，行文本「拒绝 bash（插件提供）／开／关／这个开关连着决策点…」 |
| 点「开」 | 页面 segs 变 `开=true / 关=false`，且 `GET /plugin-ui` 回 **`value: true`**（两边对得上） |
| 跨层（同一进程） | 见判据 5 的用例：开关打开后同一进程的会话里 bash 的 `tool/result` 是
`插件开关：拒绝 bash`，关掉则真跑出 `plugin-ui-probe` |

**肉眼核验（2026-09-16 补上，此前只有 DOM 级）**：截图通道先前对那几个 guest 反复失败，换到**自己新建的
标签页**后正常。真画面确认两件：①插件行**与既有设置行同一套排版**（标签列对齐、同一套 seg 按钮、
note 走灰字），没有溢出或错位；②点「开」那一下画面里「开」变高亮、「关」变灰，与 `aria-pressed`
和服务端 `GET /plugin-ui` 的 `value: true` 三方一致。
**遗留的一次失败如实记**：接管用户已有的标签页时截图超时（`surface preparation timed out`），
那是通道/宿主的限制，与页面无关。
