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
