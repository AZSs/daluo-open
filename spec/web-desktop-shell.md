# 桌面端壳（Electron）——换载体，不重写 UI

> 状态：**accepted（2026-11-27 用户拍板：不开端口 + 首发 macOS arm64）**。
> 范围清单与逐条归属见 `spec/web-desktop.md`（本 spec 只做**载体**这一层的设计，不重复功能清单）。

## Problem Statement

Web 端已经能跑（React/Vite 产物由 `@daluo/server` 托管），但用户要的是**桌面应用**：双击即开、
不依赖浏览器、不把 agent 的 bash/写权限暴露给本机端口。

「把 Web 端打包」有两种做法，成本差一个数量级：

1. **套壳 + 开端口**：Electron 窗口加载 `http://127.0.0.1:<port>`。传输零改动，但真的 bind 了 socket，
   本机任意进程都能访问这个带着 bash 权限的控制面（今天靠 launch token + cookie 挡）；
2. **套壳 + 换载体**：窗口加载自定义协议，请求在**进程内**转给 `createDaluoFetch`，不 bind 端口。

本 spec 选 2——原因是 daluo 的 server 早就把这两层拆开了：`createDaluoFetch(opts)` 返回
`Request → Response` 的句柄（`packages/server/src/server.ts:292`），`node:http` 只是它的一个适配器。
桌面端要做的只是**换一个适配器**，而不是新写服务端。

## 用户故事

- 作为**大罗用户**，我要一个双击即开、不需要浏览器、也不占用本机端口的桌面应用，以便在 macOS 上直接用完整的 Web 界面。
- 作为**维护者**，我要桌面端复用现有 server 句柄与前端产物，以便不为桌面重写一套会话/工具/界面。

## 验收场景

