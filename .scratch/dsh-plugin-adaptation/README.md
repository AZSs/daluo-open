# dsh 社区插件 → 大罗插件：吸收方案（2026-11-20）

> 状态：**方案稿（待 spec 化）**。用户口径（2026-11-20）：
> ① 桌面端要**快速迭代插件**、吸收 dsh 开源社区插件、**顺利转换**成大罗插件；
> ② 拍板：**授权自研「客户端插件运行时」+ dsh 兼容 façade**（推翻 `spec/plugin-page.md` Out of Scope 1 的
> 「不做 dsh 式客户端插件体系」——但**运行时自研**，不 vendored dsh 实现，见 §9 红线）；
> ③ 首个转换目标：**popo-channel**（先宿主桥 + 设置行）。

## 1. 问题

- 今天转一个 dsh 插件是**手工活**：`dsh-boot-animation`（2026-11-02）与 `dsh-codewave-gateway` 两例都是手写宿主半 + 逐条差异表；没有扫描、没有骨架、没有回归清单。
- 社区插件有三种形态，大罗现有接缝只覆盖其中最便宜的一种（页面脚本）。
- 「快」不只是转换快，还包括**装上/改完看到效果快**：现在必须手改 `daluo.plugins.ts` 并重启。

## 2. 现状盘点（本机真实安装的 dsh 社区插件）

证据：`~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` + `~/dsh-plugins/*/package.json`。

| 插件 | 版本/来源 | 形态 | 大罗现状 | 转换车道 |
|---|---|---|---|---|
| `dsh-boot-animation` | 0.2.0，lxj5820，MIT（`~/dsh-plugins/dsh-boot-animation`） | 页面脚本（浏览器半是独立 JS） | **已转** `@daluo/plugin-boot-animation`（`upstream` 字段 + README 差异表） | A ✅ |
| `dsh-codewave-gateway` | 1.0.1（本地 tgz） | 宿主半（spawn 本地代理 + provider 引导） | **已转** `@daluo/plugin-codewave-gateway`（README「与 dsh 版的差异」） | C ✅ |
| `dsh-popo-channel` | 0.1.20（`~/dsh-plugins`） | 宿主桥 `index.js` 728 行 + `lib/*`（POPO API/WS/STOMP/审批/通知）；客户端面板 `client.js`（slot `plugins.bundle.config`、`plugins.row.config`） | 未转 | C + A/B **首攻** |
| `@linxin666/dsh-client-ui-skin-center` | 0.4.12（profile 装的是 npm 包） | 纯客户端组件：`lib/client.js` 6180 行，`inject` 5 个 dsh client 包（remotes/locale/ui-renderer/ui-settings/ui-theme） | 未转 | B |
| `dsh-qiuya-tools` | 0.7.3（`^0.7.3` 依赖） | 客户端组件 + 宿主工具；`inject` 9 个 dsh client 包（chat/conversation/session/workspace/user-questions/sidebar-right/resources…） | 未转 | B + C |

## 3. dsh 插件契约实测

- **清单**：`package.json` 的 `dsh.bundle.patch`（`cordis.patch.yml`，`insert` 一行 `{id,name}`）+ `dsh.client`
  （`{platform:'web', immediately?, inject?:[包名…]}`）+ `exports['./client']` + `locale/`、`icon.svg`、`docs/DETAIL.md`；
  版本闸 `dsh.engines.dsh`（实测 skin-center 要求 `>=0.2.1-rc.3`）。
- **宿主半**：`export function apply(ctx)`，可选 `export const inject = [...]`；实测 popo 注入
  `['agents','sessions']`，并在运行中 `lookup(ctx,'sessionTitle'|'agentDefaultModel'|'settings'|'tools'|'webServer')`；
  配置用 `@deepseek-ai/schemastery`；`ctx.effect/ctx.on/ctx.inject` 是生命周期与事件面。
- **客户端半**：`window.__ModuleLoader__.load({ id, factory(require) { const React = require('react'); … } })`；
  `factory` 返回 `{ inject: ['slots'], apply(ctx) { ctx.slots.inject('<slot>', () => ctx.slots.register({name,id,order}, Component)) } }`；
  实测 popo 用的 slot 是 `plugins.bundle.config` / `plugins.row.config`（插件详情页/插件行配置），
  官方模板示例是 `conversation.composer.dock`；dsh 侧 slot 清单与渲染器在 `dsh-client-ui-renderer` 等包里。
