# web-git.md 的演进记录（2026-11 从 `spec/web-git.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