- AC-1：假设页面发 `app://daluo/<path>` 请求，当它被转交，则变成 `http://127.0.0.1/<path>`（Host 是 loopback、不带 Origin），从而通过服务端信任围栏。
- AC-2：假设原请求带方法/查询串/请求体，当转交，则三样原样过去；当响应回来，则状态码、头、体原样返回（含 POST JSON）。
- AC-3：假设响应体是流式的，当读它，则不被整体缓冲——后续块在流未结束时就能读到（SSE 依赖这条）。
- AC-4：假设请求的 URL 不是 `app://daluo/`，当进协议处理器，则一律拒绝、不交给服务端（它只服务本应用自己的 origin）。
- AC-5：假设导航到一个其它 URL，当导航锁生效，则不许离开 `app://daluo/`、一律不加载（外链交给系统浏览器）。
- AC-6：假设应用退出，当看宿主，则只 dispose 一次，且能关掉长连接（否则 SSE 让退出挂住）。
- AC-7：假设是打包态，当前端要目录，则解析到应用资源内的 `ui-web`；假设是源码态，则解析到 `packages/web/dist`。
- AC-8：假设 Electron preload 注入了桥，则它存在；假设桥的形状不对，则页面按“没有桥”处理（浏览器行为零变化）。
- AC-9：假设调用方是主窗口顶层文档，则允许做原生目录选择；当用户取消，则返回 `null`；当选中，则返回绝对路径；假设调用不可信，则**先拒且不弹窗**。
- AC-10：假设要解析壳资源（preload / splash / icon），当按目录找，则都在主进程同目录，dev 与打包态一致。
- AC-11：假设读到的窗口状态是坏的（坏 JSON / 缺字段 / 尺寸 ≤0），当要摆窗口，则**当没有状态**用地缺省（不拿半个状态去摆）。
- AC-12：假设外接屏拔掉后还原到屏幕外，当摆窗口，则**收回到某块可见屏内**；有重叠时只平移不改尺寸。
- AC-13：假设看应用菜单，则自定义项**每一项都有 click**、关键快捷键都在、编辑项走 `role`（不是英文默认菜单）。
- AC-14：假设没有东西在跑，当关窗口，则**不问**；假设有回合或后台任务在跑，则问一句并说清「几个什么 + 关掉会中断」。
- AC-15：假设什么都没有在跑，当看 Dock 徽标与托盘标题，则徽标**清空**、标题就是产品名（不挂一个 0）。
- AC-16：假设窗口在前台，当后台任务结束，则**不弹**通知；假设不在前台，则弹，且文案说清「哪个任务、结果如何」（失败不许写成完成）。
- AC-17：假设一个任务从「运行中」变成完成，则通知**一次**；假设它一直就是完成，则**不再通知**（每轮轮询都弹会变成骚扰）。
- AC-18：假设有托盘且不在退出，当关窗口，则**隐藏**（不销毁、也不问）；假设正在真退出，则走正常关闭流程。
- AC-19：假设打开过一个项目，当看菜单「最近项目」与窗口标题，则该项目**在首位**、标题带项目名；重复打开**不产生重复条目**、超过 10 条截断。
- AC-20：假设主进程自己发起内部请求（托盘轮询/切项目），当它到达服务端围栏，则**带 loopback Host、不带 Origin**（否则每条 403，而轮询会把 403 当成"没有数据"）。
- AC-21：假设要「在 Finder 中显示」的路径在工作区之外（含 `..` 逃逸、`/repo2` 这类前缀相似目录），则**拒绝**并说明拒的是哪个路径；界内的相对路径归一成绝对。
- AC-22：假设拖拽的 `text/uri-list` 里混着 http/data 链接、注释行、坏 URL 或整盘根，则只取**`file://` 的绝对路径**，其余丢掉。
- AC-23：假设 preload 只有 `pickDirectory`（老版本），则**它仍然是桥**；新能力缺失只是「这版不支持」，不许把目录选择一起废掉。
- AC-24：假设在 Web 载体（没有桥）拖入文件，则取不到绝对路径 ⇒ 走**原来的上传路径**（浏览器行为一个字不变）。
- AC-25：假设把路径追加进输入框，则每条一行、与前文换行隔开、同一路径拖两次**不重复**追加。
- AC-26：假设 `/tasks`/`/runs`/`/sessions` 任一条取不到或形状不对，则本轮轮询**整体放弃**（不刷新托盘/徽标、不推进"上一刻"），不许用 `0/[]` 顶替成"空闲"。
- AC-27：假设 URL 是 `app://daluo:8080/…`，则**不认**为本应用的源（按 WHATWG 它是另一个 origin）。
- AC-28：假设 IPC 调用来自**子 frame**（sender 与 URL 都对），则**不可信**（只有顶层文档算）。
- AC-29：假设目标经软链后真身在界外、或 `file://` 带主机名，则路径闸拒之。
- AC-30：假设把某个接线点（`will-navigate` / `protocol.handle` / `托盘` / `关窗时在跑`…）删掉，则**接线门**必须红并点名那一段。
- AC-31：假设 `spec/web-desktop.md` 的某行「现状」裸写「缺」（没有前置条件），则防漂闸**必须红并点名那一行**；假设某行声称「已有 `<端点>`」而服务端没有那条路由，则**必须点名那条谎**。
- AC-32：假设用共享清理删一个带嵌套目录的树，则删干净；路径不存在**不抛**（`force`）；同步/异步/批量三种形态都能用。
- AC-33：假设某测试文件**既起子进程**又**递归删目录**，则每一处递归删都必须带 `maxRetries`（或用共享 `清理`）；裸删**点名文件与那一次调用**。
- AC-34：假设本轮有成功的 `send_file`，则交付物行列出这些文件；`write_file`/`edit` **不进这一行**（那是回合改动卡的活）；失败/运行中的调用**不算交付**。
- AC-35：假设本轮没有任何交付，则交付物行**整行不画**；有交付则画摘要与**文件名**（不画整条路径）。

## Solution（决策）

### 决策 1：载体是 Electron + `app://daluo`（standard / secure / supportFetchAPI / stream）

- 自定义 scheme 在 `app.whenReady()` 之前用 `registerSchemesAsPrivileged` 注册为 **standard**，
  这样 `'self'` 是一个真 origin（CSP `script-src 'self'` / `connect-src 'self'` 照常成立）。
- `protocol.handle('app', …)` 把请求交给 `桌面请求()` 重写后，再交给 `createDaluoFetch` 的 `fetch`。
- **不选**「拦截 `http` 加载 `http://daluo.local`」：那条也能跑（探针验过），但它会**全局拦截所有 http**，
  每个非本应用的请求都要自己转发（多一层可能错的放行逻辑）；`app://` 只碰自己的 origin。
- 探针实测（2026-11-27，Electron 43.2.0 与 45.5.0 各一次）：`app://` 下 `EventSource` 正常工作，
  fetch 流分块也按 150ms 间隔递增到达。**这条推翻了「自定义 scheme 下 EventSource 必然不可用」的预判**，
  所以前端三处 `EventSource`（`packages/web/src/useThread.ts:95,129`、`components/dock/TerminalView.tsx:128`）
  **一个字都不用改**。

