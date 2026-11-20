# dsh 社区插件 → 大罗插件：转换契约（车道 + 扫描器 + 溯源）

> 状态：**proposed（2026-11-20）**。用户 2026-11-20 拍板三件事：
> ① 桌面端要**快速迭代插件**、吸收 dsh 开源社区插件、**顺利转换**成大罗插件；
> ② **授权自研「客户端插件运行时」+ dsh 兼容 façade**——这是对 `spec/plugin-page.md` Out of Scope 1
>    （「不做 dsh 式客户端插件体系」）的**部分推翻**，但**运行时自研**、dsh 只作契约参考（`CLAUDE.md` 红线：
>    参考不是依赖、功能/架构不以「复刻」方式引入）；客户端运行时本身另立 `spec/plugin-client.md`（待写）；
> ③ 首个转换目标 = **popo-channel**（先宿主桥 + 设置行）。
>
> 盘点与执行计划见 `.scratch/dsh-plugin-adaptation/README.md`；本文只定**契约与判据**。

## Problem Statement

今天转一个 dsh 插件是**手工活**：`dsh-boot-animation`、`dsh-codewave-gateway` 两例都是人读源码、
手写宿主半、逐条写差异表。社区插件形态差异很大（页面脚本 / React 客户端组件 / 宿主桥），
而「这条该走哪条路、转大罗缺什么」恰好是**能从清单与源码静态判出来**的。没有机器判据，结果就是：

1. 每转一个都要重新判断一遍，判断还可能互相矛盾；
2. 缺少的东西（宿主能力接缝、客户端运行时）散在每个人脑子里，没人汇总；
3. 上游更新后无法回答「这个包还跟得上吗」。

## Solution

### 领域语言

**dsh 插件包**：`package.json` 带 `dsh.bundle.patch`（cordis patch 行）与/或 `dsh.client`
（`{platform:'web', inject?}`），宿主半从 `exports['.']` 进（`apply(ctx)`），客户端半从 `exports['./client']` 进
（`window.__ModuleLoader__.load({id, factory})` + `ctx.slots.*`）。

**转换（adaptation）**：把一个 dsh 插件包变成 `packages/plugin-<name>/`——宿主半按大罗插件 API 重写、
客户端半按车道处理，带 `upstream` 元数据、许可头注与 README 差异表。

**源形态（车道）**：A 页面脚本 / B 客户端组件 / C 宿主能力 / 混合。

**转换报告**：`scripts/adapt-dsh-plugin.ts scan` 输出的 JSON（每个插件一份）。

_Avoid_：把「扫描器判出的源形态」当成「必须原样照搬的形状」——转换允许**降车道**（见决策 3）。

### 决策 1：三条车道的判据**机器可判**，且扫描器是唯一入口

判据只认**磁盘上的静态文本**（不执行插件、不 import 它）：

| 车道 | 判据 | 转大罗的动作 |
|---|---|---|
| **A 页面脚本** | 有客户端半，且 `__ModuleLoader__` / `ctx.slots` / `require('react')` 全零命中 | 宿主半重写为 `pluginPage`（script/assets/json）+ `pluginUi`；浏览器半作同源资产 |
| **B 客户端组件** | 客户端半出现 `__ModuleLoader__` / `ctx.slots.*` / `require('react')` | 需要客户端运行时（`spec/plugin-client.md`）；slot 名走映射表；locale/theme 适配 |
| **C 宿主能力** | **有宿主半**（`exports['.']` 可读）——dsh 的 `apply(ctx)` 与大罗插件 API 不同，一律要重写/适配 | 判子类：C-有依赖（用了 dsh 宿主服务或 `@deepseek-ai/*`）⇒ 需要宿主能力接缝；C-无依赖 ⇒ 按大罗插件 API 重写入口（最便宜） |
| **混合** | 同时命中 A/B 与 C | 分面推进（先 C 能跑，再补 A/B） |

**为什么 C 的条件是「有宿主半」而不是「用了 dsh 服务」**：`dsh-codewave-gateway` 的宿主半只有 124 行、
一个 dsh 服务都没用，但它仍然要按大罗插件 API 重写（`spawn` 子进程 + 生命周期在 `apply(ctx)`）——
把它判成「无车道」会让人以为不用动它。子类区分只影响**成本**，不影响「这一半要动」。

