# daluo Web UI 样式差异审计（对照 dsh 真源）

- **日期**：2026-09-20
- **真源**：`/Users/zhangzhi/Documents/myproject/deepseek-harness`（`dsh-v0.1.6-alpha.2`，HEAD `ddefc45fbc`）的 `packages/client/`
- **被测**：`packages/server/src/ui.ts`（CSS = `:21–1711`）
- **方法**：逐条把 daluo 的值与真源声明对上；**断言就地给证据**（两边 `文件:行号`）。关键几条另外在真实页面上用 computed style 复核（1440×900）。
- **范围**：会话区（头/页签/消息/工具行/输入卡/统计）、侧栏、设置面板。**未覆盖**见 §5。

> 本文只记录**审计结论**。每条偏差的「改不改、怎么改」由用户定；未动任何代码。

---

## 0. 两个基准事实（先钉住，避免照着错的抄）

**① 原型 `dsh-web-prototype` 是手抄简化件，不是真源。** 实证一处：
真源 `ui-conversation/src/client/skeleton/ConversationRoot.module.css:358-361` 的列宽是
`clamp(680px, calc(var(--dsh-conversation-column-width, 0px) * 0.64), 920px)`——那个变量由
`ConversationWidthControls.tsx:135` 按 `container.offsetWidth` **运行时发布**（= 实测列宽）。
原型的 `ChatView.module.css:111` 写成 `clamp(680px, 64vw, 920px)`。
1440×900 实测：真源语义 ⇒ `0.64×1160 = 742`；原型 `64vw` ⇒ `920`。
**daluo 的 `clamp(680px,64%,920px)`（`ui.ts:53`）实测 742，与真源一致 —— 不要照原型改成 `64vw`。**

**② token 层不是审计对象。** `packages/server/tokens.dsh.json` 是由
`.scratch/dsh-style-port/port-tokens.mjs` 从真源**逐字生成**的快照，`ui.test.ts` 逐条比对防漂移。
本审计只看**组件布局与排版值**（那些是手写的）。

---

## 1. 偏差清单

### P1 — 视觉一眼能看出

| # | 面 | daluo | dsh 真源 | 影响 |
|---|---|---|---|---|
| 1 | **消息之间的间距** | `ui.ts:1092` `#stream{…gap:8px}`（实测 `row-gap:8px`） | `ChatView.module.css:49-52` `margin-top: var(--dsh-chat-flow-gap, 16px)` ⇒ **默认 16px**；`8px` 只在 `:62-64` 的 `.flowItem[data-turn-process-answer]`（收起的「过程→答复」对）上被置 | 整条会话**偏紧**。daluo 注释把那个 8px 特例当成了默认（原话「dsh '--dsh-chat-flow-gap: 8px'」） |
| 2 | **代码块圆角与边框** | `ui.ts:1154` `border:1px solid var(--line);border-radius:6px`（实测 6px + 1px） | `ui-primitives/src/markdown/CodeBlock.module.css:4-18` `--dsl-code-block-border-radius:12px`，**全文件无 border 声明** | 代码块比参考「硬」：圆角小一半、多了一圈描边 |
| 3 | **代码块内容区内边距与字号** | `ui.ts:1157` `padding:.5rem .6rem` / `font:12px/1.55`（实测 `8px 9.6px` / `12px`） | `CodeBlock.module.css:78-80` `padding:16px` / `font: var(--dsl-code-block-content-font)`；该 token = `--dsw-font-markdown-code-block` = **11px/19px**（`ui-theme/src/styles/gradient-shadow-text.css:164`） | 代码块内边距只有参考的一半，字号大一档 |
| 4 | **代码块语言条（banner）内边距** | `ui.ts:1155` `padding:.15rem .6rem`（实测 `2.4px 9.6px`） | `CodeBlock.module.css:33-43` `padding:9px 14px`；`.infostring` 11px/18px | 语言标签贴太紧，视觉上像被压扁 |

### P2 — 局部可见 / 数值差一档

