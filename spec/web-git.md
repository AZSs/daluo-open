# web-git：工作区 git 事实（变更面板 + 改动页 + 分支芯片 + 提示词那行）

> 状态：**accepted（已实现，2026-09-18）**。用户口径（ZCode 界面截图后的「这种咱们有吗」→「做」）：
> 先说清一件事——**dsh 的 web 端没有 git 面板**（`packages/client` 里没有 ui-git；git 在它那儿只是文件类型图标），
> ZCode 那一块是它自己的产品形态。所以这一片**不是「对齐 dsh」**，是「我们缺、且值得有」的一条。

## Problem Statement

我们的页面**没有 git 面**：改了什么、在哪个分支、和上游差多少，全得去终端里问。更早的一处缺口更根本：
`env.gitStatus` 这条接缝**只有声明与消费、没有生产者**——`request-step` 把它推进动态 context 块、
`assembler` 按它设 `isGit`，但 CLI/server 谁都没算过它 ⇒ **模型从来没收到过 git 上下文**（跑遍全仓只有
`ctx.workspace.gitStatus` 的读写，没有一处赋值）。

## 关键决策

1. **只读派生**（三原则①）：只跑只读命令，事实来自 git 自己——不落盘、不缓存、**不进事件日志**
   （会话真相仍在 JSONL，这里是**工作区**的真相）。页面每次打开现读。
2. **命令不过 shell**：一律 `execFile('git', argv)`（`bash.ts` 的同一条纪律）。路径是用户可控的 ⇒
   **路径门**（`safeGitPath`：只收仓库内相对路径，绝对/`..`/NUL 一律拒）+ argv 直传，两层都在。
3. **一切有界**：条数上限 `GIT_MAX_FILES=500`、diff 字节上限 256KiB、单命令超时 8s。
   超了**如实说**（`truncated`）——「读不完」不许装成看全了。
4. **不是仓库不是错误**：`{ isRepo: false }`，`error` 留空。页面据此不画 git 面（**不画假芯片/假面板**），
   提示词那一行也不塞东西（与「没接」一样安静）。只有「是仓库但读不到」才填 `error`。
5. **一处算、两处用**：`readGitFacts` 是事实层，`formatGitStatus(facts, maxFiles)` 是给系统提示词的
   **一行/几行文字**——生产者放在 core 的 runner 里（给了 `cwd` 就现读一次），于是 CLI / HTTP / MCP
   **三个入口一起接上**；显式传入的 `env.gitStatus` 仍然优先（调用方/测试覆盖不被现读盖掉）。
6. **git 状态走动态 context 块，不进静态 system**：静态前缀要**字节稳定**，git 会变——这条是判据里
   明确钉住的（第一版我把「未提交改动」当签名，结果被静态提示词里那句「覆盖未提交改动」误报）。
7. **呈现侧**：dock 里加两类（注册表各一条，引擎一行没改）——
   `git`（变更，不认地址：分支/上游/领先落后 + 变更清单）与 `diff`（改动，**认地址** = 文件路径 ⇒
   同路径 reveal 同一枚，与预览页同一套资源语义）。会话头加一枚**分支芯片**（只在是仓库时出现，点它开变更页）。
   配色**只用现成语义 token**：新增 success、删除 error、冲突 error、段头 business、文件头 caption。
8. **未跟踪文件也要有东西看**：`git diff` 不含未跟踪文件（上游语义），我们额外拿 `--no-index /dev/null <path>`
   比一次。**顺带踩到一个坑**：`diff --no-index` 比出差异时**退出码是 1**，按「非 0 即失败」处理会把整段
   diff 丢掉（探针当场抓到）⇒ 那条命令显式允许退出码 1。
9. **提交/推送不在这一片**：写动作要授权口径（用户点的算用户动作，但仍需一道确认），
   与「模型侧终端」是同一族问题——留给用户拍板后再做（见文末）。

## 契约影响

- **core 公开面 +12**：`readGitFacts` / `readGitDiff` / `formatGitStatus` / `parsePorcelainZ` /
  `safeGitPath` / `statusLabel` + 常量与两个类型；`internal.ts` 同步登记。
- **行为变化（这是本片的重点之一）**：模型现在**真的收到 git 上下文**（分支/上游/领先落后/未提交清单）。
  接缝本来就是为它准备的（`isGit` 标志与 `gitStatus` 槽都在），此前只是没人填。
- 会话事件 schema / fold **不动**（git 不是会话真相）。

## Testing 判据