### 决策 2：请求重写是纯函数，信任围栏原样复用

`桌面请求(请求)` 只做三件事（可单测，不依赖 Electron）：

1. 校验 `url.protocol === 'app:' && url.host === 'daluo'`，否则返回拒绝（AC-4）；
2. 把 URL 换成 `http://127.0.0.1/<path>`，**重写 `host` 为 loopback、删掉 `origin`**——
   （`Request` 对象不经过网络层，undici **不会**自动补 Host；实测漏了它会让每个请求 403「缺少 Host header」）——
   信任围栏要求 Host 是 loopback、且不带跨站 Origin（`spec/web-transport.md` §2），
   而 `app://daluo` 不是 loopback 主机名，原样透传必然被 403；
3. 其余头原样保留（`content-type` / `accept` / `last-event-id` 都是业务语义），方法/body 透传（AC-2）。

**为什么不给 `app://` 加一条 trust 策略**：`PublicTrustPolicy` 的 `origin` 只接受 http(s)
（`resolvePublicTrust` 的 fail-loud 校验），硬塞非 http 来源等于把闸改成不认识的形状；
重写成 loopback 是**用服务端本来就会接受的形状**说话，闸的语义一点没动。

### 决策 3：身份是「本机操作员」，不启用 launch token / cookie

桌面载体的请求不可能来自别的进程（没有端口），再走一遍 token→cookie 只会在页面里多存一份凭证。
故装配时注入 `verifier: () => ({ principal: LOCAL_PRINCIPAL, via: 'local' })`，
与 `daluo web` 的本机免 token 形态（`spec/web-transport.md` §3 修订）同源。

### 决策 4：单实例、导航锁、外链出去

- **单实例**：第二次启动不新开进程，把已有窗口 `show()` + `focus()` 后退出（AC 之外的壳职责，冒烟验）。
- **导航锁**：`will-navigate` / `will-redirect` 只放行 `app://daluo/` 前缀；`setWindowOpenHandler`
  一律 deny，`http(s)` 外链交给 `shell.openExternal`（AC-5 的纯函数部分进单测）。
- **窗口**：`contextIsolation: true`、`nodeIntegration: false`、**一个最小 preload 桥**（决策 7）。

### 决策 5：宿主复用 serve 的装配，不复制接线

`startServeServer` 把「LLM、cwd、profile、planMode、env、技能根、压缩预算」拼成 options 后只做了
`createDaluoServer(options)` + `listen`。桌面端需要同一份 options 但**不要 listen**，所以抽出
`serveServerOptions(input)`（纯装配，不建 server），`startServeServer` 与 `createDesktopHost` 都走它。
复制一份必然 drift——本仓已有「同一旋钮两个入口两套待遇」的事故记录（`spec/plan-mode.md` 演进节）。

### 决策 6：打包 = CLI 同源构建 + Electron 资源

- host（`createDaluoFetch` 那半边）用 esbuild 产单文件：`@daluo/*` 与**纯 JS 依赖全 inline**，
  只留 `electron` 与可选原生依赖（`node-pty` 等）external——桌面端不依赖仓库外的 node_modules 布局；
- Electron 主进程单独 esbuild 成 CJS（`electron` external）；
- 前端产物来自 `packages/web/dist` → 应用资源 `Contents/Resources/app/ui-web/`（AC-7 的解析函数）；
- 首发 macOS arm64，**unsigned** `.app`：手工复制 Electron.app + ad-hoc 签名（不引 electron-builder，
  每一步可见；`npm run desktop:pack`）；
  Apple 签名/公证、Windows EV、自动更新属发布工程，按 `spec/web-desktop.md` §② 排低（触发条件=有真实分发对象）。

### 决策 7：最小 preload 桥 = 原生目录选择

页面是 `app://daluo`，原生对话框只能在主进程做，所以 preload 用 `contextBridge` 暴露**一个**方法：

```
window.daluoDesktop.pickDirectory(): Promise<string | null>
```

- **页面侧先校验形状**（`packages/web/src/desktopBridge.ts`）：没有桥、字段不是函数、返回值不是非空字符串
  ⇒ 一律当“没有/取消”。浏览器载体上这个对象不存在，侧栏的“打开文件夹…”按钮**不出现**，Web 端零变化。