| # | 面 | daluo | dsh 真源 | 影响 |
|---|---|---|---|---|
| 5 | **工具行摘要字体** | `ui.ts:1168` `.tool-head{font:12px var(--daluo-font-family-code)}` | `ui-tool/…/ToolRow.module.css:81-90` `.summary{font-size: var(--dsh-content-font-size-secondary,13px)}`，**未设 font-family**（走正文字体族） | 字号小一档 **且字体族是等宽**——工具行与正文观感分家 |
| 6 | **输入框高度** | `ui.ts:1332` `textarea{min-height:52px;max-height:12rem}`（实测 52px / **192px**） | `ui-conversation/…/InputBar.module.css:176-177` `.input{min-height:36px}`（52px 只属 `.hero .input`，`:239`）；上限 `--dsh-composer-text-max-height: 336px`（`ConversationRoot.module.css:331`） | 空会话输入框比参考高一档；长文本**提前 144px 就截断**（192 vs 336） |
| 7 | **引用条（blockquote）** | `ui.ts:1143` `border-left:3px solid var(--line)` | `MarkdownText.module.css:151-155` `border-left:2px solid var(--dsw-alias-label-caption)` | 粗 1px，**且颜色是「边框灰」而非「caption 文字灰」**——比参考淡 |
| 8 | **底部设置入口** | `ui.ts:958` `.panelRow{min-height:36px;padding:7px 8px;border-radius:8px}`（HTML `ui.ts:1739` `#settings`） | 对应真源不是同名的 `.panelRow`，而是 `ui-settings-general/…/SettingsRoot.module.css:16-36` `.trigger{height:42px;padding:0 10px 0 8px;border-radius:12px}` | 入口矮一档、圆角小一档、左右内边距方向也不对（参考是「左窄右宽」） |
| 9 | **设置面板头部 padding-top** | `ui.ts:736` `.setheader{padding:14px 14px 8px 10px}`（height 54px 两边同） | `SettingsRoot.module.css:187-188` `.header{padding:20px 14px 8px 10px}` | 关闭钮那一行的垂直位置差 6px |
| 10 | **设置行分隔线颜色** | `ui.ts:1624` `.setrow{border-bottom:0.5px solid var(--daluo-alias-border-l1)}` | `ui-settings-general` 各 section 行（如 `locale/…/LanguageRow.module.css:6-9`）用 `0.5px solid var(--dsw-alias-border-l2)` | 分隔线比参考淡一档（l1 = rgba(0,0,0,.04) vs l2 = .1） |
| 11 | **行内代码** | `ui.ts:1146` `.md code{border:1px solid var(--line);border-radius:4px}` | `MarkdownText.module.css:163-174` `border:0.5px solid var(--dsw-alias-border-l1);border-radius:6px` | 边框粗一倍、圆角小一档 |
| 12 | **分隔线（hr）** | `ui.ts:1144` `.md hr{border-top:1px solid var(--line)}` | `MarkdownText.module.css:143-149` `border:none;height:0.5px;background:var(--dsw-alias-border-l2)` | 1px vs 0.5px（同一色，粗细差一倍） |

### P3 — 细枝

| # | 面 | daluo | dsh 真源 |
|---|---|---|---|
| 13 | 工具行圆角 | `ui.ts:1168` `border-radius:4px` | `ui-chat/…/ChatView.module.css:73-75` `.callRow{border-radius:6px}` |
| 14 | 会话列左右的**最小**留白 | `ui.ts:1092` `max(0px, …)` ⇒ 窄视口压到 0 | `ChatView.module.css:15` `.scroll{padding:16px calc(var(--dsh-composer-side-clearance) + 16px)}` = 恒定 **32px** 左右（`side-clearance:16px`，`ConversationRoot.module.css:363`） |
| 15 | 模型席位宽度 | `ui.ts:1354` `.modelseat{max-width:260px}` | `ui-model-selection/…/ModelSelect.module.css:15-28` `max-width: min(360px, 45cqw)` |

---

## 2. 已排除的假阳性（差点报错的，留证）

| 项 | 为什么差点误报 | 结论 |
|---|---|---|
| **权限芯片圆角** | dsh `ui-permission-presets/…/PermissionSelect.module.css` 写 `border-radius:24px`，daluo `ui.ts:1244` 写 `14px` | **等价，不是偏差**：28px 高的盒子上，24px 会被 CSS 夹到 `28/2 = 14px`（相邻圆角不得重叠）⇒ 两者都是**胶囊**。`StatsPills .pill` 的 24px 同理 |
| **内容列宽** | 原型的 `64vw` 看着「更像 dsh」 | **daluo 是对的**（§0①）。真源是「列宽×0.64」，不是视口百分比 |
| **消息列居中** | 真源是把 `max-width` 加 `.column{margin:0 auto}`，daluo 是加在容器 padding 上 | **几何等价**：真源 `ChatView.module.css:185` 自己也有 `padding-right: max(0px, calc((100% - var(--dsh-chat-content-width)) / 2))`（用在回底按钮对齐），同一手法。1440 实测两边内容列都是 742。**唯一差别见 P3#14** |

