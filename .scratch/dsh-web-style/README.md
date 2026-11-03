# dsh Web GUI 取证工作区（视觉 1:1 对齐用）

用户目标：把 daluo Web 前端（`packages/web`）的视觉样式 **1:1** 对齐 DeepSeek Harness 的 Web GUI，
以**本机可启动的 dsh web**（桌面应用 0.2.1-rc.5）为准。本目录放取证脚本与对照图，
它们不是交付代码，而是「对账证据」——判据与实现每次改都能靠这里的脚本重跑出同一份事实。

## 文件

| 文件 | 作用 |
|---|---|
| `probe.mjs` | **dsh 端**取证：headless Chrome over CDP 打开 dsh web（带 token 的地址），关掉首启引导框，读 `<html>` 的 data-* 属性、`body` 上全部 `--dsw-*` 计算值（亮/暗）、存 DOM、截亮暗两张图 |
| `shoot-daluo.mjs` | **daluo 端**截图：真 server（`packages/server/src/server.ts`）+ 真 Chrome，1600×1000，亮/暗两张 |
| `spec.mjs` | **daluo 端**元素度量：同视口遍历 DOM，取 30 个计算属性（与 dsh 端探针同口径）→ `daluo-spec-<theme>.json`，外壳/组件对账用 |
| `shots/` | 对照图（`dsh-*.png` / `daluo-*.png`，2026-11-03 拍摄，dsh 首启「开始使用」框已关） |

## 怎么跑

```bash
# 0) dsh 端：本机起 dsh web（以 0.2.1-rc.5 为例）
node <dsh>/node_modules/@deepseek-ai/dsh/lib/bin.js --profile web --port 5099 --no-open
#    首次访问需带 launch token：先 curl 一次拿 303/Set-Cookie，或浏览器直接打开 ?token=…

# 1) dsh 端取证（token/属性/截图/DOM）
DSH_WEB_URL='http://127.0.0.1:5099/?token=<TOKEN>' \
  node .scratch/dsh-web-style/probe.mjs --out /tmp/dsh-style

# 2) daluo 端截图（先构建产物）
npm run build -w @daluo/web
node .scratch/dsh-web-style/shoot-daluo.mjs --out /tmp/daluo-style
node .scratch/dsh-web-style/spec.mjs --out /tmp/daluo-style --theme light
```

`probe.mjs` 的输出 `/tmp/dsh-style/dsh-computed.json` 里，亮档 402 条 `--dsw-*` 计算值就是
`packages/server/test/fixtures/dsh-web-0.2.1-rc.5.computed.json` 的来源（fixture 里写了 provenance）。

## 这两张图说明什么（2026-11-03，token 层批）

- 亮/暗背景、边框、品牌色、代码色、阴影/描边、字体栈**已经同值**（`verify:web` 两条 token 层对账：
  402 条 × 亮暗两档逐条相等）。
- 结构**还没对齐**：daluo 空态 hero 是插画 + 提示语，dsh 是「探索未至之境」+ 工作区/模式行；
  侧栏行、composer 内胆、顶部工具条的形状与间距也不一样。这些是后续批次（外壳布局度量 / 共享组件皮肤），
  不是 token 层遗留。

## 为什么还要「计算值」这一层

token 的 CSS 文本一致 ≠ 计算结果一致：级联、继承、同名变量自引用环、主题切换、选择器特异性都会改结果。
`theme-tokens.test.ts` 用快照逐条对**样式表文本**，`verify:web` 用 fixture 逐条对**真浏览器计算值**——
两层一起才既拦得住「抄错」，也拦得住「抄对了但没生效」。

实例（2026-11-03 真抓）：`--dsw-font-family-code`（token）与 `--dsh-font-family-code`（用户偏好运行时变量）
在 dsh 里前缀不同、不会撞名；机械改名把两者都收成 `--daluo-*` 后，body 上的声明变成**自引用环**，
计算值直接变空，紧跟其后的 6 条代码字体 token 全被带空。文本快照比对对此无感（声明看着没问题），
`verify:web` 的计算值对账一跑就红——这就是要这层的理由。

## 外壳度量那一批（2026-11-03，第二批）的量法

- dsh 侧：`probe.mjs` 之外，早先另有一份 `/tmp/dsh-spec.json`（296 个元素 × 30 属性，同视口空态）；
  关键 9 组已固化成仓库内 fixture `packages/server/test/fixtures/dsh-web-0.2.1-rc.5.shell.json`，
  `verify:web` 第 30 条判据拿它逐项比（宽度/高度/圆角/字号/字重/底色），并已做「违规样本→变红」。
- daluo 侧：`spec.mjs` 产出同结构 JSON（`daluo-spec-{light,dark}.json`），对账时逐元素 print/比对。
- 这一步抓到的大件：右栏 `[hidden]` 被 `display:flex` 盖掉 ⇒ 「收起」的右栏仍占 352px、中列 968、输入卡 712
  （dsh 1320/877）。复盘 `postmortem/0006-right-dock-never-hides.md`。

## 重新生成 token 区的**安全写法**（2026-11-03 踩过）

```bash
# ✅ 只把 CSS 写进文件（生成器的摘要走 stderr，留在屏幕上）
DSH_APP_ASAR=/tmp/asar-out node .scratch/dsh-web-style/port-tokens-app.mjs --css > /tmp/tokens.css
# ❌ 别写 `> /tmp/tokens.css 2>&1`
```

