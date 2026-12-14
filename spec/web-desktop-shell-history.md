# 大罗桌面壳：演进节（实测记录）

`spec/web-desktop-shell.md` 的实测演进记录，2026-12-06 外置（正文体积闸分账；主文件只留决策与判据）。新记录按时间往后追加。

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

## 演进：产物 manifest 少声明 esbuild ⇒ 安装包「启动卡在启动页」（2026-12-06，决策 28）

**症状**：0.6.8 的 NSIS 安装包装完双击 → 停在启动页「正在启动宿主…」不动；绕过启动页直接跑
`大罗.exe` 才看到真相：`ERR_MODULE_NOT_FOUND: Cannot find package 'esbuild' imported from
resources/app/host.mjs`。**同一个版本号的绿色目录却是好的** —— 这是它最容易被漏掉的原因。

**根因**：`dist/package.json` 写的是 `dependencies: {}`（其余都 inline 了）。esbuild 不能 inline
（`generateBinPath()` 按自身包内路径找二进制），所以构建把它**拷**进 `dist/node_modules/` —— 但
electron-builder **不按 `files: '**/*'` 通吃 `node_modules`**：它读 manifest 的**生产依赖树**去裁，
没声明的模块一律当 devDependency 丢掉。于是「拷了却被裁掉」。绿色目录由 `win-pack.ts` 整目录 cp、
不经裁剪 ⇒ 只有安装包坏。

**同一小时踩到的第二个坑**（写进决策 28 的边界）：手工暂存 app 时从 `packages/desktop/dist` 拷，
那里**没有 `ui-web/`**（前端产物是 `win-pack.ts` 拷进绿色目录的）⇒ 装完是白屏。正确取法是
`packages/desktop/release/大罗-win32-x64/resources/app`。

**验收**：装 0.6.9 后能过启动页、`resources/app/node_modules` 里有 `esbuild` + `@esbuild`、CDP 连得上。

## 演进：macOS 托盘图标改用专用透明模板（2026-12-11）

**问题**：托盘直接拿 1024 彩色 App 图标缩到 18px 后标 `setTemplateImage(true)`。App 图标有整块黑色圆角底，
模板语义只看 alpha ⇒ 菜单栏里显示成一个白色圆角方块，品牌图形完全消失。

**修法**：新增 `trayTemplate.png`（18×18）与 `trayTemplate@2x.png`（36×36），透明底 + 单色「层天」alpha；
macOS 走模板且不再 resize，Windows/Linux 继续用彩色 `icon.png` 缩到 16px 且不标 template。
构建脚本把两档模板一起带进 `dist/`。判据：平台选图、两档尺寸、四角透明、非整块不透明、主进程与构建接线；
Electron 原生探针确认 `isTemplateImage()=true`、`reps=[1,2]`、Tray 可创建。

## 演进：稳定 designated requirement，TCC 权限跨重装保留（2026-12-11）

**问题**：桌面端每次重打都用 `codesign --sign -` 生成 ad-hoc 签名，其隐式 designated requirement 含 CDHash；
每次构建 CDHash 都变，macOS TCC 把新包当成新应用，项目在 `~/Documents` 时每次安装/启动都重新问「文稿」权限。

**修法**：签名参数显式写 `--identifier com.daluo.desktop` 与
`--requirements '=designated => identifier "com.daluo.desktop"'`。仍是 ad-hoc（未公证），首次访问受保护目录
仍会问一次；但后续同 bundle id 的构建复用同一条授权。判据在 `packaging.test.ts`：DR 只能按 identifier，
不得含会漂的 CDHash；打包后 `codesign -d -r-` 真跑核对。

## 演进：最近项目启动检查延后，避免无端触发 TCC（2026-12-11）

**问题**：桌面端启动读取 `recent-projects.json` 后立刻 `existsSync` 每条路径。最近项目在
`~/Documents/...` 时，**用户还没选任何文件夹**，macOS 就弹「大罗想访问文稿中的文件」。
最近项目根多来自用户显式打开的项目；启动阶段只需要菜单入口，不需要验证目录存在。

**修法**：启动只 `解析最近` JSON；存在性检查移到 `切到项目`（用户真正点开时），目录没了就明确提示并
从最近列表移除。判据：`projects.test.ts` 静态钉住启动读块不得出现 `过滤仍存在` / `existsSync(路径)`，
同时点开路径仍调用 `过滤仍存在(最近列表)`。

## 演进：GitHub Releases 更新检查落地（2026-12-11）

**背景**：没有 Developer ID，不能做自动替换；用户确定安装包托管 GitHub Releases。
**实现**：`packages/desktop/src/update.ts` 固定请求公开 release 仓库 `repos/AZSs/daluo-open/releases?per_page=30`，只认
`大罗-<x.y.z>-mac-<arch>.dmg` 资产，忽略 draft/prerelease/CLI-only release，取最高三段版本；
只返回 `https://github.com/AZSs/daluo-open/releases/...` 链接，不落盘不执行。菜单「大罗 → 检查更新…」
只在用户点击时查，有新版弹说明 +「打开下载页」，同版显示已最新，失败原话可见。
发布脚本 `npm run release:desktop -- --publish` 固定资产命名并发 `desktop-v<x.y.z>` Release。
判据：`update.test.ts` 7 条（版本/白名单/资产名/多 release 选择/最新/无桌面包/恶意 URL/网络错误）+ 菜单可点。

**2026-12-11 渠道修正**：`AZSs/daluo` 是私有仓库，匿名更新检查与下载都会 404/403。改为公开的
release-only 仓库 `AZSs/daluo-open`：源码继续私有，安装包单独公开托管；资产名统一 ASCII
`daluo-<x.y.z>-mac-<arch>.dmg`（GitHub 上传会剥掉中文前缀）。

**2026-12-14 口径修正**：源码主入口也迁到公开的 `AZSs/daluo-open`（本地 `origin` 已切换），
「源码继续私有」只描述 2026-12-11 当时的形态；更新检查的地址与白名单不变。