---

## 3. 有意差异（有 spec 出处，不是偏差）

- **侧栏顶部动作列**（32px 动作行替掉 dsh 38px 的「新会话」大按钮）：`spec/web-ui.md` **决策 63**（2026-09-19，用户指定参考图），连 dsh 那两条 38px 断言都在该片**翻面**了。相关元素 `.navList`/`.navRow`/`.viewTabs`/`.taskArea` 一律**不列入偏差**。
- **用户气泡 `min-width:4.5em`**：`ui.ts:1114-1117` 注释记着理由（单字符消息会变成近圆形徽章，像计数徽章）。
- **发送钮 `transform:translateY(-2px)` 与 busy 拉宽态**：`ui.ts:1388-1392`，dsh 无此形态。
- **dsh 有而 daluo 没有的入口**（Finder / Choose an app / More actions 等）：`spec/web-ui.md` 决策 35「无等价物不画假按钮」。

---

## 4. 一致项（抽样逐值核过 —— 说明不是「全都偏」）

**会话头与页签**：`ui.ts:1070` 76px / `10px 28px 0 20px` / `border-bottom:0.5px l3` ↔
`ConversationRoot.module.css:18-20` ✓；tabs gap 36 / margin-top 10 / padding-left 8 ↔ `:172-174` ✓；
tab `0 0 9px` / 13px / 16px / 500 ↔ `:182-187` ✓；active 用 `state-business-primary` ↔ `:207` ✓。

**用户消息**：`ui.ts:1118` 22px 圆角 / `10px 16px` / `specific-bubble` / `calc(22px+delta)` ↔
`MessageItem.module.css:23-41` ✓；`ui.ts:1113` 栈 gap 8 / `min(content*0.702, 82%)` ↔ `:11-22` ✓。

**输入卡**：`ui.ts:1213` 22px 圆角 / `specific-input-major` / `elevation-soft` / gap 12 /
`max-width: content+32px` / `padding-top:8px` ↔ `InputBar.module.css:52-69` + `ConversationRoot.module.css:362` ✓；
textarea `padding:4px 8px 0 14px` ↔ `InputBar.module.css:176-177` ✓；
`ui.ts:1388` 发送钮 34×34 / 999px / `button-info-fill` / `#fff` ↔ `InputBar.module.css:365-384` ✓；
`ui.ts:1347` `.add` 28×28 / 999px / `specific-selector` ↔ `InputBar.module.css:307-312` ✓。

**工具行**：扫光 300px / 2.6s / `bg-base 60%` ↔ `ToolRow.module.css:23-38` ✓；
检视胶囊 `2px 8px` / `0.5px l3` / 999px / 11px ↔ `:174-183` ✓；
IO 卡 12px 圆角 / `markdown-code-block` 底 / `0.5px l1` 边框 / `12px 16px` / `max-height:150px` ↔ `:215-230` ✓。

**统计行**：gap 12 / 13px / `calc(20px+delta2)` ↔ `StatsPills.module.css:8-13` ✓；
胶囊 gap 6 / `1px 8px` / 24px / tabular-nums ↔ `:25-35` ✓。

**侧栏**：`ui.ts:904` 280 / `padding:6px 12px` / `border-right:0.5px l3` / 14px ↔
`SidebarRoot.module.css:10-18` ✓；折叠 `18px 10px 6px` ↔ `:35` ✓；
`.logoRow` 60px / `8px 0 8px 4px` / `margin-bottom:8px` ↔ `:211-214` ✓；
品牌 18px / 600 / 24px / `.04em` ↔ `:263-269` ✓；
会话行 32px / 圆角 8 / `0 8px` / 14px·20px ↔ `ui-workspace/…/Rows.module.css:5-8,106-107,176-177` ✓；
时间 `12px/20px` ↔ `:215-223` ✓；`.regionArea` 负边距 ↔ `SidebarRoot.module.css:507-509` ✓。

**设置面板**：`ui.ts:727` `.setpanel` 800px / `min(800px, calc(vh−48px))` / `max-width:calc(vw−48px)` /
32px 圆角 / `bg-layer-2` / `elevation-prominent` ↔ `SettingsRoot.module.css:87-93` ✓（**逐值全中**）；
`.setnav` 188px / `22px 12px 0` / gap 18 ↔ `:109-111` ✓；
`.setnavtitle` `0 12px` / 16px·24px / 500 ↔ `:117-120` ✓；
`.navcell` 40px / `9px 16px 9px 12px` / 12px / gap 8 / 14px·22px / hover·active 用
`specific-sidebar-nav-item-hover`·`-active` ↔ `:136-157` ✓；
`.setpages` `0 24px 24px` ↔ `:224` ✓。