后者会把生成器 stderr 的两行 `生成完成：…` 一起写进文件；拼回 `page.css` 后，CSS 解析器会把
「摘要行 + 紧随其后的 `[hidden]{display:none!important}`」当成一条无效规则整条丢弃——守卫文本还在、
级联里已没有 ⇒ 右栏「收起」关不掉、空芯片漏出（复盘 `postmortem/0006-right-dock-never-hides.md`）。
现在有单元闸兜底（`theme-tokens.test.ts`：注释外必须全 ASCII），但写产物时也别制造坏样。

## 消息流那一批（2026-11-03，第四批）的取证方式

dsh GUI 是空态，造不出带消息的会话 ⇒ 组件皮肤用 **CSS 源**做参照，原文入库在 `stream-css/`：

| 文件 | 来源（asar 内） |
|---|---|
| `dsh-web-frontend.css` | `dsh-web-frontend/dist/assets/index-*.css`（含 markdown 渲染器规则、`_markdown_1ypvv_5`） |
| `dsh-*.css.css` | `dsh-client-ui-theme/lib/client.js` 的 8 份 `\0dsh-inline-css` 原文（base/design-platform/corner-shape/focus/onboarding/scrollbar/gradient-shadow-text/shiki） |
| `MessageItem/AssistantMarkdown/ReasoningRow/ChatView/GenericCommandCard.module.css.mjs` | `dsh-client-ui-chat/lib/client.js` 的 `\0dsh-css` region |
| `ToolRow/ToolDetails/ToolCallTree/QuestionToolRow.module.css.mjs` | `dsh-client-ui-tool/lib/client.js` 的 `\0dsh-css` region |

daluo 侧用 `spec.mjs --session`（点开侧栏第一条真会话）取元素度量，截图用
`shoot-daluo.mjs --session`。

## 开源源码参考树（2026-11-03 起，源码优先）

dsh 前端是 MIT 开源的：`/Users/zhangzhi/Documents/myproject/deepseek-harness`（git）。**装机版本
0.2.1-rc.5 有对应 tag `dsh-v0.2.1-rc.5`**，抽取只读参考树：

```bash
mkdir -p /tmp/dsh-src-rc5
git -C /Users/zhangzhi/Documents/myproject/deepseek-harness \
  archive dsh-v0.2.1-rc.5 packages/client | tar -x -C /tmp/dsh-src-rc5
```

已核：装机 asar 里 `/0dsh-css:` 区域的 CSS **等于**该 tag 的 `*.module.css`（只差类名 hash 前缀
`Prefix_hash` 与压缩空白）——例：`ui-sidebar-right/src/client/shell/SidebarRight.module.css` 与
`stream-css/SidebarRight.module.css.mjs` 规范化后逐字符一致（除 `Dv5QdW_` 前缀）。
⇒ 两条取证通道等价：**源码（可读的声明 + TSX 结构）优先**，bundle（装机真值）用于交叉验证；
真机计算值（probe）仍是最终判据。

本批（第十批）起把用到的源 CSS 也抄进 `src-css-rc5/<包名>/<模块名>`（**平铺**：`.gitignore` 的
`.scratch/**/src/` 会吃掉原路径里的 `src/`；文件内容逐字未改），
组件 TSX 不抄（只读 `/tmp` 参考树，不引入 dsh 依赖/运行时）。

## 逐字复刻的落地点（第十一批起）

- **CSS**：`.scratch/dsh-web-style/vendor-css.mjs` 从 `/tmp/dsh-src-rc5` 读 `*.module.css`，只做两类机械替换
  （类选择器加 `dsh-*` 前缀、`--dsw-*`/`--dsh-*`→`--daluo-*`），产物写 `packages/web/src/dsh-ui/styles/*.css`。
  重跑即与上游同步；`git diff` 就是「上游这版改了什么」。
- **组件**：`packages/web/src/dsh-ui/` 下按上游同名结构复刻 TSX（依赖换成本地，不引 dsh 运行时），
  来源/许可/差异写在该目录 `README.md`。首例：`ReasoningRow` + `DisclosureRow` + `TextShimmer`。
- 真机对账仍用 `spec.mjs --session`（daluo 侧计算值）↔ 上游源声明；截图 `shots/daluo-{light,dark}-*.png`。

## 真机会话基准（2026-11-03 第十二批起）

dsh 空工作区没有会话，但 `~/.dsh/sessions/<workspace>/session.*.jsonl.zstd` 里有历史会话。起一个绑定
daluo 目录的 dsh web（端口 5100），侧栏就会列出 daluo 工作区的真会话，`dsh-chat.mjs` 可点开并截图：

```bash
cd /Users/zhangzhi/Documents/myproject/daluo
node /tmp/asar-out/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile web --port 5100 --no-open
# 输出行 dsh web: http://127.0.0.1:5100/?token=…
DSH_WEB_URL='http://127.0.0.1:5100/?token=…' DSH_SESSION='Numeric input 111' DSH_APP_ASAR=/tmp/asar-out \
  node .scratch/dsh-web-style/dsh-chat.mjs --out /tmp/dsh-real --shot /tmp/dsh-real/x.png \
  --scroll top --eval "$(cat /tmp/eval.js)"
```

基准截图在 `shots/dsh-real/`（chat-top / chat-bottom / chat-rich-1 / chat-rich-2）。
实测布局图与换壳计划见 `spec/web-ui.md` 决策 25-terdecies。
