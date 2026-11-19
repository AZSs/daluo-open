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

## 演进：章节教学闭环——带走要点 + 折叠自测（`P1-p`，2026-11-19）

**缺口（研究结论）**：本仓 5 章是写给**实现者**的（反直觉清单 / 关键设计决策 / 为什么不是另一种写法），
但**没有练习/自测/面试题**——学习者读完无法自查「我到底记住了什么」。若存 22 章每章都有
「检测题 / 双岗面试 / 带走要点」。本仓不照抄它的课程体量（那是课程产品），只补**最小闭环 + 闸**。

**契约**（`scripts/docs-site-chapters.ts`，`check:site` 的第九类检查）：
- 每章必须有 **1 个** `<section class="takeaways" id="takeaways">`，内含 **≥ `MIN_TAKEAWAY_ITEMS`（3）条**
  `<li>` 带走要点；
- 同一块内必须有 **≥ `MIN_QUIZ_ITEMS`（3）道** `<details class="quiz">` 折叠自测题；每道都要有
  `<summary>`（问题）与展开后的 `<p>`（参考答案）——只有问题不算闭环；
- 章节页 **5/5** 都要过（少于 5 章沿用既有「编写中」语义，只提醒不红；但**已产出的每章**都要过）；
- 零 JS：自测用原生 `<details>` 折叠（与「静态页零外部依赖」一致）；样式进 `docs/assets/style.css`
  的 `.takeaways` / `details.quiz` 两个块（用既有语义色 token，不引新依赖）。

**闸**：`check-docs-site.ts` 的第九类检查（实现在拆出的 `docs-site-chapters.ts`，避免动 ceiling）；
**闸内自检**覆盖合法样例与三类违规（缺要点 / 题不足 / 缺参考答案）；红证明：删掉任一章的
`takeaways` 段 ⇒ `check:site` exit 1 并报「章节缺带走要点」（见 `test/scripts/docs-chapters.test.ts`）。

**边界（如实记）**：闸只能判**结构**（有没有、几条、有没有答案），判不了「要点写得对不对 / 题目好不好」
——内容质量仍靠评审；不要求每题有唯一标准答案（参考答案是给人对照的，不是判分器）；5 章之外的新章
若加进 `docs/chapters/` 会自动纳入本检查（`EXPECTED_TEACHING_CHAPTERS` 只用于「5 章都产出」的口径）。

**测试**：`test/scripts/docs-chapters.test.ts` 3 例——纯函数六种形态（合格 / 缺要点 / 要点太少 /
题不足 / 缺问题 / 缺答案）；真仓 5 章逐章断言 ≥3 要点 + ≥3 折叠题；夹具站点删掉第 1 章 takeaways 段 ⇒
`check:site` exit 1 且报「章节缺带走要点」。

## 演进：页脚基准 commit 可核 / 自述不过期（`P2`，2026-11-19）

**缺口（研究结论）**：5 章课程页由**当时没有 `.git` 的副本**产出，页脚「本次解读基于 commit `82cdc53`/
`3efdfa5`」只能写「未能本地核对」——读者无法判断这是真基准还是编的。本仓现在有 `.git`，站点闸
**已支持**「声明了却取不到 ⇒ 错」（`readAtCommit` 解析基准，引用/摘录对着它核），但页面文案**没跟着更新**：
正文与页脚仍写「本副本没有 `.git` / 无法核对」，成了**过期自述**（会让人以为这份解读从未被核）。

**做法**：
- 站点闸新增一档纯函数检查 `checkStaleBaselineDisclaimer`（`docs-site-chapters.ts`）：当基准
  **已验证**（`.git` 可用且声明 commit 解析得到）时，页面不得再出现「本副本无 `.git`」「没有 `.git` 目录」
  「无法在本地核对」「not a git repository」这类自述 ⇒ 报「页脚基准自述过期」；副本真没有 git 时
  （`baselineVerified=false`）**不判**——那时自述是诚实的。