---

## 5. 本轮未覆盖

- **右栏 dock / 轨迹区 / 终端页 / 文件与预览页 / 变更页 / 引导页**：只看了规则名，未逐值核。
- **暗色主题**：未单独核（token 层是同一份快照，风险低；但组件里直接写死颜色的地方没查，如
  `ui.ts:1107` `.tobottom` 的 `rgba(0,0,0,.12)` 阴影、`ui.ts:807` `.modal .box` 的 `rgba(0,0,0,.18)`）。
- **交互态**（hover/focus/disabled）只核了有真源对照的那几条。

---

## 6. 建议的分批方式

每批**一块相关值一起改**（同一次提交、同一条 spec 决策、同组判据 + 变异），别按「一条一提交」切：

1. **批次 A（P1）**：代码块一族（#2/#3/#4 是同一个组件）+ 消息间距 #1。
   ⚠️ #1 有个**判断**要你先拍：daluo 的 DOM 比 dsh 扁（工具行/回执都是 `#stream` 的直接孩子，
   dsh 里它们包在同一个 flowItem 内），整体升到 16px 会让「工具行紧跟着答复」也拉开 16px。
   两个选项：**A1** 一律 16px（照真源默认）；**A2** 给「过程→答复」那一对保留 8px（照真源的特例语义）。
   → **已按 A1 落地**（2026-09-20，理由见决策 66）。
2. **批次 B（P2）**：#5 工具行字体、#6 输入框高度、#8 设置入口、#9 设置头 padding、#10 设置行分隔线。
3. **批次 C（P2 余 + P3）**：#7 引用条、#11 行内码、#12 hr、#13~#15。
   → A/B/C 三批**一次性落地**（用户「修吧」）。

## 7. 落地状态（2026-09-20 当日，用户「修吧」后）

**§1 的 15 条全部落地**，按 `spec/web-ui.md` 决策 66 收口；`#1` 取 **A1**（真源默认 16px，不照它的特例 8px），
理由写进决策 66（daluo 的 DOM 比 dsh 扁，没有 `.flowItem[data-turn-process-answer]` 那个配对单位可挂）。

- **判据**：`ui-dsh-metrics.test.ts` 逐条钉上表每个值（148 passed，较前 +2 条）；
  `ui.test.ts` 判据 26 的**阳性对照翻面**——它原钉「代码块必须有框 `border:1px solid var(--line)`」，
  而真源 CodeBlock 全文件没有 border ⇒ 改成钉「12px 圆角 + markdown-code-block 底」并**显式断言无描边**。
- **变异**：`.scratch/ui-layout/mutate-layout-gates.mjs` 扩到 **21 条**（原 5 条 + 本批 16 条），
  每条真红（`1–2 failed | 146–147 passed`）、还原后逐字节一致且基线 148 全绿。
  脚本另加一条**锚点唯一性守卫**：锚点命中数 ≠ 1 就当场抛——`replace` 只换第一处，
  锚点不唯一会让变异改到别处、判据「没红」，那会被误读成「这条判据不灵」。
- **活体复验**（真实包，1440×900 / 700×700 / hero 三档）：

| 量 | 实测 |
|---|---|
| `#stream` row-gap / padding | `16px` / `16px 208.797px` |
| 助手 `.msg` 左缘 | 489（与 `.stats`、输入卡同一条列） |
| 输入框 min/max-height | `36px` / `336px`；hero 态 `52px` |
| `.panelRow` | 高 42 / 圆角 12px / 内边距 8px 10px |
| `.setheader` padding | `20px 14px 8px 10px` |
| 模型座位 | `max-width:341.276px`（= 行宽的 45%，**证明 `cqw` 解析在 `.crow` 上、不是视口**）/ 圆角 14px / gap 4px |
| `.crow` container-type | `inline-size` |
| 代码块 | 圆角 12px / 边框 0px / 底 `rgb(249,250,251)`；语言条 `9px 14px` + 11px/18px；pre `16px` + 11px/19px |
| 引用条 / 分隔线 | `border-left:2px` + `rgb(173,178,184)`；`hr` 高 `0.5px` |
| 工具行 | 13px / 正文 sans（`-apple-system…`）/ 行高 24px / 圆角 6px |
| 窄视口 700 | `#stream` padding **32px/32px**（改前是 `0px`） |
| hero 态 | `data-hero="1"`、`#stream` padding `0px`、输入框 `52px` |