- `packages/core/test/git/facts.test.ts` 8 条：porcelain `-z` 的**真字节**（NUL 分隔、rename 后面那个旧路径）、
  单字符标签、路径门 8 个真输入、提示词那一行（干净/截断/不是仓库）、真仓库三类变更、条数上限截断、
  diff（已改 + 未跟踪 + 越界读不出）、不是仓库不是错误。
- `packages/core/test/agent/git-status-seam.test.ts` 3 条（**端到端**：真仓库 + mock LLM 看**真发出去的请求**）：
  出现分支与变更清单、不是仓库一个字不塞、显式传入优先。**变异验证**：关掉生产者 ⇒ 必红。
- `packages/server/test/git.test.ts` 2 条（端点）：真仓库事实 + diff 内容 + 未跟踪 diff + 缺 path 400 +
  越界路径读不出内容 + nosniff；不是仓库 isRepo:false 且无 error。
- `packages/server/test/ui-dsh-metrics.test.ts` 新增 1 条（面板）：两条纯函数跑真输入（语义档 8 例、
  diff 行角色 9 例）+ 接线（注册表两条/两个模板/两个端点/点行开改动页/不是仓库如实说/截断如实说/分支芯片）
  + **变异 2 条**（未跟踪不算新增、`+++`/`---` 被当成增删行）。

## 活体验收（2026-09-18）