- **主进程侧先校验发送方**（`packages/desktop/src/picker.ts` + `lifecycle.ts` 的 `可信调用`）：
  发送者必须是主窗口的 webContents、且文档 URL 在 `app://daluo` 下；不可信的调用**先拒、不弹窗**。
- 选中路径交给已有的 `POST /workspace` 切根（不新开切根通道），随后整页重载——与“跨工作区点会话”同一条收尾。

### 决策 8：启动页与应用图标

- **启动页**：宿主装配（插件/索引/终端）要几秒，期间给一个 420×330 的 `frame:false` 卡片窗口，
  `showInactive` + `focusable:false` 不抢焦点；主窗口 `ready-to-show` 时关闭它。
  宿主装配抛错时把错误画在启动页上（`body[data-error]`），不留一个永远转圈的窗口。
- **图标**：源是 `.scratch/brand-mark/ref.png`（透明底、黑色祥云+明珠）。生成 1024 圆角白底 PNG + `.icns`，
  放 `packages/desktop/assets/`；dev 态 `app.dock.setIcon(png)`，打包态覆盖
  `Contents/Resources/electron.icns`（`Info.plist` 的 `CFBundleIconFile` 本就指它）。
  生成脚本是一次性动作，不入构建链（避免为一张图引入 Pillow/iconutil 依赖）。

### 决策 9：窗口状态记忆 + **收敛到可见屏**（`D-04`）

记尺寸/位置/最大化到 `app.getPath('userData')/window-state.json`（**不是 cwd** —— cwd 随每次从哪个目录启动而变，状态就散了）。

**真正的坑不在「记不住」，而在「记住了一个坏状态」**：外接屏拔掉后还原到 `x=3200`，
窗口就在屏幕外（macOS 上只能靠「窗口 → 移到屏幕」抢救）。所以落盘的是状态，**摆窗口前必须收敛**：

1. 比屏幕大 ⇒ 收到屏幕大小（否则标题栏在屏幕外，拖不动）；
2. 部分在外 ⇒ **只平移、不缩尺寸**（缩了等于替他改窗口大小）；
3. 完全在外 ⇒ 居中摆到该屏；
4. **一块屏都读不到**（headless）⇒ 安全缺省，不抛异常 —— 这是「记不住」级降级，不该让应用起不来。

存的时候用 **`getNormalBounds()`** 而不是 `getBounds()`：最大化时后者给的是铺满屏幕的矩形，
存下来会让「下次打开」变成一个占满屏的怪窗口。

### 决策 10：应用菜单走 `role`，自定义项必须有 `click`

Electron 不给菜单时 macOS 挂的是**英文默认菜单**，且没有大罗自己的项。
模板做成**纯函数**（`menu.ts`，不引 Electron）：判据能遍历结构断言「每个自定义项都有 `click`」
（摆了但点不动比没有更糟）、关键快捷键都在、编辑项走 `role`（撤销/复制/粘贴是 macOS 的行为，
自己实现必然做漏）。

### 决策 11：关窗口前确认 —— 问**服务端**有没有在跑

桌面端关窗口 = 结束进程 = 正在跑的回合被打断、日志只剩半截（浏览器关标签页是用户自己的选择，
桌面应用却会被当成「最小化」）。判定与文案是纯函数（`close-guard.ts`）：

- **没在跑就不打扰**（每次关都问，用户会学会无视它）；
- 文案说清**有几个什么**（0 的那项不出现）+ **关掉会发生什么**（「确定要退出吗」提供零信息）；
- 默认焦点给「继续等待」（别手滑把活儿关掉）。

**「有没有在跑」问 `/runs?status=running`** 而不是前端状态——前端可能还没收到事件。
**查不到就当没在跑**：不许因为「问不到」把用户锁在窗口里。

### 决策 12：后台在场感 —— 判定抽成纯函数，数据源是服务端（`D-08`）

桌面端关窗后「还在不在干活」是用户的第一疑问，Web 版天生回答不了。三件东西：托盘常驻、原生通知、Dock 徽标。

**数据源是服务端**（`/tasks`、`/runs?status=running`、`/sessions` 的 `waiting`），不是前端状态 ——
前端可能还没收到事件。**1.5s 轮询而不是订阅 SSE**：主进程解析 SSE 要多一套状态机，而这三条都是
**有界小响应**；轮询失败只需要再轮一次（不用重连）。这是有意的取舍，不是省事。