## 8. 实施中新发现（**未改**，留给你拍）

活体复核时量到一条**审计漏掉的真偏差**，与本次改动**无关**（改前改后同值，1440 下两版都是这个数）：

**同一个 `--daluo-chat-content-width` 在两个元素上解析出两个值**，因为它是 `clamp(680px,64%,920px)`，
而 `%` 是按**该元素自己的包含块**算的（1440×900 实测）：

| 元素 | 包含块 | `64%` 算出来 | 实际宽度 | 左右 |
|---|---|---|---|---|
| `#stream` 的内边距 | section 内容盒 1160 | 742 | padding 208.8 | — |
| `.stats` / `form` | section 内容盒 1160 | 742 | **742** / 卡片 774 | 489–1231 / 473–1247 |
| `.msg`（助手正文） | `#stream` **内容盒** 742 | 475 ⇒ 夹到 680 | **680** | 489–**1169** |

⇒ 宽视口下助手正文是 680，而它所在的列是 742 ⇒ **右侧空出 62px**（`.msg` 是 flex 子项、
`align-items` 默认 stretch 但被 `max-width` 卡住，于是左对齐留白）。
dsh 那边 `.column{max-width:var(--dsh-chat-content-width)}` 是**真元素**、消息铺满它，
且它的变量是**运行时发布的 px 值**（`ConversationWidthControls.tsx:135`），不存在二次百分比问题。
窄视口反而不受影响（列宽 < 680 时 `.msg` 铺满；而且本次把下限提到 32px 后这条更好了一点）。

**建议修法**（择一，需你拍）：① 把 `--daluo-chat-content-width` 改成 px/容器单位，让它不再逐元素重解析；
② 或给 `.msg` 去掉 `max-width`（决策 65 之后居中已收在容器上，这条 max-width 是冗余且会**少给**的）。
两条都要动**决策 26/65 的判据**（`ui-dsh-metrics.test.ts:42` 那条钉着 `.msg` 的 `max-width`），
所以没在这轮自作主张。**已记入 `TODO.md`。**

---

## 9. 第二轮：把 §5「本轮未覆盖」的面补核（2026-09-20 下午，用户「还有什么其他功能样式不对」）

§5 列的四项（右栏 dock / 轨迹区 / 终端页 / 文件预览变更页 / 引导页 + 暗色 + 交互态）逐条补核之后，
**翻出来的不是零散偏差，是数族整片没对齐**。全部按 `spec/web-ui.md` **决策 67** 落地。

### 9.1 菜单/弹层：不是一套材料，是七套（本轮最大的一族）

dsh 的规矩（`ui-model-selection/.../ModelSelect.module.css:114-128` 原话 *every dropdown reads as the
same material* + `ui-primitives/src/Menu.module.css:17-20`）：**圆角 20px、无实体边框**、底 `specific-menu`、
分离靠 `elevation-prominent`（自带 0.5px 柔光描边）、描边色显式钉 `border-l1`。

| 面 | daluo（改前） | 结论 |
|---|---|---|
| `.modelmenu` | 10px 圆角 + `0.5px l3` 实体描边 | **偏差**（圆角小一半 + 多一圈硬线） |
| `.accessmenu` / `.appmenu` / `.taskmenu` | 8px + `0.5px l3` | **偏差** |
| `.wsmenu` | 8px + `1px var(--line)` + `var(--bg,#fff)` | **偏差** |
| `.sessmenu` | 8px + `1px var(--line)` + `rgba(0,0,0,.14)` 硬阴影 | **偏差** |
| `.modal .box` | 10px + `1px var(--line)` + `rgba(0,0,0,.18)` 硬阴影 | **偏差** |
| `.refs` | 20px + `border:0` + elevation-prominent | **已对齐**（上一轮按 MenuView 做过） |

配套的**行规格**也是两套：`.wsmenu button`/`.sessmenu button` 是 12px/`.25rem .4rem`/圆角 6px，
真源 `Menu .item` 是 **40px / `8px 10px` / 圆角 10px / 14px·22px**。

### 9.2 模型菜单整族小一档（P1 级，肉眼可见）