隔离的真仓库（`git init` + 改 README/a.ts + 新增 fresh.md）：
会话头出现 **⎇ master** 芯片 → 点它开「变更」页（分支 master、无上游故不显示领先落后）→
变更清单 4 行（已改 README.md / 已改 a.ts / 新增 .daluo/sessions/*.jsonl / 新增 fresh.md）→
点 a.ts 开改动页：`+2 −1`，行角色与配色都对（meta 灰、hunk 蓝 `rgb(65,118,230)`、
del 红 `rgb(236,19,19)`、add 绿 `rgb(34,197,94)`）。截图 `shots/56`。

## 仍未做（**②排低，不是不做**）

1. **提交 / 推送 / 暂存**（写动作）：需要先定授权口径（页面上用户点的写动作：确认一次？还是按 profile 档？）
   ——与「模型侧终端工具」同一族问题，一起拍板。
2. **逐行暂存 / hunk 级操作 / 冲突解决**：ZCode 那一栏有更细的粒度；我们的行式 diff 先够用。
3. **历史 / 提交图**：dsh 与 ZCode 都没有我们非抄不可的形态；有真实需求再说。
4. **多仓库（子模块 / 工作区里多个仓库）**：现在只认 `activeRoot` 那一棵树。

## 演进：模型侧的**写**动作——按会话归属收窄的提交（2026-09-18）

> 这一节已迁出（2026-11）：正文见 `web-git-history.md`（同名小节）。

## 演进：git 面不吃**上层 git 传下来的**定位变量（2026-09-20）

> 这一节已迁出（2026-11）：正文见 `web-git-history.md`（同名小节）。

## 演进：git 子进程环境也走脱敏（issue #61，2026-11-19）

**问题**：`gitSpawnEnv()` 只摘 `GIT_*` 仓库定位变量、**其余原样继承**父环境；而 `git commit` 会执行仓库
自己的 hooks（`.husky/pre-commit`、`.git/hooks/*`）——不可信仓库的 hook 进程能直接读到
`DALUO_LLM_API_KEY` 等密钥。bash 路径早已走 `env-scrub.ts` 的 `SENSITIVE_ENV_PATTERNS` 摘掉
`*KEY*/*SECRET*/*TOKEN*/*PASSWORD*`，git 路径没有 ⇒ 同一个威胁面两套策略。

**做法**：`gitSpawnEnv()` 先调 `scrubbedParentEnv()`（与 bash 同一份实现、同一份模式表与
`DALUO_BASH_ENV_PASSTHROUGH` 显式放行语义），再摘 `GIT_LOCATION_ENV`。git 本身不需要这些密钥，纯收益。

**边界（如实记）**：脱敏按**变量名**判（命中四类模式），值里嵌着密钥的变量（`*_JSON` 等）不在本刀；
与 bash 的既有边界完全一致（同一份模式表，不另立第二套）。

**测试**：`git/ambient-git-env.test.ts`（纯函数：敏感变量摘、非敏感照旧、`GIT_*` 仍摘；真仓库真
`pre-commit` hook：hook 里读不到 `MY_SECRET`/`MY_API_KEY`，`SAFE_VAR` 照旧传得到）。

## 分支选择器：列表与切换（2026-11-20 补）

只读事实（`/git`）之外，环境条的分支 pill 需要**列表 + 切换**两条：

- `GET /git/branches` → `{ isRepo, branches:[{name,current}], error? }`（`git for-each-ref refs/heads/`；
  不是仓库 = `isRepo:false`，不是错误）。
- `POST /git/branch {name}` → 切到**已存在的本地分支**：先 `git rev-parse --verify refs/heads/<name>`
  验真（不猜 remote 分支——否则"点了一个不存在的分支"会变成"悄悄建一个跟踪分支"），再 `git checkout`。
  分支名门：空/控制字符/以 `-` 开头 一律拒；git 拒绝（脏树冲突等）把 stderr 原话带回 400。
- **有会话在跑 → 409**（切分支改整棵工作树，与切项目同一条理由；`repo-routes` 用 `runningLogs.size` 判）。
- 载体：`repo-routes.ts` 两条路由（服务端改的是工作树，不是会话真相——不落事件日志）。

## 演进：`git_commit` 对抗性测试（2026-11-27，`U-16`）

`git_commit` 是**唯一会写进 git 历史**的工具，出错的代价最高。对抗测试（真仓夹具）确认它的
**结构性授权是稳的**：

- 归属外的路径被拒；本会话没写过文件时**整体拒绝**（不吃「已暂存的随便提」这条后门）；
- 敏感文件 fail-closed（`.env` 等），白名单出口（`.example` / `fixtures/`）照常；
- **部分暂存**真的只提点名的路径（用户 index 里别的东西留在暂存区，实测 `c.txt` 仍在）；
- unborn HEAD 首提交、中文+空格路径、绝对路径、多行 message 全部正常。

挖到的缺陷只有一类，但正是最影响使用的那类 —— **错误消息不能据以行动**：

第一版把 `execFile` 的原始 error 拼进消息 ⇒ 模型看到
`… | exit code: 1 | Command failed: git -c core.quotePath=false commit -m blocked --only -- a.txt`
——里面既有它**没写过的** `-c core.quotePath=false`；而 **hook 静默失败时更是只有 `exit code: 1`**，
模型唯一能做的动作就是**重试同一条**。与 `bash` 的 `exit code: ENOENT`、`glob` 的 `Command failed: rg …`
同一类：**消息让人误判，比报错本身更坏**。

**修法**：`分类提交失败()` 按 `stderr` / `stdout` 文本与实际钩子文件分四类：

| 类 | 判据 | 给出路 |
|---|---|---|
| 路径不在仓库里 | `pathspec … did not match` | 点名那些路径 + 「确认相对工作区且文件存在」 |
| 没有可提交的改动 | `nothing to commit` / `no changes added` | 「先真的改完，或确认 paths 点对了」 |
| **被钩子拦下** | 仓库里存在**可执行**的 `pre-commit` / `commit-msg` / `prepare-commit-msg` | 点名是哪个钩子 + 把它的话摆出来（没输出就明说「**它没有输出原因**」）+ **「重试同一条没用」** |
| 其余 | 取 stderr 首行（不取 `execFile` 的 `message`，那里是 argv） | 点名 `git <子命令> 失败：…` |

**判据**：`git-commit.test.ts` 新增 `[AC-32]` 4 条（路径不存在 / 没有改动 / 钩子静默失败 /
钩子有输出时把**它的话**摆出来）。**变异 4 处实跑变红**：错误回到裸 argv · 不识别钩子 ·
不识别「没有改动」 · 不识别路径不存在。

**已修（`U-23`，2026-11-27）**：~~钩子的判别靠「仓库里存在可执行钩子」，若仓库有钩子但这次失败与它无关
（比如磁盘满），归因会指错~~ —— 这一条**当时写在这里、后来已经修掉，但 spec 没同步**（`U-26` 核对时发现）。
现在的判据是：**stderr 明确提到钩子**（git 会打 `pre-commit hook failed` / 钩子自己的话），
或 **stderr 为空且存在可执行钩子**（静默失败那一种），并且支持 `core.hooksPath`（husky 式布局）。
反证：`.git/hooks/pre-commit` 存在且会放行、但失败是 `.git/index.lock` 被占 ⇒ 消息里**不含「钩子」**。
**仍未修**：磁盘满这类 stderr 非空、又不提钩子的失败，归因给「git 说的那句话」——这是对的，不是缺陷。