**最容易错的三处都不是 Electron API，而是判定**，所以抽进 `attention.ts` 由判据钉住：
空闲时挂 `0` 徽标（比不挂更烦）· 窗口在前台还弹通知（弹就是噪音）· 每次轮询对「已完成的」再通知一遍。

### 决策 13：有托盘时「关窗 = 隐藏」（`D-08`）

加托盘之后「关窗」是三态的，三种做法各有各的坏法：仍然直接关 ⇒ 长任务被掐、托盘没意义；
隐藏但窗口已销毁 ⇒ 点 Dock 图标回来是空的；隐藏还要问一句 ⇒ 多余（隐藏不丢任何东西）。
判定在 `close-policy.ts`：**有托盘且不在退出 ⇒ 隐藏**；否则走原有的「有活在跑就问一句」。
配合 `app.on('activate')`：点 Dock 图标把窗口叫回来。

**没有托盘时保持老行为**（非 macOS / 建托盘失败）：全关了就退出。

### 决策 14：最近项目 + 项目切换（`D-09`），**多窗口明确推迟**

**最近项目**：落 `userData/recent-projects.json`，只记**路径**（下次从哪打开）。
工作区登记与切换仍归服务端（`/workspaces`、`POST /workspace` 按路径切）——本地这份是**入口列表**，不是第二真相
（Web 端用 localStorage 记，换机器/清缓存就没了；桌面用户期待「记得我开过哪些项目」）。

**切换项目不需要重建 host**：`POST /workspace { path }` 会真的 `switchRoot`（拆掉 LSP/MCP 再按新根重建），
所以桌面侧只是「发一条请求 + 重载页面 + 更新标题」。这条查过服务端实现才敢这么定。

**多窗口推迟**（不是忘了）：`/workspace/select` 与 `/workspace` 写的都是**全局设置**
（`SETTING_ACTIVE_WORKSPACE_ROOT`），两个窗口会互相抢当前根；要真做到"每窗口一个项目"，
得给每个窗口一份独立的 `session.fromPartition()` + 一份独立 host —— 那是**架构级**改动
（每份 host 各有自己的 LSP/MCP/LLM client/孤儿收尸）。所以先做单窗口切换，多窗口单独评估。

### 决策 15：主进程的内部请求走**同一个**重写函数（`D-08` 的教训）

托盘轮询、切项目这些不经过页面，**没有页面自带的那套头**。第一版我直接
`host.fetch(new Request('http://127.0.0.1/tasks'))` —— 看起来 "url 就是 loopback"，但
**`Request` 对象不带 Host 头**（undici 只在真发网络时补），于是**每一条都是 403「缺少 Host header」**；
而轮询把「非 ok」当成"没有数据"，于是现场恒为 `{0,0,0}` ——
**静默失败伪装成"一切空闲"**，冒烟里看到的还是"通过"。

现在统一走 `carrier.ts` 的 `内部请求()`（与页面的 `桌面请求()` 同一套头规则：loopback Host、删 Origin）。
判据 `[AC-20]` 钉住这两条头；冒烟里也把四条端点的**状态码**打出来（`200/200/200/200`）。

### 决策 16：文件身份 —— 只补页面**真缺**的那一条（`D-10`）

「在 Finder 中显示 / 用本机应用打开」页面侧**已经有了**（`ContextMenu` 的「在 Finder 里显示」走
`POST /open-external { target: 'finder', reveal: true }`，桌面端同样生效——同一个服务端）。
所以本轮**不**再加一条 preload 桥：两条通道就是两个真相，必然在「路径闸」「失败文案」上漂。
菜单里的「在 Finder 中显示项目」是**桌面独有入口**（项目级，页面那张菜单没有这一项），走主进程，
且复用**同一个**路径闸（`可揭示`：只认工作区之内）。

**页面真正缺的是**：拖进来的文件拿不到真实路径（Electron 32 起 `File.path` 已移除）。
所以只补这一条：`pathForFile(file)`（主通道，`webUtils`）+ `拖入路径(uri-list)`（兜底），
两条共用同一个解析器（`file-ops.ts`），不另写一份。

**取到路径之后不上传**：那份文件本来就在工作区里，再复制一份既浪费、又会让模型看到两个名字。
所以 `useFileDrop` 的 `onPaths` 优先，拿不到才退回 `onFiles`（上传）—— **浏览器行为零变化**。

### 决策 17：i18n 明确不做（单语产品）