`.mmcell` 34px/圆角 7/13px、`.mmrow` 30px/圆角 7/13px、`.mmhead` 无 sticky；
真源 `ModelSelect` 的 `.cell` 40px/圆角 10/14px·22px、`.option` min-h 38/圆角 10/14px·20px、
`.groupTitle` **sticky** + `5px 8px 3px` + 12px·18px/500。⇒ **行矮一档、字小一档、圆角小一档，
且长列表里分组标题会滚走。**

### 9.3 抬升面的滚动条重绑（用户原话里的「滚」）

`ui-theme/src/styles/scrollbar.css:11-14` 的 rebinding contract：抬升面（菜单/弹层/对话框）在
**自己的容器**上把 `--dsh-scrollbar-thumb{,-hover}` 重绑到 **l2**，custom property 继承给真正滚动的孩子。
真源做了 12 处（`.panel`/`Menu .list`/`ModelSelect .menu`/`TodoPanel .root`/`QueueDock`/`dockkit .paneBody`/
`TrajectoryTable`/`AttachmentRail`/`PluginManagerPage`/`ModelsSection`/`QuestionComposer`…）。
**daluo 一处都没有**（只在 `body` 给了 l1）。
**为什么一直没显形**：亮色下 `l1 = l2 = neutral-200`（`ui.ts:202-203`）；**差值只在暗色**（700 vs 600，`ui.ts:345-346`）。
⇒ 暗色下设置面板与各菜单的滚动条拇指比参考深一档。已补 `.setpanel`/`.dockpage`/`.trajpane`/`.tododock`/`.qdock` + 七块菜单。

### 9.4 推理正文 / 终端面

| 面 | daluo（改前） | dsh 真源 | 结论 |
|---|---|---|---|
| `.think .think-body` | `font:12px/1.55` **等宽**、**无缩进** | `.thinkBody{padding:4px 0 4px calc(22px + delta)}`，**不覆盖字号**（正文族）；`ReasoningRow:67-69` 记 *secondary tier* | **偏差**（字体族分家 + 漏缩进） |
| `.tout`（终端） | 圆角 12 / 行高 22 / code 底 ✓，字号写死 **12px** | `TerminalBlock:1-7`：`--dsl-terminal-font: var(--dsw-font-markdown-code-block)` = **11px/19px** | **偏差**（三件对了、第四件漏了） |

### 9.5 其余旧式件（写对了地方、用错了皮肤）

`aside.rightdock` 左缘 `1px l2` + `var(--bg)` → `0.5px l4` + `bg-base`（真源 `SidebarRight:31-35`
原话 *this is a column of the page, not a raised surface*）；`.tobottom`（1px + `rgba(0,0,0,.12)` + `ui-sans-serif`）；
`.sysline`（3px 边框灰）；`button.hit`（1px/圆角 6）；`#ask`（`--warn`/`--warnbg`→ warn-secondary/tertiary）；
`.md .code-lang`（1px → 0.5px l2）。均已改。

### 9.6 本轮**未**改（留给拍板，不擅自扩大范围）

> **（2026-09-20 傍晚已全部清完，见 §10 + `spec/web-ui.md` 决策 68；下面保留原文以便对照当初的判断。）**
> 其中第 2、3 条当初的判断**是错的**（`.tgroup-head` 有对应物、DirectoryBrowser 的值可抄），§10.2 记了。

1. **`.msg` vs `.stats` 列宽**（§8 那条）：仍在，需你选①或②。
2. `.tgroup-head`（工具组头）：`1px dashed var(--line)` + 12px 等宽。**dsh 没有对应物**（工具组是 daluo 特有的
   折叠单位），照抄没有基准 ⇒ 未动。
3. `.modal .phead/.pfoot/.prow/.ppath`：卡片外壳已对齐，**里面的行仍是 12px 等宽 + 1px 分隔线**（dsh 的
   DirectoryBrowser 是另一套结构，逐值对不上）⇒ 未动。
4. `.chip` / `select.chip`（1px 边框 + 999px 胶囊）、`.railmark`（8×2 导轨刻度）、`.wsmenu .wsm-sub`(10px 等宽)、
   `.wscount`/`.sesspath`(11px)、`.badge-archived`(10px 等宽 + 1px 边框)：细枝，且多数**没有 dsh 对应物**，
   留着等你点。
5. **文件页/变更页/终端页/预览页的逐值核**：本轮只核到「dock 壳 + 终端字号」这一层，
   `.frow`/`.grow`/`.dline`/`.fhead`/`.ghead`/`.dhead` 这些行**只做了 token 抽查（看起来已对齐），没逐值对**。
