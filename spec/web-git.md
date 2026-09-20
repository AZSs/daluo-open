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

> 用户口径：「变更页的写动作（提交/推送）：**授权从页面哪来**」。三家实读（见 `TODO.md`）：
> 界面侧**三家都没有** git 写按钮（dsh 的变更面是纯只读卡片 + 审阅 tab；codex 的 TUI 只解析
> `::git-commit` 指令却**没有任何 dispatcher**，唯一被消费的是 `CreateBranch` 的 cwd 用来同步状态栏；
> Tianshu 的 VS Code 扩展也没有提交按钮）；push 三家都没有专用工具。

**决定：变更页保持只读，写路径走模型侧一个工具，授权做成结构性的。**

- `git_commit`（`core/src/agent/tools/git-commit.ts`）：参数只有 `message` 与 `paths`
  （**没有 push/remote/branch 这些旋钮**——判据钉住参数面）。
- **归属**：只许提交**本会话自己写出来的文件**（`sessionWrittenPaths`，从**事件日志**推导：
  成功的 `write_file`/`edit`/`multiedit` 调用；失败的、只读的、在飞的都不算）。这是 Tianshu
  `ownedFiles` 的同款语义。调用方必须显式点名 `paths` 且是归属集合的**子集**；归属为空 ⇒ 拒绝
  （**不开「已暂存的随便提」这条后门**）。
  **为什么按会话而不是按 run**：按 run 会逼「写完这一轮必须同轮提交」——正常用法是写几轮再提交。
  **为什么不另立一份状态**：改动的真相在事件日志里，从事件推导 ⇒ 重放/续跑一致。
  注入点选在 **tool-dispatch**（那一步同时握着 `log` 与 `call`，是唯一不需要新状态的地方），
  工具声明 `Tool.ownershipScoped` 才注入。
- **敏感文件 fail-closed**：`.env*`/`*.pem`/`*.key`/`id_rsa*`/`credentials*`/`secrets*`/`.npmrc` 等
  按**文件名**拦（不看内容），并给出口（`.example` 后缀或 `fixtures/` 白名单）——用户手改的文件也可能
  被别的工具写进工作区，这是入库前的最后一道闸。
- **门与 bash 同一扇**：声明 `Tool.shell` ⇒ policy 的 shell 支照常管它（档位 + 注入 `sandbox`），
  执行走 `sandboxLaunch` 的 `inner`（**第三个真正接上围栏的消费者**；结构门名单已随之更新）。
  它没有 `command` 字符串，所以禁命令/逃逸/DSL 三步在它身上是 no-op——**这三步对空命令的行为由纯函数
  判据钉住**（`inspectBashEscape('')`=ok、`tokenize('')`=ok 且无规则命中），不是「大概没事」。
- **两步提交**：`git add -- <paths>` 再 `git commit --only -m <msg> -- <paths>`。**必须分两步**：
  `git commit -- <path>` 不认 git 还不知道的路径（新文件报 `pathspec did not match`，判据当场复现）。
  `--only` 把提交范围钉在这几个路径上 ⇒ 用户 index 里别的已暂存内容不会被顺手带上。

**判据 7 条 + 3 变异**：归属推导（真事件形状：成功/失败/只读/在飞四类，含宽松版对照）、敏感判定
（拦 + 白名单出口各判）、声明进 meta、归属子集/空归属/敏感/空 message 四类拒绝、真仓库真提交
（HEAD 与「用户文件仍在工作区」双向核验）、参数面没有 push。

**活体（真 `daluo run`）**：模型写两个文件 → 提交其中一个 ⇒ `944300f` **只含 `mine-a.txt`**、
同会话写的 `mine-b.txt` 留在工作区、用户自己的 `user-own.txt` **仍是未跟踪**（没被顺手带进去）；
提交 `user-own.txt` 被拒，原话带上真实归属清单
（`归属清单：…/mine-a.txt, …/mine-b.txt`）。**页面侧一行没动**（变更页仍是只读）。

## 演进：git 面不吃**上层 git 传下来的**定位变量（2026-09-20）

**事实**：`GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` / `GIT_OBJECT_DIRECTORY` / `GIT_COMMON_DIR` /
`GIT_ALTERNATE_OBJECT_DIRECTORIES` / `GIT_PREFIX` / `GIT_CEILING_DIRECTORIES` 决定 git 去**哪个仓库**、
读**哪个索引**、往**哪个对象库**写。它们经常是被外层 git 传下来的：钩子会拿到 `GIT_INDEX_FILE`
（`git commit <路径>` 导出的是**绝对路径** `<仓库>/.git/next-index-<pid>.lock`，不带路径时才是相对
`.git/index`），子模块 / 独立工作树里 `GIT_DIR` / `GIT_WORK_TREE` 是常客。而 daluo 的 git 面读的必须是
**项目目录自己的那个仓库**——界面上那个项目、提示词里那一行、变更面板、`git_commit` 的目标都指它。

**决定**：跑 git 时**摘掉**这些变量（`core/src/git/spawn-env.ts` 的 `gitSpawnEnv()`，**清单只有这一份**；
`readGitFacts` 与 `git_commit` 两处 spawn 都走它）。不摘 `GIT_AUTHOR_*` / `GIT_EDITOR` /
`GIT_CONFIG_*` 之类：它们不决定「仓库在哪」，而且可能正是调用方想要的。

**为什么现在做**：同一条缝隙先在测试侧露的头——套件挂在 `.husky/pre-commit` 下跑时，临时仓库里的
`git add/commit` 因为继承了这个变量而报 `invalid object 100644 7898192… for 'a.txt'` /
`Error building trees`，且**只在带路径的提交下现形**；顺带证实原来那层测试隔离是假的：带相对形状跑
全量时**本仓 `.git/index` 被测试重写过**（md5 变）。测试侧由 `test/vitest-setup.ts` 清理（import 同一份清单）。

**判据 4 条**（`core/test/git/ambient-git-env.test.ts`；判别物 = 两个仓库各写不同名字的文件，外来变量
一旦生效读到的就是另一个仓库的事实）：纯函数（**先把变量真的塞进 env**，再断言每个都被摘、不决定仓库
在哪的变量不被摘、叠加项生效）、外来 `GIT_DIR` 下 `readGitFacts` 仍报项目仓库的变更与根、外来
`GIT_INDEX_FILE`（钩子那种绝对路径）下变更清单仍按项目自己的索引算、外来 `GIT_DIR` 下 `git_commit`
提交进项目仓库且**另一个仓库的 HEAD 一动不动**。

**变异 3 条，各自证明一条接线**（`.scratch/isolation-guards/mutate-isolation-guards.mjs`）：删掉清理循环
⇒ 4/4 红；`readGitFacts` 退回继承 `process.env` ⇒ **只红 facts 那两条**；`git_commit` 退回继承 ⇒ **只红
提交那条**。

**边界**：`bash` / `terminal` 工具**不摘**——它们是给用户/模型跑命令的原样外壳，env 该继承就继承；
本片只管 daluo 自己读/写仓库的那两处。
