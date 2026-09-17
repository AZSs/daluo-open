# 外观层第 1 片：设计 token 层（dsh 逐字移植）——取证

用户反馈：「样式和、会话区、轨迹区、工作区的文件预览都和 dsh 差太远了吧，为啥你不能直接先拿他的 web 端前端代码看看呢」。
本片做**地基**：把 dsh 的 token 层搬过来（换掉此前那套 GitHub Primer 调色），并取回三件配套机制。
会话区/轨迹区/文件预览三个区块的**度量对齐**是接着的三片（见 TODO）。

## 一、取源（逐字，不是手抄）

| 上游文件（dsh 仓） | 行数 | 我们取了什么 |
|---|---|---|
| `packages/client/ui-theme/src/styles/design-platform.css` | 340 | static 73 / alias 79 / specific 11（亮暗各一份） |
| `packages/client/ui-theme/src/styles/base.css` | 15 | 两套字体栈（sans / code，code **不带裸 monospace**）+ 动效曲线与时长 |
| `packages/client/ui-theme/src/styles/corner-shape.css` | 26 | `@supports` 门里的超椭圆曲率（+ 它的配对判据） |
| `packages/client/ui-theme/src/styles/scrollbar.css` | 95 | 四个 alias 的滚动条皮肤 + **两道互斥门** |
| `packages/client/ui-theme/src/styles/shiki.css` | 27 | 代码高亮调色板（亮暗各一套，收编为 `--daluo-code-*`） |

生成脚本：`port-tokens.mjs`（本目录）——读上游源文件 → 只做前缀改名与选择器改名 → 输出
①可直接贴进 `ui.ts` 的 CSS 块 ②`packages/server/tokens.dsh.json` 快照（判据的对照物）。

```bash
node .scratch/dsh-style-port/port-tokens.mjs > /tmp/tokens.css   # 生成 CSS 块
node .scratch/dsh-style-port/port-tokens.mjs --json              # 生成快照
```

记账：脚本自己先栽过一次——解析器**只取选择器第一处匹配**，而 dsh 的 `design-platform.css` 里
static 与 alias+specific 是**两个 `body{}` 块** ⇒ alias/specific 各解析出 0 条。是我让它把「生成了几条」打出来
才当场看见（`static 73 / alias 0 / specific 0`）。改成合并同选择器的所有块后是 `73 / 79 / 11`。

## 二、判据（14 条）与外部变异（6/6 红）

判据文件：`packages/server/test/theme-tokens.test.ts`。

- 三层 token **逐条对快照**（亮暗各 163 条，值逐字）；反向「不许造 dsh 没有的 token」。
- 静态色阶亮暗**只差一个值**（`neutral-bluish-60`）——顺带证明我们没把亮暗抄混。
- 字体栈：值对快照 + **页面里不该再有裸 `ui-monospace`** + 接线计数（≥20 处走变量）。
- 圆角配对：整圆半径（50% / 100% / ≥99px）必须配 `corner-shape: round`（判定函数逐字借 dsh）。
- 两处 `@supports` 门（曲率 / 滚动条标准路的互斥）按**剥注释后的条件清单**判，不按子串
  （第一版按子串判，被我自己写在注释里的同一串字面量骗绿）。
- 代码调色板亮暗各一套 + 旧四类短名是别名；过渡层 12 个短名一律 `var(--daluo-alias|specific-…)`。

外部变异（在真源码上动手，跑完核对 md5 回备份）：**6/6 转红**——
改错一条 alias 值 / 去掉滚动条互斥门 / 短名写成字面色 / 字体栈加回裸 `monospace` /
一处字体声明退回裸名 / 自己造一个 token。

## 三、活体取证

真 CLI（`packages/cli/dist/run.js serve`）+ 真 provider，`HOME=/tmp/uihome2` 隔离（先断言隔离生效）。

计算样式（不是肉眼看）：
```
--fg                      = var(--daluo-alias-label-primary) = rgb(15, 17, 21)
body 背景                  = alias-bg-base = #fff
用户气泡 --user            = specific-bubble = deepseek-50
#ws 胶囊（999px）          corner-shape: round          （配对生效）
.btn（8px）                corner-shape: superellipse(1.5)（曲率生效）
CSS.supports('corner-shape','superellipse(1.5)') = true
```

截图：

| 文件 | 内容 |
|---|---|
| `shots/01-dark-full.png` | 暗色整页（真会话：消息 / 工具行 / 折叠摘要 / 统计行 / 输入栏） |
| `shots/02-light-full.png` | 亮色整页（切换主题按钮后，同一会话） |
| `shots/03-header-pills-paired.png` | 头部放大：胶囊两端是半圆（配对了） |
| `shots/04-pairing-control-strip.png` | **对照条**：同尺寸「dot 配对 / 未配对」「pill 配对 / 未配对」——未配对的 6px 点肉眼可见成方块、90×24 胶囊两端被削平 |

## 四、栽过的那一次（记档）

超椭圆曲率一上来就把**整圆形状改坏了**：`border-radius:50%` 的 6px 状态点被揉成方块、`999px` 的胶囊两端被削平。
dsh 自己有一条 spec 专治它（`ui-theme/tests/corner-shape-styles.client.spec.ts`）：

> a superellipse deforms a circle into a squircle (a spinner would visibly wobble) and squares off capsule ends

⇒ 每条整圆半径必须在**自己那条规则里**配 `corner-shape: round`。我们把判据连同它的 `isFullRound` 判定函数
逐字借过来，补齐 8 条规则（`.hero-tips span` / `button.chip` / `select.chip` / `.dot` / `.badge-archived` /
`.tobottom` / `.qrow .qkind` / `button.seg`），并加进判据（带变异对照）。

**诚实边界**：我在改之前先拿"放大截图"判过两处，其中一处（参数卡片深底）**是我看错**——
计算样式显示那块 `<pre>` 是透明底、文字 `rgb(15,17,21)`，放大后确认是浅色。
真正可靠的判定顺序是：**计算样式 → 受控对照条 → 肉眼看整页**；只看缩略图会得出假缺陷。