6. **暗色下其余写死色**：只查了 `.tobottom`/`.modal .box` 两处（已改）；`ui.ts` 里 `rgba(0,0,0,…)` 的其余出现没扫。

### 9.7 判据与变异

- 判据：`ui-dsh-metrics.test.ts` 新增 `片⑩`（6 条断言 + 3 条变异对照）。单文件 158 → 全过。
- 变异：`.scratch/ui-layout/mutate-layout-gates.mjs` **21 → 35 条**（㉒–㉟），每条真红、还原后逐字节一致。
- **两条既有变异锚点被本轮改动打断**，已就地修（守卫都当场逮到了）：
  `.refs` 那条的短锚点先命中了新改的 `.sessmenu`；`.tododock` 那条的尾巴 `}` 不再紧跟 `overflow:hidden`。
  ⇒ **纪律：变异锚点绑在整条规则的前半段（含选择器），不依赖规则尾部。**

---

## 10. 第三轮：§9.6 那六条欠账逐条清（2026-09-20 傍晚，用户「做吧，改吧」）

`spec/web-ui.md` **决策 68** 是这轮的正式记录，这里只记**审计侧的新结论**（含两处上一轮判错的）。

### 10.1 第 1 条（列宽）是**真 bug**，不是取舍

1440×900 实测（量了两遍，改前改后各一遍）：`--daluo-chat-content-width` 在 `#stream` 内边距上解出 742、
在 `#stream` 的孩子 `.msg` 上解出 680（`%` 按各自包含块）。修法是**照 dsh 的形状发布 px**
（`ConversationWidthControls.tsx:135` 就是运行时发布），挂在 `applyDockLayout()` 一处。
改后复量：`.msg` 742 / `.stats` 742 / composer 卡片 774 —— 三条同轴、正文右侧那 62px 归零。

### 10.2 上一轮**判错两条**（记下来，因为都是「判定基准选错」同一类）

1. **`.tgroup-head` 不是「dsh 没有对应物」**——它就是 dsh 的**回合过程折叠**
   `ui-chat/chat/TurnProcessNodeView.module.css`。上一轮只搜了「tool group / collapsible」这些词，
   没意识到它在 dsh 里叫 *Turn process*。真源说它**不是盒子**（`border:none` + `border-bottom:0.5px l2`
   发丝线、33px 含 8px 留白、14/24 正文）⇒ daluo 的「1px 虚线框 + 12px 等宽」两样都不对。
2. **`.modal .box` 的 r20 是「收族收过头」**——上一轮把七个弹层当一族收成 Menu 的 r20，
   但 dsh 的模态是**另一支原语**：`ui-primitives Modal.module.css` `.dialog` 是 **r24**。
   ⇒ **dsh 的圆角是按角色给的字面量，不是一枚全局 token**（菜单 20 / Modal 24 / 按钮 14、18）。
   以后报「弹层圆角」必须标清**哪一族**的弹层。

### 10.3 第 3 条：dsh 的目录选择器**结构不同但值可抄**

上一轮写「dsh 的 DirectoryBrowser 是另一套结构，逐值对不上」——对，但**能对的部分不少**：
卡片尺寸（`min(680px,100%)` / `min(500px,100dvh−32px)`）、头（`16px 14px 8px 24px` + gap 8 + 一条 0.5px l3）、
题（16/24/500）、路径（13/20/500 tertiary，**不是等宽**）、列（`16/16/16/24` + gap 2）、
行（28px / 4px / r6 / 13-20-500 / `interactive-bg-hover`）、尾（`16px 24px` + gap 8 + 折行 + 0.5px l3 顶线 +
主键 min-width 72）、状态行（12/18 secondary）——**十一处全部有出处**。
「结构不同」不该推出「值对不上」。

### 10.4 第 4 条：细枝里**只有一件**真没有 dsh 对应物

`.chip`/`select.chip` → InputBar `.select` + `.add`（有）；`.railmark` → `TurnNavigator`（**有**，我上轮说没有）；
`.sessrow input.sessname` → `Rows` `.renameInput`（有）；`.wscount`/`.sesspath`/`.sws` → `Rows` 的 12/20 tertiary（有）；
`.taskHead .taskCount` → `TodoPanel` `.progress`（有）。**只有 `.badge-archived` 真没有**
⇒ 归本页徽章族（`.pvbadge`/`.mmbadge`，而那一族的形状本身就是从 dsh 轨迹表的 kind 徽章来的，**间接有出处**）。

### 10.5 第 5 条：文件/预览面**基本已经对上**，抓到三处