**已知边界（如实记）**：动态 `require`、字符串拼服务名、压缩/混淆后的客户端 bundle 判不出来 ⇒
报告里只给「无映射」让人看，**不猜**。

### 决策 2：扫描器契约（`scripts/adapt-dsh-plugin.ts`）

- 用法：`node scripts/adapt-dsh-plugin.ts scan <插件目录…> [--json]`。
- **只读、不执行插件**：读 `package.json` 与两个入口文件文本；所有判定见决策 1 的写法清单。
- 报告字段（JSON）：`目录/包名/版本/许可/是dsh插件/清单问题/dsh引擎/宿主面{入口,行数,注入服务,查询服务,dsh导入}/
  客户端面{入口,行数,模块加载器,react,slot名,require面}/车道/缺口/残留{deepseek品牌,dswToken}`。
- **缺口**是报告的价值所在：按「dsh 宿主服务 → 大罗现状」映射逐条给（`agents → pluginHost.runs（缺）`），
  不认识的给「无映射：<名>（先按真实用法定接缝，不硬猜）」；B 类给「需要客户端插件运行时」；
  dsh 包导入逐条列出（必须换成大罗等价物）。
- 退出码：**0** 报告成功（无论车道）/ **1** 不是 dsh 插件包（缺 `package.json` 或没有 `dsh` 段）/ **2** 用法或路径错误。

### 决策 3：转换的硬规则

1. **参考不是依赖**：不得把 `@deepseek-ai/*` 写进 daluo 的 `dependencies`；宿主半里的 dsh import 必须换掉
   （扫描器会逐条列出）。注释只写「参考 dsh 的契约」，不写「与 dsh 一致」（`CLAUDE.md` 红线）。
2. **溯源与许可随代码**：`package.json` 带 `upstream{name,version,author,url,license,note}`；保上游许可头注
   （MIT/Apache-2.0 各自要求——Apache-2.0 还要 NOTICE/变更声明）；README 必须有「与 dsh 版的差异」表。
3. **允许降车道，但必须记录代价**：`dsh-boot-animation` 源形态是 B+C（React 设置卡片 + `webServer`），
   大罗版**降成 A**（页面脚本 + `pluginUi` 行）——差异表里写明「去掉了设置卡片/预览按钮/remux 按钮」。
   降车道不是省略，是**换一种实现并把丢失的能力写清**。
4. **每个转换都带「dsh 残留检查」测试**：`__ModuleLoader__` / `--dsw-` / `DeepSeek` 品牌字样不许出现在
   转换产物里（先例：`packages/plugin-boot-animation/test/boot-screen.test.ts`）；该测试要能红。
5. **真跑才算完成**：A 类按页面接缝判据（脚本注入时序/素材 Range/动态 JSON）；C 类按真实行为判据
   （会话日志/外部系统往返）；B 类（运行时建好后）按「组件真渲染 + 卸载清理 + 主题跟随」。
6. **服务映射表**（扫描器与 spec 同源；改动要同 commit）：

   | dsh | 大罗目标 | 现状 |
   |---|---|---|
   | `agents` | `pluginHost.runs`（注入用户消息 + 跑一轮） | 缺 |
   | `sessions` / `sessionTitle` | `pluginHost.sessions` | 缺 |
   | `settings` / `agentDefaultModel` | `pluginHost.settings` | 缺 |
   | `tools` | `pluginTools`（写侧已有，读侧缺） | 部分 |
   | `webServer` | `pluginHost.routes` | 缺 |
   | `commands` | `pluginHost.commands` | 缺 |

### 决策 4：执行顺序与「降车道」优先

**A → C → B**：A 已有两例成功（boot-animation、codewave 的宿主半归 C-无依赖）；C 先按**进程外桥**
（走 `daluo serve` 的 HTTP 面）交付 popo，再从真实消费面反推 `pluginHost` 的形状；B 等客户端运行时落地
（`spec/plugin-client.md`）后做 skin-center 试转。**不先造完整 `pluginHost` 再找消费方**——那会造出大而空的 API。

### 决策 5：转换产物必须跟得上上游

`upstream.version` 是判据的一部分：上游发新版时**重跑扫描器**（同一份判据），拿报告与上次对比，
只处理变化的面。转换脚本不自动改宿主半（见 Out of Scope），但报告必须能回答「这次上游改了什么面」。

## 实测（2026-11-20，本机）