- **依赖面**：客户端 `inject` 的 dsh client 包（remotes / locale / ui-renderer / ui-settings / ui-theme / chat /
  conversation / session / workspace / …）——**兼容层的真实工作量在这里**，不是 `__ModuleLoader__` 那 5 行。

## 4. 大罗现有接缝与三个缺口

**已有**（都有实现与 spec）：

| 接缝 | 位置 | 能给插件什么 |
|---|---|---|
| 宿主插件（cordis 条目） | `spec/plugin-system.md`；`packages/core/src/plugin/` | `apply(ctx)`、决策点 `ctx.on('tools/pre-execute'…)`、生命周期、服务注入 + 装载审计（active/failed/pending） |
| `pluginUi` | `spec/plugin-ui.md`；`plugin/ui.ts` | 设置页插件行（`toggle`/`select`，宿主渲染，值由插件 `get/set`） |
| `pluginPage` | `spec/plugin-page.md`；`plugin/page.ts` | 同源 `script` / 素材挂载（Range）/ 动态 `json`——**已证明能承载 dsh 页面脚本类插件** |
| `pluginTools` | `spec/plugin-tools.md`；`plugin/tools.ts` | 插件贡献模型工具（撞名抛错；`readOnly`/`external` 必填） |
| 插件管理页 | `packages/server/src/plugin-management.ts` | `GET /plugins`（审计行/贡献面）、`POST /plugins/toggle`——**关闭即时重新装配，不重启** |

**缺口**：

1. **B 类：没有客户端组件运行时**。大罗页面只接「同源脚本/素材/JSON」，没有 slot、模块表、React 组件注册；
   `spec/plugin-page.md` Out of Scope 1 明确不做 dsh 式客户端插件体系（本次用户授权推翻，运行时自研）。
2. **C 类：插件拿不到宿主能力**。大罗插件能拿到的只有三个注册表 + 决策点事件 + hook；**没有**
   sessions/agents（建会话、注入用户消息、跑回合、取回复）、settings 读取、审批通道、HTTP 路由注册、会话事件订阅。
   dsh 插件恰恰大量用这些（popo 第一行就是 `inject = ['agents','sessions']`）。
3. **迭代环路**：没有 `daluo plugin add/list/dev`，没有文件监听——转换完还得手改配置 + 重启进程。

## 5. 三条转换车道（判据写死）

| 车道 | 判据（怎么算这一类） | 转换动作 | 成本 |
|---|---|---|---|
| **A 页面脚本** | 浏览器半是独立 JS（不 `require` React、不注册 slot、`__ModuleLoader__` 零命中） | 宿主半重写为 `pluginPage`（script/assets/json）+ `pluginUi` 行；浏览器半原样作同源资产 | 低（已通两例） |
| **B 客户端组件** | 客户端半含 `__ModuleLoader__.load` + `ctx.slots.*` + `require('react')` | 包装成大罗客户端插件（§6.1）；slot 名走映射表；locale/theme 适配 | 高（一次性建运行时，之后每个较便宜） |
| **C 宿主能力** | 宿主半 `inject`/`lookup` 了 dsh 服务（agents/sessions/tools/webServer/settings…） | 按 §6.2 映射表重写宿主半；纯协议/工具代码可搬 | 中（每个手工，路径固定） |
| 混合 | A/B/C 的组合（popo = C+A/B，qiuya = B+C） | 分片：先 C/A 能跑，再补 B | — |

## 6. 要补的三块（按阶段）

### 6.1 客户端插件运行时 `plugin-client`（B 类；用户已授权）

- **形态**：浏览器端**自研**运行时，由宿主页面（`packages/web`）在启动时装配：
  ① 模块表（`react` 单例由宿主提供，插件不得自带 React）；② 同源 ESM 入口加载器（URL 来自 `pluginPage.assets`，
  CSP `script-src 'self'` 不变）；③ slot 注册表（宿主定义 slot 名与 props；插件只注册组件，不碰 app root/DOM）。