- 5 章文案改成**核对结论**：页脚「任务书指定；本仓有 `.git`——该 commit 存在、正文引用位置均由
  `npm run check:site` 对着它核对」；「未核实」callout 保留「本副本之外的事实（CI 运行结果、并行产出进度）
  仍不当作已核实」这句**诚实边界**，只删过期的 git 自述。
- 闸的既有档不变：声明 commit 在历史里不存在 ⇒ **错误**（不是提醒）；`.git` 缺失 ⇒ 降级提醒。

**边界（如实记）**：①「hash 存在」≠「基于它审过全文」——后者由既有摘录/引用对照判（对着该 commit 读源
文件）；②仓库历史被改写/用浅克隆时基准解析失败 ⇒ 闸红（这是想要的：**基准不可核就不许假装核过**）；
③「该 commit 时代码形态」之外的叙事（真跑数据、CI 结果）仍是转述，页面如实标注，不因 hash 可核而升级。

**测试**：`test/scripts/docs-baseline.test.ts` 3 例——纯函数三态（已核对+旧自述 ⇒ 过期；已核对+核对结论
⇒ 通过；无 git 不判）；**5 章页脚声明的 commit 用 `git cat-file -e` 独立复核真存在**；夹具把旧自述写回
第 2 章 ⇒ `check:site` exit 1 并报「页脚基准自述过期」（红证明）。

## 演进：每章「可复现命令」替代源码快照（`P2`，2026-11-19）

**缺口（研究结论）**：若存把 60 个源码文件**复制**进课程目录当"锚点"（`docs/learning/source/course/`）——
好处是引用不会因仓库演进而失效，代价是**第二真相源**：快照与真实代码没有一致性保证，读者看到的可能是
过期/走样的版本。本仓的红线是不造第二真相源；但课程页此前的"现场证据"只有摘录+行号（对基准 commit 校验，
见上一节），**没有一条命令让读者自己在当前仓里复算**。

**做法**（不复制快照，改给命令）：
- 5 章各加 `<section class="repro" id="repro">`「可复现命令（自己跑一遍）」，每章 **≥ `MIN_REPRO_COMMANDS`(3) 条**
  `<code>` 命令 + 一句说明该命令验证什么；TOC 加入口；样式进 `docs/assets/style.css` 的 `.repro`；
- 命令**只允许只读程序**（`允许命令程序`：git/grep/ls/wc/node/npm/cat/sed/head/tail/find），
  且禁写/删/装/联网/shell 注入片段（`禁止命令片段`：`rm`/`mv`/`sudo`/`npm install`/`curl`/`wget`/`>`/`$(`/
  `| sh` 等）——课程页不该教危险操作；
- 站点闸新增第九类检查 `checkReproCommands`（`docs-site-chapters.ts`，逐章）：缺段 / 条数不足 /
  程序不合法 / 含危险片段 ⇒ 错误；闸内自检覆盖这四态。

**真跑证据（本提交）**：每章抽 1 条共 **5 条**在本仓真跑，全部退出码 0——
①第 1 章 `git cat-file -t 82cdc53`；②第 2 章 `ls packages/core/src/session/scheduler/steps/*.ts | wc -l`；
③第 3 章 `npm run check:tool-defs`；④第 4 章 `wc -l packages/core/src/session/compaction.ts`；
⑤第 5 章 `ls packages/team/src/*.ts | wc -l`（由 `test/scripts/docs-repro.test.ts` 每次全量重跑）。
红证明：夹具把一章命令删到 2 条 ⇒ `check:site` exit 1 并报「可复现命令不足」。

**边界（如实记）**：①命令验证的是"读者能在本仓复算这条路"，不是"页面每句结论都被该命令验证"——
引用真实性仍由摘录对照基准 commit 判；②命令只读且离线（不装包/不联网），因此不会复现"真跑模型/基准数字"
（那些要凭证与成本，页面如实标为转述）；③命令依赖本仓环境（Node/git/npm 已就位）——这是文档站读者画像。
