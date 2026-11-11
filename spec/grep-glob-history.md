# grep-glob.md 的演进记录（2026-11 从 `spec/grep-glob.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：搜索边界参数（2026-10-14，`G2-51`）


**缺口**：上游那条要三个边界参数（`respect_git_ignore` / `max_matches_per_file` / `total_max_matches`），
本仓此前**阈值全写死在实现里** ⇒ 模型想「连被 gitignore 的一起搜」或「每个文件只给我一条」都做不到
（`head_limit` 是唯一已经暴露的那个）。

**落法**（三个参数各自映射到 rg 的原生开关，**缺省零回归**）：

| 参数 | 映射 | 缺省 |
|---|---|---|
| `total_max_matches` | 本仓叫 **`head_limit`**（既有，模型可控，0 = 不截断） | 250 |
| `respect_git_ignore` | `true` ⇒ rg 默认；`false` ⇒ 加 `--no-ignore` | `true` |
| `max_matches_per_file` | `--max-count N`（rg 的**每文件**上限） | 不限 |

**兜底路径（rg 缺席）也认这些参数**：`max_matches_per_file` 在 `nodeGrep` 的逐行循环里数（判据用
`setRgProbe(() => false)` 确定性打那条路）。**如实记一条边界**：`respect_git_ignore` 在兜底路径上**做不到** ——
纯 Node 遍历**没有 gitignore 引擎**（它本来就只跳过 `node_modules`/`.git`），所以兜底结果可能比 rg 多；
这条写在这里，不让它成为「以为配了就准」的错觉。

**判据**（`core/test/agent/tools/grep-glob.test.ts` 4 条新增）：`respect_git_ignore:false` ⇒ 连被忽略的也搜到
（**rg 只在 git 仓里套用 `.gitignore`** —— 实测；所以判据先 `git init`，git 不可用时退化成只验「显式关掉搜得到」
那一半）／缺省 ⇒ git 仓里那文件看不见／`max_matches_per_file:1` ⇒ 同一文件只出一条／**兜底路径同样认它**。
既有 `head_limit` 三条判据继续绿。**变异 4/4 真红**（忽略 `respect_git_ignore` / 永远 `--no-ignore` /
忽略 `max_matches_per_file` / 兜底不认每文件上限）。

**另一条相关裁定（`G2-31`）**：发现层工具**早就不过 shell**（`grep-glob.ts` 用 `execFile('rg', …)` 直起；
要沙箱时包 `sandboxLaunch` 的 inner 形态）—— 那一半**已满足**；条目里的另一半是「**打包** ripgrep」，
本仓**不打包**（零依赖取向 + 已有纯 Node 兜底），触发条件写进 `TODO.md` 那条。

## 演进：兜底路径的字符集解码（2026-10-21，`P1-01` 的 grep 那半）


**缺口**：`read_file` 早在 `G2-02` 就改成「按字节读 + 按文件里的声明解码」（`net/charset.ts`），
但 `grep` 的**内置遍历兜底**仍是 `readFile(..., 'utf8')`。后果比乱码更隐蔽：一个 GBK 的 HTML
或带 BOM 的 UTF-16 文件里，`中文` 这条 pattern **一条都匹配不上**，而工具返回的是**干净的空结果** ——
模型会据此认定「这个仓库里没有这个词」，然后基于空集推理。`rg` 那条路自带 BOM 处理，对 GBK 同样无言
（它只认 UTF-8 族），所以两条路都得先有口径。

**落法**：
- `文件字符集声明(path, 字节)` 从 `agent/tools/read-file.ts` **上移**到 `net/charset.ts` 并导出
  —— 两处各写一份必然分裂成「read 认得、grep 认不得」（这正是本条缺口的成因）。
- 兜底路径改成 `readFile(路径)` + `解码文本(字节, 文件字符集声明(r, 字节))`，口径与 `read_file` 逐字同源：
  **只认声明**（BOM / HTML 的 `<meta charset>`）、**不认识就按 utf8 解**（grep 无正文可附注，故不标注，
  但「不猜」这条没变）。
- 二进制嗅探（NUL）继续在**字节**上判，带 BOM 的 UTF-16 例外 —— 与 `read_file` 的护栏 3 同款：
  那种文件整篇是 `0x00`，而 BOM 是文件自己说的「我是文本」。

**判据**（`core/test/agent/tools/grep-glob.test.ts` 3 条新增，都走 `setRgProbe(() => false)` 确定性打兜底）：
① GBK 的 HTML（`<meta charset="gbk">` + `D6 D0 CE C4`）里搜 `中文` ⇒ `total=1` 且行内含中文；
② 带 BOM 的 UTF-16LE 文件里搜 `中文目标` ⇒ `total=1` 且**行号正确（第 2 行）**；
③ 真二进制仍被跳过（放宽解码不等于把二进制当文本）。

**变异 3/3 真红**（解码改回 `字节.toString('utf8')` 一条就足以让 ①② 同时红，③ 保持绿 ——
这次只做了这一种变异，因为它正是被修掉的那个写法本身）。

**边界（同一天补齐，见下节）**：`rg` 那条路一开始**没有改** —— 它自己的编码处理（BOM 感知）在，
但 GBK 这类「要显式 `--encoding` 才认」的编码仍然搜不到。
