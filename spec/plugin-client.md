# 客户端插件运行时（自研）：同源 ESM + 槽位注册表

> 状态：**proposed（2026-11-20）**。用户 2026-11-20 拍板：
> 桌面端要快速迭代插件、吸收 dsh 开源社区插件；**授权自研「客户端插件运行时」+ dsh 兼容 façade**。
> 本 spec 只定**运行时与原生大罗契约**；dsh 兼容层（`__ModuleLoader__` / `ctx.slots` 映射 / dsh
> client 包注入）是下一步（`dsh-plugin-adaptation` 车道的 B 类），**不混进本片**。
> 边界来源：`spec/plugin-page.md` 的 Out of Scope 1（2026-11-02 曾定「不做 dsh 式客户端插件体系」，
> 本次用户授权只推翻「组件面」这一半；那条记录与理由保留）。

## Problem Statement

页面扩展今天只有三件事（`spec/plugin-page.md`）：同源脚本 / 素材挂载 / 动态 JSON。
它们能承载「启动动画」这类**脚本型**插件，但承载不了 dsh 社区插件的主流形态——**客户端组件**：
React 组件注册进 slot（`__ModuleLoader__.load` + `ctx.slots.register`），在聊天区/输入卡/设置页里画东西。
没有组件面，「吸收社区插件」就只能一个个重写成页面脚本，成本高且丢交互。

## Solution

### 领域语言

**客户端插件（client plugin）**：一个**同源 ESM 模块**，默认导出 `{ id, apply(ctx) }`。
`apply` 里用 `ctx.slots.register({slot, id, order?}, Component)` 往页面槽位注册 React 组件
（返回 disposer；模块也可整体返回一个 dispose）。

**槽位（slot）**：页面提供的一块具名位置（如 `conversation.composer.dock`），按 `order` 排序渲染；
没有条目时**不占位**（组件返回 null）。

**清单（manifest）**：`GET /plugin-client/manifest` → `{ modules: [{id, src}] }`，页面启动时拉一次。

_Avoid_：把「客户端插件」与「页面脚本」混为一谈——前者拿 React 与槽位注册表、在 React 起来之后加载；
后者 parser-blocking、早于 React 入口、没有 React 实例。两条接缝各自有明确用途。

### 决策 1：宿主接缝 = `pluginPage.clientModule({ id, src })`

- 形状：`{ id: string（段名规则）, src: string（同源绝对路径） }`——`src` 走**与脚本同一道门**
  （`pageScriptProblem`：必须 `/` 开头、拒 `//host`、拒 `..`/编码穿越、拒空白引号尖括号反引号）；
- 注册表语义与 script/asset/json 一致：重复 id 抛错、disposer 幂等、随装配生命周期消失；
- 载体新增 `GET /plugin-client/manifest`：读**同一份按根缓存装配**的 `listClientModules()`；
  装配失败如实回 500（不静默成「没有插件」）。

### 决策 2：页面运行时的加载顺序与失败语义

- 页面先渲染 shell，再 `void 启动()`；清单/模块失败**逐条**进 `失败` 清单并 `console.warn`，
  **一个坏插件不拖垮页面**，也不静默当成「没装插件」；
- 只 `import()` **同源 URL**；CSP `script-src 'self'` **一个字都不放宽**（动态 import 同受 script-src 管）；
- 不做 HMR：插件改完刷新页面；清单每次页面加载拉一次。

### 决策 3：React 单例由宿主给，组件只能画在槽位里

`apply(ctx)` 拿到的 `ctx.React` 是**宿主这同一个 React 实例**（插件不得自带/另引一份 React——
双实例会让 hooks 与 context 直接坏掉）。组件不能碰 app root、不能往 `document.body` 另起应用、
不能读别的插件的 DOM——与 dsh 的客户端插件纪律同一条（这里不是抄实现，是同一个约束下必然的结论）。

### 决策 4：v1 槽位清单（唯一来源）