dsh 桌面端做了 locale 缓存（为了「Host 还没起来时的启动期对话框也能用对语言」）。我们是**单语产品**，
做多语言只会引入一行都不翻的 `i18n` 表；需要时再按 dsh 那条口径补（缓存 + 启动期回退）。
**快捷键表**这一半照做：⌘O / ⌘R / ⌥⌘I / ⌘± / ⌃⌘F / ⌘Q / ⌥⌘R（在 Finder 中显示项目）都在菜单 accelerator 上，
并有判据逐条断言。

### 决策 18：接线门 —— 纯函数判据管不到「挂没挂上」（`U-32`）

桌面壳对抗审查的结论一句话：**纯函数层判据像样，接线层几乎裸奔**。
`main.ts` 634 行**没有一行被 vitest 覆盖**，冒烟只覆盖「窗口起得来」。审查者实测：
**把 `will-navigate` + `setWindowOpenHandler` 整段删掉，70 条判据仍然全绿**。

所以加了 `scripts/check-desktop-wiring.ts`：**结构门**，只回答一个很窄的问题 ——
那些「删掉它某个安全保证就没了」的**接线点还在不在**（`will-navigate` / `will-redirect` /
`setWindowOpenHandler` / `protocol.handle` 的 403 分支 / IPC 的 sender+frame 校验 / 托盘三件 /
`second-instance` / `activate` / 退出清轮询 / preload 四个方法）。外加 **5 条一票否决**
（暴露 `ipcRenderer` 本体 / 死通道 `daluo:open-path` / `nodeIntegration: true` / `sandbox: false` / `corsEnabled: true`）。

**它挡不住「挂错了」，只挡「整段没了」** —— 而后者正是删除与重构时最常见的坏法。这条边界写进注释，
免得以后有人把它当成行为门。

### 决策 19：对齐清单要带依据，且「已有」的端点必须真存在（`D-13`）

2026-11-27 逐行核对 `spec/web-desktop.md` 的 50 行「现状」—— **几乎每条「缺」都过期了**：
写着「会话改名 缺」而 `POST /sessions/rename` 在、「输入队列 缺」而 `/queue` 与 `QueueDock` 在、
「`@` 引用 缺」而 `/refs` 与 `composerMentions` 在。批量核对结果：**29 个端点 + 13 个前端组件全都在**。

**为什么这类清单必须配闸**：它读起来像事实，而一旦整代过期，读它的人（包括我自己）会去做已经做过的事、
或者以为某个能力不存在。`CLAUDE.md` 早写过「枚举/清单不复述，清单以代码为准」——这张表正是反例。

**闸做两件能机检的事**（`scripts/check-desktop-parity.ts`，进 `check` 链）：
1. **每条现状必须带依据**：`已有：…` / `缺（前置：…）` / `未核实：…`。裸写「缺」不算 ——
   没有前置的「缺」会永远缺下去，也没人能复核。
2. **「已有」点名的端点必须真存在**：现状里 `` `/xxx` `` 形式的 token 必须在服务端源码里有 `path: '/xxx'`。
   这条抓的是**反向撒谎**（声称已有、其实没有）。

**机检不了的一半如实说**：「`已有：<某组件>`」里那个组件是否真承担那个职责，靠人。闸只把「写清楚」变成动作。

### 决策 20：测试清理重试是一类约定，配闸钉住（`D-07b`）

`ENOTEMPTY` 是**一类**不是一个：会起 `daluo` 子进程的测试，子进程启动时往 `<cwd>/.daluo/` 建目录，
而 `rm -r` 是「列目录 → 逐个删」——恰在那几毫秒里出现新条目就炸。实测在 `serve` / `session-setup` /
`permission-mode` / `project-paths` 四个文件上先后刷红，**全部与当时的改动无关、单跑恒绿**。

**做法**：① 共享 helper `packages/core/test/support/cleanup.ts`（`清理` / `清理同步` / `清理们`，
带 `maxRetries: 8, retryDelay: 25`）；② 把 72 个「起进程 + 递归删」的测试统一补上重试参数；
③ 闸 `check:test-cleanup` 钉住这一类：这些文件里**每一处**递归删都必须带 `maxRetries`。

**闸只查这一类的理由**：不起子进程的测试不会在删的中途被写入，给它们也加限制只是噪音。

**闸自己的两个坑（都留在注释里）**：
1. 第一版**扫原文**，于是注释里解释这件事的那句话 `` `rm(...recursive: true...)` `` 被当成真裸删，**闸抓到自己** ⇒
   改用仓库既有的 `去注释` 先剥注释再判（**扫代码，不扫散文**）。