| 插件 | 许可 | 源形态 | 两半行数（宿主/客户端） | 关键面 | 缺口数 |
|---|---|---|---|---|---|
| `dsh-boot-animation` 0.2.0 | MIT | **混合**（B+C） | 656 / 1007 | `webServer`；`__ModuleLoader__`+React | 4（**已按 A 降级转成** `@daluo/plugin-boot-animation`） |
| `dsh-codewave-gateway` 1.0.1 | MIT | **C-无依赖** | 124 / — | 零 dsh 服务/包 | 1（**已转** `@daluo/plugin-codewave-gateway`） |
| `dsh-popo-channel` 0.1.20 | MIT | **混合**（B+C） | 728 / 747 | `agents,sessions,webServer,sessionTitle,agentDefaultModel,settings,tools`；slot 3 | 9（**首攻**） |
| `@linxin666/dsh-client-ui-skin-center` 0.4.12 | **Apache-2.0** | **混合**（B+C） | 4117 / 6181 | `webServer`；`__ModuleLoader__`+React；`--dsw-` 650 处 | 5 |
| `dsh-qiuya-tools` 0.7.3 | MIT | **混合**（B+C） | 46 / 1694 | 11 个注入服务（含 `connection/sessionQuery/profileContext/llm/attachments/sessionProjections`）；slot 14 | 19 |

读数来源：`node scripts/adapt-dsh-plugin.ts scan <目录> --json`（2026-11-20 本机）。

### 2026-11-20 B 类第一笔：skin-center 的**皮肤资产**吸收（L1 token）

**结论先说**：`@linxin666/dsh-client-ui-skin-center`（0.4.12，Apache-2.0）**不能当 dsh 客户端插件直接跑**——
它的耦合不在 slot 层：宿主半用 `webServer.tapIndex` 改 index、契约层重映射整套 `--dsw-*` token、
设置走 dsh 的 settings slot、持久化走 `/api/skin-center/v2/active` remote、还有 DOM 语义适配器与
`hooks.mjs` 逃逸舱（读它的 README 与 `contracts/` 即知）。造一个能跑它的通用兼容 façade = 复刻 dsh
Web 运行时，超出「吸收插件」的合理成本。

**但它的皮肤是数据资产，可以吸收**：皮肤 = `skin.json` + `skin.css`（L1 token 重映射）+
`patches.css`（L3）+ 背景媒体 + 可选 hooks。L1 层只把 `--dsw-*` 换成另一套色板——大罗有自己的
token（`--bg/--panel/--text/--accent/…`），所以「转换」而不是「运行」：

- 新增 `scripts/convert-dsh-skin.ts`：读 `skin.json` + `skin.css`，按**显式映射表**（18 条）把
  `--dsw-*` 换成大罗 token，产出 `:root` / `[data-theme="dark"]` 两段 CSS；`var(--dsw-…)` 引用会被
  解析，解析不出的进「缺值」报告；**未映射 token 只报不猜**。
  **背景媒体也吸收**：有 `contributes.backgroundMedia` 时定义 `--dsw-skin-scrim: 1`（面板半透明、
  壁纸透出；没有则 0），并用 `--theme-json` 产出 sidecar（light/dark 的 `src`+`scrim` 渐变）。
- 仓库**不复制皮肤内容**：转换在用户机器上跑（输入是用户已装的皮肤目录，输出到用户指定路径）；
  `fixtures/plugins/dsh-skin-loader.ts` + `dsh-skin-client/client.js` 是消费端示例：扫描 `<skinsDir>/*.json`
  sidecar，`pluginPage.json` 给 CSS + 背景元数据，`pluginPage.assets` 把皮肤 `assets/` 挂成同源静态资源
  （`/plugin-assets/:id/:mount/:file` 只认一段文件名 ⇒ assets 子目录单独挂），客户端插件注入 `<style>`
  与固定壁纸层（跟随 `html[data-theme]` 切 light/dark 遮罩）。另有一条 `pluginUi` 行做**皮肤选择**
  （写插件自己的 `<skinsDir>/active.json`，0600）。
- 实测（本机 blue-fantasy 0.2.0）：映射 **18** 个 token、未映射 **70** 个（mask/按钮态/品牌层级等，
  大罗没有一一对应物）、丢弃规则 0（该皮肤 `skin.css` 只有 root/body 规则）、
  `patches.css`/`backgroundMedia`/`hooks.mjs` 三项**未吸收**（报告逐条列出）。