- **兼容 façade（只覆盖 dsh 插件实际用到的面）**：
  - `window.__ModuleLoader__.load({id, factory})` → 映射到运行时自研的 `load`；
  - `ctx.slots.inject(name, fn)` / `ctx.slots.register({name,id,order}, Component)` → 映射到 slot 注册表；
  - `require('react')` → 宿主 React 单例；`require('<dsh 包名>')` → **受控白名单**（见 §6.4）；
  - `ctx.locale` / 主题 token：dsh `--dsw-*` → 大罗 CSS 变量映射；locale 字典并入宿主 i18n 面（只读）。
- **不做**：HMR（先刷新页面）、远端/CDN 加载、跨插件私有 API、插件改 app root/DOM、假装沙箱。
- **版本闸**：`dsh.engines.dsh` 不满足 ⇒ 转换阶段拒绝并在报告里点名（不静默降级）。
- **验收**：组件真渲染进指定 slot；卸载后监听/timer/样式清理干净（正反两测）；主题切换跟随；CSP 与无插件时逐字相同（阳性对照）。

### 6.2 宿主能力接缝 `pluginHost`（C 类）

- 面向插件的最小服务面：`sessions`（建/读/列）、`runs`（注入用户消息、订阅流式输出、中断）、
  `approval`（发起 ask）、`settings`（读当前设置，只读）、`routes`（注册 HTTP 路由，带认证围栏）、
  `events`（订阅**会话事件**，如 `tool/result`、`ask/requested`）。
- 与 dsh 的映射（供转换器生成「缺口报告」）：

| dsh | 大罗目标 | 现状 |
|---|---|---|
| `ctx.inject(['agents'])` / `ctx.get('agents')` | `pluginHost.runs`（注入消息 + 跑一轮） | **缺**（核心有 `AgentRunner`，未暴露给插件） |
| `ctx.get('sessions')` / `sessionTitle` | `pluginHost.sessions`（读会话/标题/投影） | **缺** |
| `ctx.get('settings')` | `pluginHost.settings` 或设置文件读 | **缺**（设置只在核心/CLI 读） |
| `ctx.get('tools')` | 已有 `pluginTools`（写侧）；读侧（列工具）**缺** | 部分 |
| `webServer.register(...)` | `pluginHost.routes`（server RouteDef 注册） | **缺**（`pluginPage` 只给三类固定端点） |
| `ctx.on('session/event')` | `pluginHost.events` | **缺** |
| `approval` 相关 | 复用大罗 ask/answer 事件通道 | **缺**（`ask-routes` 只服务页面） |

- **顺序建议**：不要先造完整接缝——先按 popo 的真实需要做**进程外桥**（§7），把 `pluginHost` 的形状
  从真实消费面反推出来，再内联；否则容易造一个大而空的 API。

### 6.3 转换工具链（P0）

`scripts/adapt-dsh-plugin.ts`（子命令，纯函数可测，退出码 0/1/2）：

- `scan <dir>` → 报告：清单字段；A/B/C 分类建议；客户端半入口与 `__ModuleLoader__`/`ctx.slots` 用法；
  `require(...)` 面；宿主 `ctx.*` 服务面（去重计数）；`dsh.engines`；上游许可/upstream；大小行数；
  以及「大罗缺口清单」（对 §6.2 映射表逐项判）。
- `scaffold <dir>` → 生成 `packages/plugin-<name>/` 骨架（`package.json` 带 `upstream` + MIT、
  `src/index.ts`（`pluginPage`/`pluginUi` 空壳）、`src/client/` 资产位、`test/`、README 差异表模板）。
- `verify <dir>` → dsh 残留检查（`__ModuleLoader__`、`--dsw-`、`dsh`/DeepSeek 品牌字样、上游头注）、
  `upstream` 版本记录、按车道的判据 checklist。
- 复用两例现成体例：boot-animation 的「dsh 专属标记不许回来」测试 + `upstream` 字段 + README 差异表。

### 6.4 依赖白名单 / 静态闭包

dsh 社区插件常把依赖打进自己包里（skin-center 自带 cosmokit/schemastery）。转换时**只允许**：
① 零依赖或 Node 内置；② 声明进 `upstream.dependencies` 的**纯工具**依赖（逐条审）；③ 宿主提供的 `@daluo/*`
（类型面 `import type` 或运行时服务）。**禁止**把 dsh 包（`@deepseek-ai/*`）写进 daluo dependencies——
那是把参考当基座（`CLAUDE.md` 红线）。