2. 在 `gate-registry.ts` 的注释里写通配的包路径（`*` 加斜杠）**提前闭合了块注释** —— 与本仓记过一次的老坑同一个。

### 决策 21：交付物行只做「交付」，不重复「改动」（`D-14`）

原本计划是「每轮产出的文件从工具调用派生」—— 查完发现**改动那一半已经有了**：
回合末尾的 `TurnChangesCard` 用服务端真快照 diff（`GET /turn-changes`）给逐文件增删 + 撤销 + 查看变更，
那份是**磁盘真相**，比从工具调用推更准（`bash` 里 `echo > x` 造的文件它也算得上）。

所以**不重复统计 `write_file`/`edit`** —— 同一屏里两份口径必然漂。

**真正缺的是「交付」**：`send_file` 把文件交给用户，但它只弹一次**即时预览**（`交付文件` 帧），
**没有持久的「本轮交付了哪些」**；而交付一个**未修改**的文件时，改动卡里根本没有它（没有 diff）。
所以新增一行 `📦 本轮交付 N 个文件` + 可点文件名（走同一条预览通道）。

**判据分两层**（这轮特意做了两层）：
- 派生层（`[AC-34]`）：只认 `send_file`、只算成功、去重、路径归一（6 条）；
- **渲染层**（`[AC-35]`）：用 `react-dom/server` **真渲染**一遍，断言「有交付画摘要 + 文件名」
  「没交付整行不画」「`write_file` 不进这一行」（3 条）。
  第二层的理由：纯函数判据管不到「组件有没有画」，这正是 `U-32` 审查指出的同一类盲区。

### 决策 22：网络安装的下载/更新面 —— 形态已定，**渠道待定**（`D-15`，⛔ 未开工）

用户 2026-11-27 决定**不买证书、走网络安装**。那么「从哪里下载」与「有新版本怎么知道」落到我们头上。
它**不是**自动更新（那条已退役）：自动更新要求同一签名身份，而**提示 + 给链接**不需要证书。

**形态已经定了**（这部分不依赖渠道，写下来免得以后重新讨论）：

| 项 | 定法 | 理由 |
|---|---|---|
| 清单是什么 | 一份 JSON：`{ latest, releasedAt, notes, downloads: { macosArm64: { url, sha256, bytes } } }` | 纯数据，任何静态托管都能放 |
| 版本怎么比 | **语义化三段比较**，不认预发布后缀（`0.4.0` 与 `0.4.0-beta.1` 视为同一代） | 我们的版本号本来只有三段，多解析只会造边界 |
| 什么时候查 | **只在用户点「检查更新」时查**，不后台定时 | 后台轮询要常连一个外部地址；用户没要求就别偷偷发请求 |
| 查到了做什么 | 弹「有新版本 x.y.z（含说明）+ 下载按钮」 | **不落盘、不执行、不自动替换** |
| 安全约束 | 必须 `https`；域名**白名单**（编译期常量）；清单缺 `sha256` 视作**不可下载**（只显示说明） | 清单是外部输入，它决定了一个 URL，等于决定用户会下到什么 |
| 失败怎么办 | 安静地说「检查失败（原因）」，不重试、不弹模态 | 更新检查失败不该打断手里的活 |

**三个必须由用户决定的问题**（这就是 ⛔ 的原因，不是排期）：

1. **安装包放哪里**：GitHub Releases / 自有静态站点 / 公司内网？
2. **清单从哪里取**：同一处放 `latest.json`？还是走 GitHub API（但内网访问不了）？
3. **内网要不要认证**：要的话就得带 token 或走系统代理，那是另一套配置面。

**定不下来就先不做**：仓库纪律是「不做空壳」——先写一个解析器却没有真清单可读，
等于留一个永远不会被验证的模块（`check:desktop-parity` 也查不出「这功能没接上真渠道」）。

## 演进节（实测记录）

- **2026-11-27 探针**（`.scratch` 外的一次性 Electron 工程，`/tmp` 下，不入库）：
  - `app://daluo` 下 `new EventSource('/events')` 收到 3 条事件；`fetch('/stream')` 的三块
    分别在 ~150ms / ~300ms / ~450ms 到达（未缓冲）；POST body 完整到达；两次运行 Origin 都是空。
  - 环境坑两条（写进构建脚本注释，防下一个人踩）：本机 `ELECTRON_RUN_AS_NODE=1` 会让 Electron
    以纯 Node 运行（`require('electron')` 退化成 npm 包路径）；`package.json` 的 `main` 指错文件时
    Electron **静默退出 1**、没有任何日志。