- 判据：`packages/core/test/scripts/convert-dsh-skin.test.ts` 6 例（映射/引用解析/light-dark/缺值/
  未映射/清单校验）；端到端（真 serve + 夹具）：`/plugin-client/manifest` 列出客户端模块、
  `/plugin-data/dsh-skin/theme.json` 返回转换后的 CSS。
- **L2/L3 也吸收**：非 token 规则不再丢弃，而是每条选择器强制作用域到 `html[data-dsh-skin="<id>"]`
  （客户端插件激活时置该属性、并把暗色镜像成 `body[data-ds-dark-theme]`）；规则内的 `var(--dsw-*)`
  改写成对应大罗 token（认不出的进报告）。**页面侧补语义属性**：大罗 DOM 现在输出
  `data-dsh-surface`（root/sidebar/conversation/composer/details/settings）与
  `data-dsh-part`（dialog/message-row/message-body/scrollport/composer-input/queue-dock/new-session），
  皮肤里针对这些锚点的 L2 规则才会命中；dsh 专属类名（`.aionui-*` 等）不命中大罗 DOM，**无害**。
  安全管线：`@import`/`@font-face`/外部或 `data:` URL 拒绝并计数；`@media`/`@supports` 递归作用域；
  `@keyframes` 保留。
- **设置页「皮肤」分区（2026-11-20）**：`spec/plugin-client.md` 新增 `settings.section` 槽位
  （条目带 `title`，设置页左侧导航出现「插件设置 → 皮肤」，内容区画插件自己的页面）。
  dsh-skin 客户端插件据此实现皮肤中心式页面：皮肤卡片（预览图 light/dark）+ **试穿 / 应用 /
  恢复默认 / 当前激活** 标记 + 两个滑杆（面板透明度 `--dsw-skin-scrim`、壁纸模糊）。
  试穿走每皮肤一个只读端点 `/plugin-data/dsh-skin/skin-<id>.json`（不落盘）；应用/恢复默认写
  `POST /plugin-ui`（`dsh-skin:active` 行）后刷新。
- **边界**：hooks（受信逃逸舱）与皮肤中心的**远程市场/下载**不吸收（要的话另立 P2b-2）。
  实测 blue-fantasy（完整版）：映射 23 / 未映射 65 / **作用域规则 103 条** / 安全拒绝 0 / 未解析引用 0；
  产出 CSS 25,253 字符，含 `[data-dsh-part="dialog"]` 与 `::-webkit-scrollbar-thumb` 规则。
- 实测（完整产物）：blue-fantasy 转换后 CSS 928 字符（含 `--dsw-skin-scrim: 1`）、sidecar 631 字节；
  真 serve 端到端：`theme.json` 返回 active/css/背景元数据，壁纸
  `/plugin-assets/dsh-skin/blue-fantasy-assets/whale-art.jpg` **200 + image/jpeg 214,984 字节（1920×1079）**。

## Testing Decisions

1. **扫描器夹具**（`packages/core/test/scripts/adapt-dsh-plugin.test.ts`，8 例）：A/B/C/混合四种车道、
   非 dsh 包与缺 `package.json`、残留计数、五个纯函数、CLI 退出码 0/1/2。
2. **已知答案对拍**：真机 5 个插件的读数写进上表（不依赖 CI 读仓库外目录）；扫描器改动后人工重跑对表。
3. **每个转换的判据**：按决策 3 第 5 条，每类车道各有一条「真跑」判据；残留检查测试必须能红
   （变异：把 `__ModuleLoader__` 塞回转换产物 ⇒ 用例红）。
4. **扫描器判据要能红**：把车道判据改成「恒 A」⇒ 混合/ C 夹具红；把退出码改成恒 0 ⇒ CLI 用例红
   （commit message 附变红记录）。

## Out of Scope

1. **自动改写宿主半**：服务语义（谁该拿哪个服务、失败怎么报）要人判；扫描器只出报告。
   自动生成骨架可以后续做，但它不改变「宿主半由人重写」这条。
2. **执行/沙箱跑 dsh 插件**：扫描器只读文本；不 import、不 spawn。
3. **HMR / 热重载**：迭代先靠刷新页面 / 重新装配（见 `spec/plugin-page.md` Out of Scope 7）。
4. **把 dsh 运行时装成大罗依赖**（vendoring）：兼容层自研。
5. **远程插件市场 / 在线安装**：先本地目录 + `daluo.plugins.ts`。

