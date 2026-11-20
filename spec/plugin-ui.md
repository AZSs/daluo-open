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
  kind: 'toggle' | 'select' | 'text' | 'secret'
  options?: readonly { value: string; label: string }[]   // select 必需；text/secret 不接受
  get(): unknown                                                    // 宿主侧现问现值
  set(value: boolean | string): void | Promise<void>                // 宿主侧改值
  note?: string              // 一行说明（页面画成灰字）
}
```

**2026-11-20 扩：`text` / `secret` 两种行**（用户拍板「需要扩」）。理由：社区插件里大量配置是非枚举值
（POPO 的 appKey/appSecret、模型 id、目录路径），只有 toggle/select 时插件只能把输入藏进自己的配置文件，
设置页看不见也改不了。语义写死三条：

- `text`：单行字符串，≤ `PLUGIN_UI_TEXT_MAX`（200，`core/src/plugin/ui.ts`），页面回显现值；
- `secret`：**宿主不回显明文**——`list()` 的 `value` 恒空串、只带 `configured`（有没有值），`set` 的成功回执
  也不含明文；**空串 = 清除**。上限 `PLUGIN_UI_SECRET_MAX`（4096）。明文只经过「页面输入的这一次」，
  不进日志、不进错误信息、不进页面状态；
- `text` / `secret` 都不接受 `options`（枚举值只属于 select），注册期即报。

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
- **本片做有界值**：`toggle` / `select`，以及 2026-11-20 扩的 `text` / `secret`（单行、有上限、失败如实回显）。
  **不做**自由数值/多行文本——那要另定「写进去是什么、多长、失败怎么回显」（见 Out of Scope）。
- **页面消费者**：`packages/web/src/components/PluginSettings.tsx`（设置 → 插件 → 「插件设置」区块）。
  如实记一笔：P6 换 React 外壳时旧页 `#plugin-rows` 的消费者被删，`/plugin-ui` 一度**没有 UI 消费方**
  （端点与判据仍在）；本笔一并把 web 渲染补回来。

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
4. **自由数值 / 多行文本行**：`text`/`secret` 单行已在（2026-11-20）；自由数值与多行文本仍不做，见决策 4。
5. **插件行的排序/分组/搜索**：行数是个位数之前不值得设计。
6. **插件的 UI 权限模型**（谁能注册、能不能注册到别人的区）：今天插件 = 配置作者 = 同一信任域
   （与「能写 `daluo.plugins.ts` 就能跑任意代码」同一层级），**不假装有隔离**。
7. **把插件行存进 `settings.json`**：值属于插件（它自己维护真相），宿主不替它存——
   想持久化就自己存（插件本来就有写文件的权限）。

## 演进

> 这一节已迁出（2026-11）：正文见 `plugin-ui-history.md`（同名小节）。
> **2026-11-20 追加**：`text`/`secret` 行 + web 渲染 —— 正文见 `plugin-ui-history.md` 的
> 「3. text / secret 行 + web 渲染」。

## 演进：**每个插件一个设置分区**（2026-11-20 用户口径）

用户走查原话：「不是 popo 机器人独立分区，而是**插件就需要独立分区**」。此前设置面板把各插件
注册的设置行**混在「插件」页的一组里**（POPO 的 8 行与皮肤的 1 行并排），插件多了以后分不清哪行
属于谁；而 POPO/皮肤各自又已有自定义分区页（`settings.section`），两种呈现并存。

- 通用分区：设置面板按**行 id 前缀**（`<插件 id>:<行 id>`）把设置行归到插件，自动生成一个
  插件自己的分区页（标题优先取行上的 `pluginTitle`，其次 `/plugins` 的 `card.title`，最后 id）。
  纯函数 `packages/web/src/pluginSections.ts`（判据独立可测）。
- 去重：客户端插件注册 `settings.section` 时可带 **`forPlugin: '<宿主插件 id>'`**。带了的插件
  （POPO、皮肤）不再生成通用分区——同一插件只该有一个设置分区；自定义页更完整。
- 「插件」页只留**插件管理**（内置/用户插件清单、启停、贡献面、装载日志），不再混排设置行。
- 行上新增可选 `pluginTitle`（core `PluginUiRow`/`PluginUiRowView` + `/plugin-ui` 返回）：插件给自己
  的分区起展示名（popo 用「POPO 机器人通道」）；不设则退回插件清单标题。
- 判据：`packages/web/test/pluginSections.test.ts`（前缀归组/标题优先级/已认领去重/稳定排序）。

### 2026-11-20 首个通用分区实例：启动动画

把仓库里已有的 `@daluo/plugin-boot-animation` 装进用户 profile（素材复用本机 dsh profile 里已装的
4 段视频，只读引用、不复制进仓库）后，验证「每个插件一个分区」这条规则是**自动生效**的：

- `/plugin-ui` 出现 10 行 `boot-animation:*`，行上带 `pluginTitle: "启动动画"`；
- 该插件**没有**自定义 `settings.section`，也未被任何分区认领 ⇒ 设置面板按前缀自动生成一个
  标题为「启动动画」的独立分区（含开关/淡出时长/进入方式/声音/点击进入/提示文字/4 个片段开关）；
- 真 serve 上按同一规则算出来的分区：`[{id:"boot-animation", title:"启动动画", rows:10}]`，
  而 popo-channel / dsh-skin 因已有自定义页被排除——不会再重复。

> 随后（同一天）给启动动画补了**自定义分区页**（客户端模块注册 `settings.section` 并带
> `forPlugin: 'boot-animation'`）：片段网格（悬停预览/试播/单独开关）+ 行为设置 + 素材验证。
> 于是它现在走自定义分区（通用分区不再生成）；上面这次通用分区的实测记录保留——规则在
> 「补自定义页之前」确实自动生效过。
