# @daluo/plugin-boot-animation

大罗启动动画：**首屏覆盖层 + 多片随机轮换 + 片尾交叉溶解进界面**。设置走 daluo 设置页的插件行，
素材目录可配；不显示时**完全不注入**脚本与素材请求。

移植自 [`dsh-boot-animation@0.2.0`](https://github.com/lxj5820/dsh-boot-animation)（MIT，作者 lxj5820）。
浏览器半（`src/client/boot-screen.js`）是从上游 `src/boot-screen.js` 逐段移植的（保留 MIT 头注与改写说明）；
宿主半按 daluo 的页面侧接缝（`packages/core/src/plugin/page.ts` 的 `PluginPageRegistry`：
同源 `script` / `assets` / `json` 三条贡献）重写。两边差异见下文「与 dsh 版的差异」。

## 能力

- **覆盖层**：深海底渐变背景 + 视频短片（`object-fit: cover` + 椭圆遮罩），带底部标题、进度条、提示行。
- **多片随机**：每次启动从素材目录随机挑一段；用 `sessionStorage` 记「最近播过」的，尽量不连续重复。
- **片尾交叉溶解（默认 `tail`）**：短片的最后一段与页面显形同时进行，不是「先黑一下再出现」。
- **三种进入方式**：`tail`（片尾溶解）/ `end`（放完再淡）/ `click`（点击才进，片段循环）。
- **声音策略**：先试**带声**播放，浏览器拒绝再落静音（不是一开始就静音）；有一次点击专门用来开声音，
  另一次点击直接进入。声音关闭时是**彻底静音**：不试带声、不建按钮、不武装重试。
- **多种兜底**：页面 15s 不就绪 → 提示「启动较慢，点击继续」；45s 仍不派发 `daluo:page-ready` →
  自动放行；清单 3s 不来 → 干脆不显示动画；片段放不出来 → 换下一段；全部失败 → 就绪后自动进入。
- **点击/键盘放行**：覆盖层上点一下（或 Esc / 空格 / 回车）总能离开，不会被装饰画扣住。

## 快速开始

### 1. 准备素材目录

默认目录：`<userConfigDir>/boot-animation/clips`（XDG 规则：`$XDG_CONFIG_HOME/daluo`，否则
`~/.config/daluo`）。**把 75MB 级别的视频放进仓库是不合适的**，素材放用户目录或仓库外目录。

两条路，任选：

```bash
# 路 A：从 dsh 版的素材目录复制到默认目录
mkdir -p ~/.config/daluo/boot-animation/clips
cp ~/dsh-plugins/dsh-boot-animation/assets/videos/*.mp4 ~/.config/daluo/boot-animation/clips/

# 路 B：不复制，直接把 clipsDir 指向仓库外目录（下面的 plugins.ts 示例里放开那行注释）
```

只认 `.mp4 / .webm / .m4v / .mov`（大小写不敏感）。清单按**文件名排序**，目录里的子目录与非视频文件会被忽略。

**目录缺失 / 不可读 / 为空时**：插件照常装配（**不会**让 daluo 页面起不来），但**不注入页面脚本**；
`logger.warn` 与设置行 `boot-animation:enabled` 的 `note` 都会写明路径——`素材目录不可用：<path>`
或 `素材目录里没有可用片段：<path>`。补上视频后重启一次（重新装配）即可；这是「如实 note 而不是
静默变空池」的口径（上游是「空池 → 渐变底」；本版更严格，不铺空渐变盖住页面）。

### 2. 在 `~/.config/daluo/plugins.ts` 里加一条

```ts
// ~/.config/daluo/plugins.ts
export default [
  {
    id: 'boot-animation',
    // 绝对路径最稳（插件包在本仓里时）；装成 node_modules 依赖后也可以直接写 'boot-animation'。
    name: '/absolute/path/to/daluo/packages/plugin-boot-animation/src/index.ts',
    config: {
      // clipsDir: '/Users/you/dsh-plugins/dsh-boot-animation/assets/videos',
      // 其余字段见「配置字段」一节；不写就是默认值。
    },
  },
]
```

### 3. 重启 daluo

用户插件在**装配时**装载（CLI / server / MCP 都走 `assembleDecisionContext`），所以首次接线后重启一次。
之后：**淡出时长 / 进入方式 / 声音 / 提示文字**刷新页面即生效（`boot.json` 每次 GET 现算）；
**总开关与片段开关**决定脚本注不注入，需要重新装配（重启）才完全生效——见「已知限制」。

## 设置（daluo 设置页 → 插件行）

| 行 id | 控件 | 作用 |
|---|---|---|
| `boot-animation:enabled` | toggle | 总开关。关掉 = 不注入脚本、不发素材请求 |
| `boot-animation:fade-ms` | select 1/1.5/2/3/4 秒 | 淡出时长（写 1000/1500/2000/3000/4000） |
| `boot-animation:enter-mode` | select tail/end/click | 进入方式 |
| `boot-animation:sound` | toggle | 允许出声；关掉 = 彻底静音 |
| `boot-animation:click-to-enter` | toggle | 第一下点击直接进入（否则第一下用于开声音） |
| `boot-animation:show-hint` | toggle | 底部提示文字 |
| `boot-animation:clip:<文件名>` | toggle | 每个片段一个开关；关掉的片段不进 manifest |

设置持久化在 **`<userConfigDir>/boot-animation.json`**（默认 `~/.config/daluo/boot-animation.json`）：

- **原子写 + `0600`**（同目录 `wx` 临时文件 → fsync → rename；目标文件继承临时文件的权限）；
- **坏文件不覆盖**：加载时读到坏 JSON / 读不懂的字段 → 回退默认并告警，**加载阶段从不写盘**；
  用户显式改一行时才重写；
- 值做**范围/枚举校验**，非法值逐字段回退默认（并告警），不会把坏值送进页面；
- XDG 规则与 `packages/core/src/session/user-config.ts` 的 `userConfigDir` 一致（`XDG_CONFIG_HOME`
  非空优先，否则 `~/.config`，再加 `daluo`）。

## 配置字段（`plugins.ts` 的 `config`）

| 字段 | 类型 / 取值 | 缺省 | 说明 |
|---|---|---|---|
| `clipsDir` | 绝对路径 | `<userConfigDir>/boot-animation/clips` | 素材目录；相对路径按进程 cwd 解析 |
| `enabled` | boolean | `true` | 总开关 |
| `fadeMs` | 1000/1500/2000/3000/4000 | `2000` | 淡出时长（毫秒） |
| `enterMode` | `'tail' \| 'end' \| 'click'` | `'tail'` | 进入方式 |
| `sound` | boolean | `true` | 允许出声 |
| `clickToEnter` | boolean | `false` | 第一下点击直接进入 |
| `showHint` | boolean | `true` | 底部提示 |
| `disabledClips` | string[] | `[]` | 不参与轮播的片段文件名 |

**config 是「缺省值」**：`boot-animation.json` 里已有的字段优先于 config（用户改过的值不会被配置文件覆盖）。
config 里写错一个字段只会告警并回退默认，**不会让插件装不上**（设置行由页面送值时会严格校验并回 400）。

## 页面侧契约（宿主怎么消费这个插件）

插件用三个 `ctx.pluginPage` 贡献 + 一组 `ctx.pluginUi` 行（`inject: ['pluginUi', 'pluginPage']`）：

| 贡献 | 值 |
|---|---|
| `pluginPage.assets({ id: 'boot-animation', mount: 'plugin', dir: <本包 src/client> })` | `<script src>` 的来源 |
| `pluginPage.assets({ id: 'boot-animation', mount: 'clips', dir: clipsDir })` | `GET /plugin-assets/boot-animation/clips/<encodeURIComponent(name)>`（Range/206 由宿主提供） |
| `pluginPage.script({ id: 'boot-animation', src: '/plugin-assets/boot-animation/plugin/boot-screen.js' })` | 宿主把它作为 `<script src>` 注入 index 的 `/ui.js` **之前**（parser-blocking，先于 daluo 页面脚本） |
| `pluginPage.json({ id: 'boot-animation', name: 'boot.json', get })` | `GET /plugin-data/boot-animation/boot.json` |

`boot.json` 的形状（每次 GET 现算，不缓存）：

```json
{
  "clips": [
    { "name": "1.mp4", "src": "/plugin-assets/boot-animation/clips/1.mp4" }
  ],
  "settings": {
    "enabled": true,
    "fadeMs": 2000,
    "enterMode": "tail",
    "disabledClips": [],
    "sound": true,
    "clickToEnter": false,
    "showHint": true
  }
}
```

浏览器半在 `document` 上监听 **`'daluo:page-ready'`**（daluo 页面首屏渲染完成后派发的 `CustomEvent`），
并用 `window.__DALUO_PAGE_READY__ === true` 兜住「脚本比事件晚到」的时序。它**只能从同源 URL 加载**：
没有内联脚本、没有外部网络、没有客户端 bundle 构建。

## 与 dsh 版的差异

| 面 | dsh 版（`dsh-boot-animation@0.2.0`） | daluo 版（本包） |
|---|---|---|
| 宿主接缝 | `webServer` 自己加路由 + 往 index 的 `<head>` 注入两行（cfg + 脚本文本） | `ctx.pluginPage` 的同源脚本 / 静态素材挂载 / 动态 JSON 三条贡献 |
| 配置来源 | 内联全局变量 `__DSH_BOOT_ANIM_CFG__` + schemastery `.volatile()` 字段 | 同源 `GET /plugin-data/boot-animation/boot.json` |
| 交棒条件 | 内核启动页的 `clientReady()` | `document` 的 `'daluo:page-ready'` + `__DALUO_PAGE_READY__` + 15s/45s 兜底 |
| 设置 UI | React 设置卡片（`lib/client.js`，1007 行，客户端 bundle） | daluo 设置页的 `pluginUi` 行（宿主渲染，插件只交 `get/set`） |
| 启动进度 | 读内核启动页写的 `--dsh-boot-arc` CSS 变量 | **去掉**：daluo 没有内核启动页；改为视觉 pacing（等待时缓动逼近 90%，就绪补 100%） |
| 预览 | `namespace.preview()`：设置卡片上「预览这一段」 | **去掉**（没有卡片也就没有预览按钮） |
| moov 优化 | `src/remux.js` + `POST .../optimize`（「优化」按钮） | **去掉**：没有按钮/路由；素材自己用 `-movflags +faststart` 处理 |
| 客户端构建 | `build-client.mjs`（esbuild 出 `lib/client.js`） | **无构建**：`boot-screen.js` 原样作为同源静态资源发出 |
| 素材顺序 | 按 mtime 倒序 | 按**文件名排序**（可预期；「最近播过」轮换在浏览器侧记） |
| 默认素材位置 | 包内 `assets/videos`（发布包带 75MB 视频） | `<userConfigDir>/boot-animation/clips`（仓库/包不带视频） |
| 诊断 | `?dshbootdiag=1` 在页面上打时间戳读数 | 全局 `__DALUO_BOOT_ANIM__`（运行态对象）+ `console.warn` |
| 品牌 | `DeepSeek Harness` | `大罗 DALUO` |

**保留不变的语义**（移植时逐条对照过上游）：覆盖层 DOM 与 CSS、多片随机、片尾交叉溶解、
`enterMode: tail|end|click`、声音开关与「先试带声、被拒再静音」、点击直接进入、底部提示、
`data-state` / `data-hint` / `data-attention` 属性语义、启动失败/长时间不落定的兜底、
未知时长 WebM 的 20s 兜底、首帧看门狗 6s、卡住看门狗 6s。

## 测试

```bash
npx vitest run packages/plugin-boot-animation/test
```

- `settings.test.ts`：默认值、XDG 规则、读/写 roundtrip、`0600`、坏文件不覆盖、非法值逐字段回退、
  strict patch、串行落盘；
- `clips.test.ts`：扩展名白名单、`encodeURIComponent`、目录缺失/不可读/空、过滤与排序、`disabledClips`；
- `plugin.test.ts`：假 ctx 上的注册数量/形状、`clipsDir` 三种坏路径、设置行真改真落盘、
  disposer 幂等、注册失败整体回滚、logger 抛错不拖垮；
- `boot-screen.test.ts`：`new Function(text)` 可解析、`daluo:page-ready` / `boot.json` URL /
  `__DALUO_BOOT_ANIM__` 契约、**dsh 专属标记不许回来**、MIT 溯源；
- `seam.integration.test.ts`：用**真 `assembleDecisionContext`** 装载本插件，断言
  `asm.page.listScripts()` 含 boot-screen、`findAsset` 两个挂载、`readJson` 有 clips、
  总开关关闭与 `clipsDir` 缺失两条路径。

## 目录结构

```
packages/plugin-boot-animation/
├── package.json                 零 dependencies；exports "." → src/index.ts
├── README.md
├── src/
│   ├── index.ts                 宿主半：assets/json/script + pluginUi 行 + 持久化接线
│   ├── settings.ts              设置形状/校验/XDG/原子写
│   ├── clips.ts                 素材目录清单（过滤/排序/编码）
│   └── client/
│       └── boot-screen.js       浏览器半（移植自上游，1072 行——超过 800 行源码红线，
│                                预算账本 ceiling 见 scripts/source-budget.json，由 Lead 登记）
└── test/                        5 个测试文件
```

## 已知限制

- **首屏注入语义**：脚本由宿主作为 `<script src>` 注入在 `/ui.js` 之前（parser-blocking）。
  覆盖层在 `document.body` 出现且 `boot.json` 到达后才挂载；`boot.json` 3 秒内没回应就**不显示动画**
  （fail-open：宁可没有动画，也不铺一层空渐变盖住正在启动的页面）。
- **注入时机 ≠ 设置生效时机**：`enabled` / 片段开关决定「注不注入脚本」，发生在**装配时**。
  运行时把总开关关掉后，已经注入的页面仍会执行脚本——脚本读到 `boot.json` 里的
  `settings.enabled === false` 会自己退出（下次页面加载不再有覆盖层），但要彻底不注入需重启/重新装配。
- **CSP**：脚本与素材都走同源，没有外部网络；但 `<video src="/plugin-assets/...">` 要求宿主
  index 的 CSP 放行 `media-src 'self'`（由 daluo server 的页面接缝负责）。
- **Range**：`/plugin-assets/...` 必须支持 Range/206，否则大视频无法 seek，某些片段可能永远不触发
  `ended`（之后靠卡住看门狗/20s 未知时长兜底交棒）。Range 由宿主接缝提供，不在本包。
- **素材容器**：`moov` 必须在文件前面（`ffmpeg -movflags +faststart`），否则 Chromium 要下完整个文件
  才能开始播。本版没有 dsh 的 remux 按钮/路由，这一步要自己做（上游 README 有同样说明）。
- **click 模式不自动放行**：45 秒「页面根本不派发事件」的兜底在 `click` 模式下**不启用**——那个模式的
  契约就是「用户点击才进」，自动进入等于拿走选择权；15 秒提示仍然会出现。
- **覆盖层期间底层已挂载**：daluo 页面在覆盖层底下照常渲染；鼠标被覆盖层拦住，键盘理论上能到达底层
  （与 dsh 版同一限制，没有设 `inert`）。
- **设置行只有 toggle/select**：没有自由文本/数值输入（`spec/plugin-ui.md` 的边界）。
- **片段行 id 用文件名**：重命名素材文件后，旧 `disabledClips` 里的条目不再命中（无害，需要重新关一次）。
- **源码预算**：`src/client/boot-screen.js` 1072 行，超过 `scripts/source-budget.ts` 的新文件红线 800 行。
  它是**纯文本移植资产**，不参与构建；按任务约定由 Lead 在账本里登记 ceiling 与理由。
- **零 dependencies**：运行时只 import `node:` 内置模块；`src/index.ts` 里的 `@daluo/*` 只有
  `import type`（类型面，编译期擦除）——这是为了让插件能被装到任意 daluo 里，而不是把宿主源码当运行时依赖。

## 移植来源与许可

- 上游：`dsh-boot-animation@0.2.0`，MIT License，Copyright (c) 2026 dsh-boot-animation contributors，
  <https://github.com/lxj5820/dsh-boot-animation>。
- 本适配：MIT License；`src/client/boot-screen.js` 文件头保留上游 MIT 全文头注、
  移植来源与**逐条改写说明**（去掉什么、换成什么、为什么）。
- `package.json` 的 `upstream` 字段记录上游包名/版本/作者/仓库，便于追溯。