## 7. popo-channel 转换设计（首攻）

**dsh 面盘点**（`~/dsh-plugins/dsh-popo-channel`）：`index.js` 728 行 + `client.js` + `lib/*`（popo-api / popo-ws /
stomp / popo-crypto / popo-webhook / markdown / notify / outbox / approval / approval-callback / approval-token /
config / debug-log / status-schema），合计约 5.9k 行；宿主注入 `agents`/`sessions`，运行中用
`sessionTitle`/`agentDefaultModel`/`settings`/`tools`/`webServer`；`ctx.effect/ctx.on/ctx.inject`；配置是
schemastery schema；HTTP 端点 `/popo/panel/status` + webhook 回调；审批走 POPO 卡片 + 签名回调。

**大罗映射**：

| popo 的 dsh 面 | 大罗落法（切片1：进程外桥） | 备注 |
|---|---|---|
| 传输/协议（api/ws/stomp/crypto/webhook/markdown/outbox/status） | 原样搬（纯 Node）；配置从 schemastery 改成大罗插件 config + 设置行 | 无 dsh 依赖 |
| agents/sessions（收消息→建会话→跑回合→取回复） | **经 daluo server HTTP**：`/chat`（发用户消息、流式）+ `/events`（订阅）+ `/queue` + `/interrupt`；会话标识用 daluo session 文件/`sessionId` | 要求 `daluo serve` 在跑；比内联接缝先落地 |
| settings / 模型选择 | `pluginUi` 行（现有的 toggle/select）+ 插件自己的配置文件（0600） | **凭证输入是缺口**：`pluginUi` 只有 toggle/select，没有 text/secret 行——见「待决」 |
| `webServer.register` 的 `/popo/panel/status` | 用 `pluginPage.json`（`GET /plugin-data/<id>/<name>`）暴露状态 | 已具备 |
| 面板（slot `plugins.bundle.config` 的 React 组件） | 切片1：`pluginUi` 行 + 状态 JSON；切片2：B 类运行时后还原面板 | — |
| `popo_channel_status` / `popo_send_message` 工具 | `pluginTools` 注册（`readOnly`/`external` 显式声明） | 已具备 |
| 审批（ask → POPO 卡片 → 回调） | 切片3：订阅 daluo `ask/requested` 事件 → 发卡片 → 回调 `/answer` | 需要 events 读侧（§6.2） |

**切片计划（每片独立验收）**：
1. 包骨架 + 配置/设置行 + 状态 JSON（无外部连接也能装、不崩）。
2. 传输桥移植（长连接 + webhook）+ 收消息 → daluo 跑一轮 → 回帖（**真跑证据：会话日志 + POPO 回帖截图**）。
3. 审批通道（daluo ask → POPO 卡片 → 回调）。
4. 工具注册（status/send）。
5. 面板（等 §6.1 运行时）。
6. 回归：断线重连、token 过期、超长消息、错误如实上报。

## 8. 快速迭代环路（「快」的另一半）

- `daluo plugin add <dir|tgz>` / `list` / `remove`：写 `~/.config/daluo/plugins.ts`（原子写、重复 id 报错），
  不再手改；复用现有装载审计报告「active/failed/pending」。
- `daluo plugin dev <dir>`：宿主半文件监听 → 失效装配缓存 / 提示重启（**不假装 HMR**，先如实）；
  页面半（`pluginPage` 脚本）**刷新页面即生效**（装配缓存失效后 `GET /` 现算）。
- 设置行的值每次现问 `get()`，刷新即生效（现有行为，`spec/plugin-ui.md` 决策 5）。

## 9. 红线 / 许可 / 验证

- **参考不是依赖**：不把 `@deepseek-ai/*` 写进依赖；兼容层自研；注释只写「参考 dsh `<tag>` 的契约」，
  不写「与 dsh 一致」（`CLAUDE.md` 红线）。
- **MIT 与溯源**：保留上游 MIT 头注、`package.json` 的 `upstream`（名/版本/作者/仓库/许可）、README「与 dsh 版的差异」表；
  机械转换只限类名前缀/变量前缀（沿用 `spec/web-desktop.md` 的边界）。