逐值对 `ui-sidebar-files FilesBody.module.css` 与 `TextPreview`：`.fhead` / `.frow` / `.ftree` / `.fnote` /
`.fview` / `.fline` **全命中**（上一轮的 token 抽查结论是对的）。三处真偏差：
`.ffilter` 的 `1px l1` → `0.5px l2`（`ui-sidebar-browser Browser .address` 才是它的真源：
38px 工具行里的 28px 内联输入，r6 / bg-layer-1 / `font:var(--dsw-font-xxs-12)`）；
`.frow.other` 的整行 `opacity:.6` → **颜色降级**（dsh `.other` 是 `color:tertiary` + `cursor:default`，
且 `.other:hover` 把悬停底让掉）；`.dbody`/`.taskout` 的字号 → code 字体 token（**自相矛盾型**：
底已经走了 `markdown-code-block` token，字体却另写 12px）。

**`.ghead`/`.grow`/`.dhead`/`.dline` 确实没有 dsh 对应物**——把 `packages/client` 的 44 个 `ui-*` 包列全核过，
**没有 git/diff 这一支**。它们的对齐目标只能是本页自己的族，本轮未动，如实记账。

### 10.6 第 6 条：写死色扫完，**两类是「不改」**

全 CSS 区段扫描后只剩三类：`body` / `@keyframes flashbg` 的旧 var 字面兜底（退场）；
`button.primary` 的 `color:#fff`（dsh 原文 *Static white, not the foreground token* ⇒ **保留**）；
`.ft-image/.ft-video` 的 `rgb(139,118,246)`（dsh `FileTypeIcon.module.css:3` 自己刻意写死的
`--dsh-file-type-violet`，注释说明设计平台没有对应紫 token ⇒ **保留**）。
顺带核了 `.ft-*` 全族九条与 dsh 的映射：**逐条一致**。

**一条差点改错的**：我曾把 `button.primary` 的 `#fff` 换成 `label-primary-foreground`（看着更像「用 token」），
上一轮那条断言当场把它拦下，回去读 dsh 原文才发现是**刻意的静态白**。
⇒ **「用 token」不是无条件的：dsh 明说某处不走 token 时，照抄那处的不走。**

### 10.7 判据与变异

- 判据：`ui-dsh-metrics.test.ts` 新增 4 条 + **两条旧断言翻面**（`.modal .box` r20→r24、`.ffilter` 1px→0.5px），
  单文件 **158 → 163 全过**；`server` 包全量、`typecheck` 干净。
- 变异：**35 → 49 条**（㊱–㊾），每条真红、还原后逐字节一致 + 基线绿。
- **又一条旧变异锚点被本轮打断**：⑩ 的锚点 `font:var(--daluo-font-markdown-code-block);white-space:pre`
  在我把 `.dbody`/`.taskout` 也换成该字体 token 后命中 **3 处**（`pre` 是 `pre-wrap` 的前缀）——
  唯一性守卫第二次挡在「判据看起来不灵」之前。**锚点要绑到含选择器或收尾 `}` 的整条规则上。**
- **收尾时同步两条上一轮的判据**（改动面扩到了它们的靶子，不是判据写错）：
  - `ui-scale.test.ts`「视口尺寸三处」原钉 `.modal .box` 的 `max-width:92vw` / `max-height:70vh`，
    模态改形后改核新形状的 `width:min(680px,calc(var(--ui-vw) * 0.92))` /
    `max-height:min(500px,calc(var(--ui-vh) - 32px))`；该条**管的仍是「视口尺寸不许写死」**。
  - `theme-tokens.test.ts` 的「整圆配 corner-shape」变异靶子从 `button.chip`（已不整圆）换成 `.tobottom`。
    **同一只靶子第二次被迫换人**（前一任 `.hero .hero-tips span` 死于 09-17 hero 对齐）⇒
    挑靶子要挑**形状来自 dsh 原语、改动概率最低**的（胶囊按钮 / 开关 / 圆点）。
- **全量闸的两边都要如实记**：本机全量 `2829 tests` 里 **13 failed 全在 `packages/core/test/agent/tools/grep-glob.test.ts`**
  （本机 `rg not found`；`git diff --stat -- packages/core` 为空）⇒ **环境项，不是本轮回归**；
  `packages/server` 单独跑 **622 全过**。（本会话先前记的「23 条环境项」这次只复现 13 条，
  差额那 10 条 seatbelt 项本轮没红——环境差异，两边都不许糊弄。）