- **2026-11-27 落地后实测修正三处**（同 commit 已同步到上面的决策）：
  1. **`Request` 不会自动带 Host**：undici 只在真发网络时补；载体直接把 Request 交给
     `createDaluoFetch`，必须显式写 `host: 127.0.0.1`，否则每个请求 403「缺少 Host header」。
  2. **手工组装 `.app` 时 `app.isPackaged` 仍是 false**（二进制还叫 Electron）：第一版按它选产物目录，
     打包态窗口起来却是一张「web 页面产物读不到」错误页。改为**按文件系统判定**：`__dirname` 旁边有
     `ui-web/` 即打包态（dev 构建不拷 `ui-web`）。
  3. **打包布局**：app 代码与 `ui-web` 都在 `Contents/Resources/app/`（与 `__dirname` 同级），不在
     `Resources/` 根下。
- **2026-11-27 桌面独有项（选择器 / 启动页 / 图标）**：
  - dev 与打包态冒烟都读到 `桥=function`、`窗口数=1`（启动页已关）——`npm run desktop:smoke`；
  - 图标第一次生成是**整块黑底**：`ref.png` 是 RGBA **透明底**（背景 RGB 全 0），按亮度做遮罩等于把背景
    当黑色主体。改用 **alpha 通道**做遮罩才对；这条写进 `packages/desktop/assets` 的生成说明。
  - 打包态 `Contents/Resources/electron.icns` 已替换、`CFBundleIconFile` 指向它（`plutil -p` 实测）。

## Out of Scope（**每条都要写清前置条件**，否则会反复重提）

| 不做 | 为什么（不是「没时间」） | 什么条件下才做 |
|---|---|---|
| **代码签名 / 公证 / DMG / 自动更新**（注意：「更新提示」**不是**自动更新，归 `D-15`，见决策 22） | **用户 2026-11-27 明确决定：走网络安装，不买 Apple Developer 证书**。macOS 上 Squirrel/electron-updater 要求更新包与当前应用**同一签名身份**，无证书即无自动更新。本机 `security find-identity` 实测 **0 个身份**，产物是 `adhoc` | 拿到 Developer ID Application（个人 $99/年 或 组织 + D-U-N-S）后，按「先内后外签名 → notarytool → staple」那条链补 |
| **远程 SSH / WSL 接入**（wave-agent CodeWave IDE 那种） | 我们的服务端是**进程内** `createDaluoFetch`、无端口。要接远端就得先定「远端 daluo server + 认证 + 传输」，**那是架构级改动**，不是桌面壳能糊出来的 | 先有「远端 server 形态 + 认证 + 传输」的设计，再谈桌面侧入口 |
| **账号 / 登录体系** | 我们没有账号面（本机操作员身份，决策 3）。照 dsh 那套只会得到一个空壳 | 出现「多用户共享一个服务端」的需求时 |
| **多窗口（每窗口一个项目）** | `/workspace` 与 `/workspace/select` 写的都是**全局设置**（`SETTING_ACTIVE_WORKSPACE_ROOT`），两个窗口会互相抢当前根 | 给每个窗口一份 `session.fromPartition()` + 一份独立 host（各有 LSP/MCP/LLM client/孤儿收尸）之后 |
| **i18n（多语言）** | **单语产品**。做多语言只会引入一行都不翻的 i18n 表 | 真要出海时，照 dsh 那条口径（locale 缓存 + 启动期回退）补 |
| **Windows / Linux 产物** | 只发 macOS（用户 2026-11-27 拍板首发 macOS arm64） | 有明确用户需求时 |
| **renderer 侧 Node 能力** | `sandbox: true` + 最小桥。给页面开 Node 等于把 RCE 面交给页面 | 不做（这是安全边界，不是排期） |
| **`Open In`（选一个本机应用打开文件）** | 页面已有的通道能覆盖「在 Finder 中显示」；「用哪个应用打开」需要额外的应用选择器与白名单 | 出现「按文件类型指定应用」的真实需求时 |

**已覆盖、不必再做**（避免重复发明）：「在 Finder 中显示」走 `POST /open-external { target: 'finder', reveal: true }`，
桌面端与 Web 端**同一个实现**；单个文件的「打开」同理。桌面壳只补了**页面拿不到**的那一条
（拖入文件的真实路径，决策 16）。