- **验证**：每片按车道判据 + 「dsh 专属标记不许回来」测试（先例 `packages/plugin-boot-animation/test/boot-screen.test.ts`）
  + 真跑证据（会话日志、POPO 往返截图；不看 stdout 自述）。
- **闸**：转换器与残留检查若新增闸，按「规则必红过」附违规样本变红记录。

## 10. 阶段与验收

| 阶段 | 交付 | 验收判据 |
|---|---|---|
| **P0** | `spec/dsh-plugin-adaptation.md` + `scripts/adapt-dsh-plugin.ts scan` + 对 3 个未转插件出报告 | 报告能正确分类 5 个插件；对 boot-animation/codewave 两例已知答案对齐；扫描器有红/绿夹具 |
| **P1** | popo 切片 1–2 | POPO 里发一条 → daluo 真跑一轮 → POPO 收到回复；daluo 日志有 `message/user`/`message/assistant` |
| **P2** | 客户端插件运行时 + skin-center 试转 | skin-center 的 skin 在页面真渲染、可切换、卸载清理干净；CSP 不变 |
| **P3** | qiuya-tools + `plugin add/dev` | 工具可用 + 装/卸/改一步到位 |

## 11. 已拍板（2026-11-20 用户回答）

1. **凭证输入：需要扩** ⇒ `pluginUi` 已扩出 `text` / `secret` 两种行（**已落地**，见下）。
   语义：`secret` 宿主不回显明文（`value` 恒空、只有 `configured`）、回执不含明文、空串=清除、上限 4096。
2. **使用的是 web 端** ⇒ popo 桥按「进程外桥 + `daluo serve` 常驻」交付成立；TUI 场景后置。

### P0 已落地（2026-11-20）

- `spec/dsh-plugin-adaptation.md`（proposed）：A/B/C 车道机器判据、扫描器契约、溯源/许可/降车道规则、
  dsh→大罗服务映射表 + 5 个本机插件实测表。
- `scripts/adapt-dsh-plugin.ts scan`：只读扫描（不执行插件），输出两半静态面 / 车道 / 缺口 / 残留；
  退出码 0/1/2；8 例夹具测试 + 变异 2/2 真红。
- 读数落 `scan-2026-11-20.json`：boot-animation 源混合（已按 A 降级转成）、codewave=C-无依赖（已转）、
  popo=混合 9 缺口（首攻）、skin-center=混合 5 缺口（Apache-2.0）、qiuya=混合 19 缺口。

### 本笔落地的第一块（2026-11-20）

- `pluginUi` 扩 `text`/`secret`（`packages/core/src/plugin/ui.ts`）+ **web 渲染补回**
  （`packages/web/src/components/PluginSettings.tsx` 的「插件设置」区块；`pluginUiForm.ts` 纯函数）。
- 顺带修一处真缺口：P6 换 React 外壳后旧页 `#plugin-rows` 被删，`/plugin-ui` **一度没有任何 UI 消费方**
  （端点与判据还在）——本笔把渲染补回设置页。
- 验证：core `test/plugin/ui.test.ts` 11 例 + web `test/pluginUiForm.test.ts` 5 例绿；
  `npm run typecheck` exit 0；`check:lint` / `check:budget` 绿；server `test/plugin-ui.test.ts` 6 例绿。
- spec 同步：`spec/plugin-ui.md` + `spec/plugin-ui-history.md`（§3）；`TODO.md` 已登记。

## 12. 未核实（诚实边界）

- dsh 客户端运行时（`dsh-client-modules` 的 module table/bundle route/index tap、`__DSH_BOOT__` 形状）只从 dsh-doc
  的模板与本地插件反推，**未逐行读 dsh-client-modules 源码**——B 类设计落地前必须先实读（读安装目录里的包）。
- 大罗 server `/chat`、`/events` 的流式协议细节（popo 桥要用）未逐条核。
- skin-center 6180 行 `lib/client.js` 的依赖面未逐项展开；qiuya 9 个 inject 的消费点未展开。
- 各社区插件的上游仓库/许可需逐个核（popo/skin-center/qiuya 目前只看到本地包与本机 profile）。
