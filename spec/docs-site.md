# 源码解读站（`docs/`）

> 状态：**accepted（2026-11-19 补入口与引用闸，若存对比吸收 `P0-10`）**。`docs/` 是本仓的**源码解读站**：
> 零构建静态 HTML（零 JS / 零外部依赖，可直接 `file://` 打开 checkout 里的文件），不是构建产物。
> 闸实现见 `scripts/check-docs-site.ts`（**八类检查的唯一来源**；本 spec 不复述类别细节）。

## Problem Statement

站点有总览地图 + 5 章深潜，另有一整目录 spec 设计记录，但：
① 根 `README.md` **0 次**提到 docs —— 从首屏走不到站点；
② 页面里的设计记录只写成 `<code>spec/x.md</code>` **纯文本** —— 读者要自己拼路径去仓库找，等于没有入口；
③ 这两条没有任何闸守着，靠人记得「顺手加个链接」必失守（与 `P0-10` 研究结论一致）。

## Solution

读者路径变成**双向可点、且有闸**：`README` → `docs/index.html` → 章节页 → 正文里的 `spec/*.md` 链接。

### 决策 1：页面里的 `spec/*.md` 必须是链接

正文引用设计记录处包成 `<a href="../spec/x.md"><code>spec/x.md</code></a>`（章节页多一级 `../../`）。
链接**指向的文件是否存在**由第 3 类（本地链接存在）统一判——同一个相对路径解析器，不造第二套。
删掉/改名任一份 spec ⇒ 该页面的链接失效 ⇒ 闸红。

唯一豁免：`spec/xxx.md`（讲解「仓库相对路径」写法的**占位示例**，不是真文件；常量 `SPEC_PLACEHOLDER`）。

### 决策 2：根 README 必须链 `docs/index.html`

第 8 类（`checkReadmeLinked`）判：根 `README.md` 里必须出现 `docs/index.html`。
README 不在受检面时（子目录 / 夹具场景）**不报**——那是「不在受检面」，不是「通过」。

### 决策 3：闸的分类是符号，不是清单

检查分八类（结构 / SVG 良构 / 本地链接存在 / 图内文字几何估算 / 源码引用真实性 / 摘录正文与出处相符 /
spec 名必须可点 / README 必须链站点）。**看 `scripts/check-docs-site.ts` 头注释**，本 spec 不抄第二份
（枚举必漂，见 `CLAUDE.md`「枚举/清单不复述」）。

## Testing Decisions

- **测什么**：闸自身的两类新判定必须会红——裸 `<code>spec/x.md</code>` 必报、已链接形态与
  `SPEC_PLACEHOLDER` 不报；README 缺链接必报（在 `selfTest()` 里逐条证）。
- **闸的闸**：`scripts/gate-registry.ts` 的 `check:site` 夹具复制 **`docs/` 与 `spec/` 一起**进临时根
  （页面 `../spec/…` 链接要能解析），注入一张坏页 ⇒ 退出 1；不注入 ⇒ 退出 0。由 `check:gates` 每次真跑。
- **在哪测**：`scripts/check-docs-site.ts` 的 `selfTest()`（内建）+ `check:gates`（夹具真跑）；
  `npm run check:site` 在真仓上判 6 个页面。

## 边界（如实记）

- **发布形态未核实**：仓内 `.nojekyll` 在 `docs/`，但 `.github/` 已撤（`spec/gate-red-proof.md` 记 CI 撤销）。
  页面里的 `../spec/…` 是**仓库相对路径**，在 checkout（含 `file://`）成立；若将来以 `docs/` 为根发布
  GitHub Pages，这些链接会跑到发布根之外——发布时需要把根设成仓库根，或改成可解析的绝对 URL 并同步改闸。
  今天不为此新增构建步骤（那会把「零构建」这个优点换掉）。
- 页面引用源码的**行号**会随代码漂移：第 5/6 类对着页面声明的基准 commit 判（取不到时降级提醒），
  不追工作树——这是「基于 X 的解读」这个承诺的边界，见 `scripts/check-docs-site.ts` 头注释「基准感知」。