| 槽位 | 位置 | 说明 |
|---|---|---|
| `conversation.composer.dock` | 会话页输入卡上方 | 徽章/提示/小工具这类低干扰展示 |
| `settings.section` | 设置页（左侧导航 + 内容区） | 插件自己的设置分区；条目**必须带 `title`**（导航文案），组件画在内容区 |

新增槽位必须同时改：页面组件（放 `<PluginSlot>`）、本表、以及运行时已知槽位常量
（`packages/web/src/pluginClient/slots.tsx` 的 `页面槽位`）。**不认识的槽位名不会显示**（运行时日志提示）。

### 决策 5：注册表语义（纯逻辑，可脱离 React 判据）

- 唯一键 = `slot + pluginId + id`；重复注册**抛错**（静默覆盖会让「这块是谁画的」失真）；
- 渲染顺序：`order` 升序，同 order 按注册顺序；`order` 缺省 100；
- 条目可带 `title`（`settings.section` 的导航文案）；不带 title 的条目在需要标题的槽位里退回 `id`；
- 订阅：注册/注销各 bump 一个版本号，React 用 `useSyncExternalStore` 订阅；
- 卸载：`apply` 返回的 dispose 或注册时拿到的 disposer，幂等。

### 决策 6：信任面（如实记，不假装隔离）

客户端插件与宿主侧插件是**同一个信任域**：装一个 daluo 插件 = 让它在本进程跑任意代码，
页面组件只是它的另一个执行面。本片没有沙箱、没有权限模型、没有 CSP 放宽；
「同源 ESM」限制的是**加载来源**，不是执行能力。边界与论证沿用 `spec/plugin-page.md` 决策 7。

## Testing Decisions

1. **宿主注册表**（`packages/core/test/plugin/page.test.ts`）：clientModule 注册/列出/注销幂等/
   重复 id 拒/`https://` 与 `//host` 与 `..` 拒；真装配里进 `asm.page.listClientModules()`。
2. **载体清单**（`packages/server/test/plugin-page.test.ts`）：装了模块 ⇒ `{modules:[{id,src}]}`；
   没装 ⇒ `{modules:[]}`（不伪造）。
3. **页面运行时**（`packages/web/test/pluginClient.test.ts`）：注册表排序/重复/订阅；运行时
   正常加载 + 坏模块隔离 + 清单失败如实进失败清单 + 模块形状校验。
4. **人工可见验收**：`fixtures/plugins/client-demo.ts`（宿主半）+ `client-demo-client/client.js`
   （浏览器半）——装进 daluo、刷新页面，输入卡上方出现「客户端插件已加载：client-demo」徽章。
5. **变异（判据必须能红）**：去掉 `clientModule` 的同源路径校验 ⇒ core 用例红；去掉运行时
   逐模块隔离（一个失败就 `return`）⇒ web 用例红。记录进 commit message。

## Out of Scope（本片不做，附理由）

1. **dsh 兼容 façade**（`window.__ModuleLoader__.load` / `ctx.slots.*` 映射 / dsh client 包注入 /
   `--dsw-*` 主题变量 / locale 适配）：下一步 B 类车道，单独 spec；**运行时是自研的**，dsh 只作契约参考。
2. **HMR / 热重载**：先刷新页面。
3. **第三方 CDN / 外部源组件**：CSP 与「同源 ESM」双重拒绝，永久不做。
4. **插件之间的 API / 隔离 / 权限**：同一信任域，不假装（见决策 6）。
5. **SSR**：页面是纯客户端渲染，不做。
6. **槽位动态清单下发**：v1 槽位名写死在页面里（`页面槽位` 常量），不做服务端配置。

## 演进

> 新建 spec，无迁出记录。dsh 兼容 façade 落地时在 `spec/dsh-plugin-adaptation.md` 的 B 类车道
> 与本文追加「映射表 / 兼容边界 / 实测读数」。