## 演进

> 新建 spec，暂无迁出记录。后续每笔转换（popo / skin-center / qiuya）与客户端运行时落地时，
> 在本节追加「改了什么 / 实测读数 / 哪条判据变红」。

### 2026-11-20 切片 1：popo-channel 配置与状态面

- 新增包 `packages/plugin-popo-channel`（19 例测试）：6 行设置（`text`/`secret` 两种新 kind 的
  **第一次真实使用**——2026-11-20 扩的行类型先被 popo 吃上）、只读状态 JSON
  （`pluginPage.json`，`phase: config-only`、不含凭据/正文）、配置文件 `<userConfigDir>/popo-channel.json`
  （XDG 规则、原子写 0600、坏文件回退不覆盖）。
- 车道读数（本机扫描器）：popo 源形态 = **混合（B+C）**，9 个缺口；切片 1 **只落 C 的配置面**，
  传输/会话/审批/工具留在切片 2–4。降车道与「先配置面」的顺序见决策 4（不先造大而空的接缝）。
- 与 dsh 版差异逐条写在包 README；**切片 1 未搬上游代码**（传输层移植在切片 2，届时保留 MIT 头注）。
- 判据：`packages/plugin-popo-channel/test/` 19 例（config 7 / status 3 / plugin 6 / 真装配 3），
  其中真装配走 `assembleDecisionContext` 真注册表，写凭据后落盘 0600、状态变 `configured`、
  状态 JSON 搜不到明文。

### 2026-11-20 切片 2：长连接 + 回合桥（popo-channel）

- **收**：移植上游 `lib/stomp.js` / `lib/popo-ws.js` / `lib/popo-crypto.js`（AES 解密），TS 化并注入
  `WebSocket`/定时器——握手 `token → onceToken → wss/stomp → CONNECT → SUBSCRIBE`、退避重连、同
  `messageId` 去重、30 分钟旧消息丢弃。
- **跑**：进程外桥 `POST /chat`（决策 4 的选择；与产品同一套工具/策略/日志），拿 `reply + logFile`。
- **回**：回复发回原会话；超 3000 字符按码点切片。
- **续跑**：POPO 会话 ↔ `logFile` 映射落 `<userConfigDir>/popo-channel-state.json`（原子写 0600、
  坏文件不覆盖、>16 条淘汰最久未用）；同一会话串行、不同会话并行。
- **状态面**：阶段从 `config-only` 升级为运行时真值（`disabled/unconfigured/connecting/connected/
  reconnecting/error`），`connection` / `chats` / `lastError` 真填充；凭据与正文仍不回显。
- 判据：`packages/plugin-popo-channel/test/` **48 例**（假 fetch / 假 WebSocket / 假定时器，离线）；
  `npm run typecheck` exit 0；check:lint、check:budget 绿。
- **尚未做**（切片 3+，README 逐条列了）：webhook 回调、会话指令、审批转发、图片/文件、访问控制、
  agent 工具。
- **切片 3（2026-11-20）：会话指令 + 审批/提问转发**：只认 `/help` `/new` `/stop` `/status`；
  审批转发走 `GET /events` SSE（回合中 `ask/requested` → POPO 文本+编号选项 → `POST /answer`），
  命令/应答不进串行队列（防自锁）；新会话先起名再跑，事件流从回合第一刻就能订；状态面加 `pending`。
  判据：包内 56 例（新增 bridge 6 / SSE 2）。**仍未做**：webhook 回调、/model 等更多指令、e2e 审批卡片、
  图片/文件、访问控制、agent 侧工具。
- **切片 3 真跑验收（2026-11-20，装进真实 profile）**：插件条目进 `~/.config/daluo/plugins.ts`、
  凭据进 `~/.config/daluo/popo-channel.json`（0600）；serve 3000 上 `connected`。活体两条：
  `ask_user_question`（kind=question，4 选项）→ POPO 收到问题 → 用户选 → `ask/answered(answer+selected,
  reason=user)` → 回合继续；会话切 `read-only` 后副作用 bash → `ask/requested kind=permission`
  （permissionOptions）→ 用户回 1 → `ask/answered optionId=allow-once` → 执行；随后读工作目录外文件再次确认
  → 放行 → 最终回复。测试后档位切回 danger-full。暴露一条 UX 缝：`/he;p` 拼错被当普通提问（记进 TODO 的
  近似命令提示）。
