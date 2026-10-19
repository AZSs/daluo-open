# 大罗品牌标记 · 提示词 / 设计 brief

用途：拿去文生图（Midjourney / SD / 即梦 / DALL·E）或交给设计师出参考图；
我拿到参考图后**逐字实读它的构造**，描成单色矢量，再接进侧栏 logo 行 / 空态 hero / 浏览器 favicon。

## 一、定位（一句话）

大罗 = 道教三十六天最高一重「大罗天」，天外之天。标记 = **一朵中国祥云 + 云上一点（明珠）**，
读作「九霄云外有神仙」。

## 二、中文提示词（可直接粘）

```
东方道教风格的单色品牌标记：一朵中国祥云（如意云头），云上方一颗明珠——寓意「九霄云外有神仙」。

主体：传统祥云纹，起笔有卷云（螺旋），云尾流动、线条有粗细变化（气韵），
不是西式的天气云朵、不是卡通云。
构成：云在下、珠在上；珠落在云头凹处的上方留白里，与云留一道细缝但不远离。
气质：古雅、留白、有仙气；参考汉漆器云气纹 / 青铜器云纹 / 织锦祥云的味。
用色：单色纯黑（或纯白），只用负空间做层次，无渐变、无投影、无 3D。
硬约束：缩小到 16×16 像素仍要认得出来（它要做侧栏图标与浏览器标签页），
所以剪影要简、块面要清、元素不超过 3 组、不要发丝级细线。
输出：SVG 矢量优先；位图则纯色剪影、居中、背景透明（黑底白形或白底黑形都行）。
```

## 三、English prompt

```
Minimalist monochrome brand mark: a Chinese auspicious cloud (xiangyun / ruyi cloud head)
with a single small pearl floating above it — "beyond the nine skies there are immortals".

Cloud drawn in traditional Chinese cloud-scroll style: a spiral curl at one end, a flowing
tapered tail, visible line-weight variation. NOT a Western weather cloud, no cartoon puff.
One solid pearl above the cloud's hollow, with a thin clear gap, not touching.
Mood: ancient, elegant, serene, generous negative space; Han lacquer cloud-scroll or
bronze-age cloud motif.
Flat single color, pure black on transparent, negative space only — no gradient, no shadow,
no 3D, no outline style.
Hard constraint: must stay legible at 16x16 px (it becomes a sidebar icon and a browser
favicon) — bold simple silhouette, at most three element groups, no hairline details.
Center it in a 32x32 grid, transparent background, SVG-ready.
```

Negative prompt:

```
cartoon cloud, weather cloud, fluffy cloud, emoji, cute face, eyes, mascot,
3D render, gradient, drop shadow, glow, outline style, hairline strokes,
text, letters, watermark, multiple clouds, busy ornament, drop shadow
```

## 四、参考纹样关键词（帮模型/设计师对味）

- 祥云纹 / 如意云头（对称云头，两侧起卷）
- 云气纹（汉漆器、铜镜：长条流动的云气带，带螺旋卷）
- 卷云纹 / 云雷纹（青铜器：方折或圆转的云）
- 云肩、织锦团花里的团云

## 五、我收图后的判据（不靠感觉）

1. **真 16px 栅格**（canvas 栅格化后 ×10 放大看，不用缩放猜）——剪影认不认得出；
2. **48px hero** 与 **16px 侧栏 + daluo 字样**并排看；
3. 亮/暗两档（标记走 `currentColor`，亮色 `#0f1115` / 暗色 `rgb(249,250,251)`）；
4. 描成矢量后**单色、无外部资源**（页面 CSP 禁外链，图标一律内联）。

## 六、终端档（TUI 空会话首屏的「层天」）

标记在两种媒介上**共享故事、不共享几何**——这是一次有实测依据的决定，不是漂移：

| 位置 | 形 | 几何来源 |
|---|---|---|
| web 侧栏 20px / 空态 hero 48px / favicon 16px | 祥云托明珠 | `packages/server/src/brand.ts` 的 `BRAND_MARK_PATH`（三处逐字同源，`packages/server/test/brand-mark.test.ts` 钉住） |
| TUI 空会话首屏 | 层天：三层逐级收窄 + 明珠 `◆` + 星 `✦` | `packages/cli/src/tui/welcome.ts` 的 `图形` 常量（6 行，全单列宽字形） |

**为什么终端不复用 `BRAND_MARK_PATH`**：把 32 格 viewBox 的曲线栅格化到终端，盲文点阵 24 列 × 8 行
（48×32 点）只得到半调噪点——卷云头的曲率半径只有 2–3 个点，比像素还小。三条路都试过：
① 超采样（每点 6×6 子采样取覆盖率）+ 去孤立点；② 程序化重画（阿基米德双螺线 + 圆珠 + 云尾）；
③ block 半格（`▀▄█`，像素是正方形、垂直分辨率翻倍）。都读不出「祥云」，②甚至被读成两只眼睛。
放大到能读的程度（同一份 path 栅格化到 32 列 × 10 行）会让空会话卡片涨到 19 行，而 24 行终端的
正文区只有 18 行；用户实机对比后判定**不如层天好看**。

**两档的共同点（这条要守住）**：都表达同一句话——「九霄云外有神仙」。终端档里 `◆` 就是那颗明珠、
`✦` 是星，且与顶边标题 `◆ 大罗 daluo`、状态栏、`?` 面板用的是**同一套字形**，所以它和一个 `◆`
开头的标题读作同一个标识，不是屏上第二个标志。

**规矩**：终端档**不许**改用盲文点阵或块字符——那就成了位图栅格化，字形同源关系断掉、视觉也立刻变脏。
判据在 `packages/cli/test/tui-layout.test.ts`（「卡片里不出现 U+2800–U+28FF / U+2580–U+259F」）。
**新增第三处媒介时先问一句「它有没有 32px 以上的空间」**：有（README 头图、发布页、官网）→ 用祥云
`BRAND_MARK_PATH`；没有（终端、状态栏、通知标题）→ 用层天。