- **真跑验收（2026-11-20，活体）**：隔离实例（`daluo serve 3917`，`DALUO_PLUGINS_FILE` 指向临时配置，
  凭据只在 /tmp 0600 文件）→ 长连接 `connected`（robotUid `fa6dbd3b@app.robot.popo.com`）→
  用户在 POPO 私聊发「你好，报一下你现在用的模型」→ 状态面 `chats` 出现映射
  （`1:wb.zhangzhi05@mesg.corp.netease.com` → `s-1795150747349.jsonl`）→ 大罗会话日志 `message/user` +
  tool 往返 + 最终 `message/assistant` → POPO 收到回复（`lastError` 空，出站发送成功）。
  测试产物已清理；仓库内无凭据（grep 0 hit）。**边界如实记**：测试 serve 继承了我所在 DSH 会话的环境变量
  （`AGENT_MODEL`/`DSH_*`），所以那一轮回答里出现了「运行在 DeepSeek Harness 里」——那是测试环境串味，
  不是大罗的自述；真实部署用你自己的 `daluo serve` 环境即可。

### 2026-11-20 dsh 版 POPO 的「设置页」也搬过来了

对照 dsh 的 POPO 设置页（凭据表单 + 运行状态）：popo-channel 插件新增客户端模块
`client/page.js`，经 `settings.section` 槽位注册「POPO 机器人通道」分区。数据面**没有新开接缝**：
读 `GET /plugin-ui`（设置行）+ `GET /plugin-data/popo-channel/status.json`（运行状态），写走既有
`POST /plugin-ui`（宿主转发到插件 `set()`，配置原子写 0600 并自动重配连接）。secret 行只显示
「已设置（留空不修改）」，不回显明文。**未搬**：dsh 页里的 webhook 回调开关（大罗切片 3 未接）。

### 2026-11-20 组件重置层：皮肤的全局 `:focus-visible` 不要套到输入卡

用户反馈「清缓存后蓝色选中框还在」：skin-center 的 `patches.css`（L3）里有一条全局
`:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }`，转换后作用域是
`html[data-dsh-skin] :focus-visible`（特异性 0,2,0），**盖过了**大罗输入卡自己的
`.composer textarea { outline: 0 }`（0,1,1）⇒ 输入卡聚焦又出现蓝框。

处置：皮肤 CSS 之后追加一层**组件重置**（与皮肤同一个 `<style>`，靠后加载 + 特异性更高）：
`html[data-dsh-skin] .composer textarea:focus(-visible) { outline: none }`（input 同理）。
口径：皮肤可以改配色/背景/L2-L3，但**大罗刻意不要焦点框的组件**由这层收回——不是把皮肤的
无障碍规则全删掉（其它元素的 `:focus-visible` 保留，那是皮肤的意图）。

### 2026-11-20 皮肤中心（设置页）增强

对照 dsh skin-center 的设置页，把能真实生效的控件补齐（沿用「不做空壳」：每个控件都接真 CSS/行为）：

- **皮肤中心总开关**（`localStorage: daluo.dsh-skin.enabled`）：关掉整层不画（清 style/背景/属性），
  但设置保留；重新打开立即恢复当前皮肤。
- **主题预览 亮色/暗色**：卡片预览图在 `previewLight` / `previewDark` 间切换（sidecar 自带）。
- **滑杆**（真实生效）：
  · 背景遮挡 → `--dsw-skin-scrim`（面板透明度）；
  · 空对话背景模糊 / 有对话背景模糊 → 壁纸层 `filter: blur()`，按「会话里有没有 `.turn` 行」二选一；
  · 输入卡模糊 → 给 `.composer` 元素挂 `backdrop-filter`（0 = 清掉）。
  · **气泡不透明度未做**：大罗消息区没有"气泡底"这层元素，做成滑杆就是空壳，故不放（dsh 那套靠
    皮肤自己的气泡 class）。
- **动作**：验证完整性（重读 theme.json，报皮肤套数/CSS 字符数）、全部更新（重读目录并重套用）、
  全部卸载（写 `active: off` 后刷新）。
- 试穿不落盘、应用写 `POST /plugin-ui`、恢复默认不变。
