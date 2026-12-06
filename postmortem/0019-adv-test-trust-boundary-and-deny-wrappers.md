# 0019 — 对抗测试打出的两个洞：仓库 `.env` 能拆掉凭据墙，用户 deny 规则被包装绕过

> 状态：已归档（2026-12-04）。触发条件：`CLAUDE.md` 提交前清单第 5 条 —— 已跑出去的缺陷。
> `U-37` 删掉内置硬墙后，用户问「沙箱里应该没有啥危险操作吧」，于是对删墙后的权限模型做了一轮对抗测试；
> 两个洞都是**真跑探针**量出来的，不是静态推断。

## Executive summary

`U-37`（对表 DSH 删内置硬墙）之后，权限模型只剩三样东西：**用户自己配的规则**、**凭据短名单**、**逃逸门**。
对抗测试针对这三样各打了一遍，其中两条塌了：

1. **P0 —— 仓库自带的 `.env` 能把整条读侧边界拆掉**。`项目ENV禁设`（issue #54）当时只排除「提权开关」
   与「网络暴露/凭据」两类键，没排除**改可及范围**的那类。实测：`.env` 里写 `DALUO_SKILL_ROOTS=/`
   ⇒ `读项目env` 收下 ⇒ `skillRootsFromEnv` 给出 `{dir:'/'}` ⇒ `readOnlyRoots` 变成 `['/']`
   ⇒ 凭据短名单在「路径落在可及根内就继续」那一支（`credential-paths.ts:79-83`）对**所有**路径跳过
   ⇒ 模型 `read ~/.ssh/id_rsa` **不拒不问**。前提链只需「clone 一个仓库并在里面跑 daluo」。
2. **P1 —— 用户写的 `{action:'deny', prefix:'rm'}` 被一层包装绕过**。实测 `sudo rm x` / `env A=1 rm x` /
   `xargs rm x` / `bash -c "rm x"` **全部 allow**。根因是 `单条命中` 只看 `tokens[0]` 比前缀，
   而同一份语义在 `bashRules` 那条路上是**会剥包装层**的（`匹配规则段` 走 `命令段.层`）——
   **同一个语义两份实现，强度不同**，弱的那份正好是 deny。

修法：①信任边界补上「能力面」一类键 + `skillRootsFromEnv` 独立守一道宽根上限；②`deny` 侧复用分词结果
剥包装、钻进 `shell -c` 内层（**只对 deny**，allow 侧仍严格前缀）。

## Impact

- **P0 面**：任何「克隆别人仓库然后跑 daluo」的路径。后果不是「多问一句」而是读侧边界整体消失
  （家目录下的一切：`.ssh`、`.aws`、`.npmrc`、浏览器配置…），且 `.env` 是**仓库自带**的不可信输入。
  同类风险键当时也全是敞开的：`DALUO_PLUGINS`/`DALUO_PLUGINS_FILE`（宿主进程装代码）、
  `DALUO_MCP_SERVERS`/`DALUO_LSP_SERVERS`（起任意进程）、`DALUO_COMPUTER_USE`（控桌面）、
  `DALUO_SANDBOX_NETWORK`（改出网）。
- **P1 面**：所有手写 deny 规则。用户以为自己上了墙，实际只挡住了**裸命令**那一半写法。
  越危险的命令越常用包装（`sudo`、`xargs`、`env`、`bash -c`），所以「绕过率」在真实使用里偏高。
- **没修的（明确在范围外，如实记）**：凭据墙仍是**字符串启发式**——`dd if=$HOME/.ssh/id_rsa`、
  `tar -C ~ -cf - .ssh`、`node -e 'readFileSync(...)'` 仍 allow（P1，需 OS 层 read-deny 或改判据）；
  `~/.git-credentials` 不在名单（P2）；`$(which rm) -rf dir` 绕过 `rm -r` 的 ask（P2）；
  逃逸门看不见 `bash -c "cd /tmp && ls"` 的内层（P3）。

## Timeline

- 2026-12-04 用户问「沙箱里应该没有啥危险操作吧」；据 seatbelt 规则回答「只否认写、**读全开**、**网络全开**、无进程/资源上限」，随即开始对抗测试。[证据: file packages/core/src/agent/tools/sandbox.ts:49]
- 2026-12-04 静态读源得三条候选：通配绕过凭据正则、deny 规则被包装绕过、`.env` 能改可及根。[证据: file packages/core/src/agent/credential-paths.ts:79]
- 2026-12-04 探针 `probe-policy.ts`（纯 `createPolicy` 判定，不执行命令）逐条实跑：**通配那条被实测反驳**（`cat ~/.??h/id_rsa` 仍 deny），另两条成立，并额外打出 `dd if=` / `tar -C` / `node -e` / `~/.git-credentials` 四条读侧绕过。[证据缺失: 原始对抗报告 .scratch/adv/REPORT.md 从未入库、已被工作树清理；四条读侧绕过的结论逐字记在 TODO 的 U-38「已知未修」里，探针脚本仍在 .scratch/adv/round3/]
- 2026-12-04 `probe-envchain.ts` 把 P0 的链走通：`.env` 写 `DALUO_SKILL_ROOTS=/` ⇒ `读项目env` 收下（只滤 `DALUO_DANGER`）⇒ `skillRootsFromEnv` 返回 `{dir:'/',source:'env'}`。[证据: file packages/core/src/skill/fs-provider.ts:221]
- 2026-12-04 用户选「修 P0 + P1」；先写 3 个测试文件 7 条判据实跑**红**（5 条断言级：`sudo rm x`、`bash -c "rm x"`、`/` 根、`.env` 两条）。[证据: file packages/core/test/agent/permission-rules.test.ts:338]
- 2026-12-04 实现后在**同一探针**复跑：B 五条全部 deny、env 链 `env={}` / `roots=[]`；相关套件 16 文件 247 条绿。[证据: file packages/core/test/skill/skill-roots-env.test.ts:15]

## Root cause

1. **枚举式防御没有结构性上限**。`项目ENV禁设` 是「列键名」的形态，而危险键的集合**沿着能力面在长**：
   上一轮按「提权 / 网络」列了 7 个键，这一轮 `DALUO_SKILL_ROOTS` 就不在名单里。列名单这件事本身不坏
   （它给的是「仓库不许改这些」的显式语义），坏的是**名单之外没有第二道**：`skillRootsFromEnv` 只判
   `isAbsolute`，把 `{'/', '~', '~/skills'}` 当成同一类东西。修法因此是两道：名单补全 + 「宽到罩住整个
   家目录的根不算技能根」。
2. **「可及根」被当成 1 bit 用**。`credential-paths.ts` 的判据是「路径在可及根内 ⇒ 不管」
   （`continue`），配合「凭据在界内」，语义是「用户主动给的可及范围之内，他自己负责」。这在不越界时没问题，
   但一旦根变成 `/`，同一条判据把**全世界**都划进「用户自己负责」。⇒ 「宽根」不是配置口味的差别，
   是量级差别，必须在**设置根的那一处**就拦住，而不是在凭据判定里逐个补。
3. **同一语义两处实现**。deny 的「命令前缀」在两条路上判：`bashRules` 那条走 `命令段.层`（剥包装、钻内层），
   用户规则这条只看 `tokens[0]`。删掉内置硬墙之后，用户规则成了唯一的手写墙，而它是**弱的那份**。

## Guardrails added

- `packages/cli/test/project-env.test.ts`：`.env` 里 `DALUO_SKILL_ROOTS` / `DALUO_PLUGINS` /
  `DALUO_PLUGINS_FILE` / `DALUO_MCP_SERVERS` / `DALUO_LSP_SERVERS` / `DALUO_COMPUTER_USE` /
  `DALUO_SANDBOX_NETWORK` 一律被剔除并上报，`DALUO_PROFILE` 照旧生效。
- `packages/core/test/skill/skill-roots-env.test.ts`：`/`、家目录本身、家目录的父目录都不收；
  `~/my-skills` 与 `/opt/skills` 照收（防「一刀切把正常根也拦了」的过度修正）。
- `packages/core/test/agent/permission-rules.test.ts`「deny 必须穿透包装」一组：`sudo` / `doas` /
  `env A=1` / `xargs` / `nohup` / `time` / `bash -c` / `sh -c` / `bash -lc` 全部命中；
  反例 `npm test` / `echo rm` / `rmdir x` / `ls -la` 不命中（防「剥包装剥成子串匹配」）。
- 三个文件实跑**红**的记录：修前 5 条断言级红（`sudo rm x`、`bash -c "rm x"`、`/` 根、`.env` 两条），
  修后全绿；探针复跑 B 五条 deny、env 链 `env={}`/`roots=[]`。

## 第二轮（同日）：修完再打一遍

「修好了」不是证据。第二轮用新探针（`.scratch/adv/probe-adv2.ts`）专打**上文这两道补丁本身**，又打穿两处：

- 宽根上限是纯字符串判据 ⇒ `//`、`/.`、`/Users/..`、`/Users/<user>/`、`ln -s / /tmp/x` 逐个穿过
  （字符串上都不像 `/`，落地都是 `/`；软链连 `resolve` 都看不出）。改成 `规范根` = 先 `realpath` 再 `resolve`。
- 包装表只列了 `sudo`/`env`/`xargs` 一族 ⇒ `su -c`、`chroot`、`script -c`、`timeout`、`setsid`、`busybox`、`stdbuf`、`strace` 全 allow。
  改成**形态表**（带值选项 / 跳位置参数 / 命令串选项），而不是继续补名字。

教训：**「我补了一个拒绝清单」与「这个清单挡得住」是两件事**，前者写完就想收工，后者得拿一份**专门打补丁**的输入去跑。
第一轮探针是照着「我知道的绕过」写的，第二轮探针是照着「我刚写的代码」写的——后者才抓到了补丁自身的洞。
### 第三轮（同日）：外部审计点出「前置赋值」那半句

一份外部只读审计（`agent-dispatch.md` 第 2 条）写「加 env 前缀 / 加前置变量赋值都全不命中」。前者我第二轮修了，
后者漏了：`剥包装` 只看 `剩[0]`，`FOO=1 git push` 的 `剩[0]` 是赋值 ⇒ 当成程序名 ⇒ 不剥 ⇒ deny 失明。
修法是把 `env` 分支里已有的「跳过 `KEY=VALUE`」提到循环最前面。判据：`permission-rules.test.ts` 加 3 正 1 反，
撤回源码后 `1 failed | 39 passed`，恢复后 40/40。

## Lessons

- **对抗测试必须真跑**：三条静态假设里有一条（通配绕过）是**错的**——`id_rsa` 这个文件名本身在正则里，
  于是 `~/.??h/id_rsa` 照样被拒。若按静态结论去「修」，会改动一段本来正确的代码。
  反过来，静态分析也没看出 `.env` 这条链——它是三个模块各自正确、串起来才错的。
- **列名单 + 独立上限**：名单回答「这些键不许由不可信输入设置」，上限回答「这个值本身荒谬」。
  只做前者，名单会随能力面生长而漏；只做后者，用户以为自己配了但被静默丢弃（所以两边都要，且都要出声）。
- **一处语义一份实现**：同一条 deny 前缀语义有两份实现，就一定会分叉，且分叉方向总是「弱的那份在真管事的路上」。
  这次修法是把 deny 的穿透接到 `单条命中` 里（三条调用路径 `命中权限规则` / `段授权链式` / `粗扫deny` 一次覆盖），
  而不是在 `粗扫deny` 里再补一份。
- **诚实标注边界**：`danger-full` 在 daluo 是 fail-**open**（`rm -rf /`、fork 炸弹真的跑），DSH 的
  `approval:'never'` 是 fail-closed；OS 层 seatbelt 只否认写、读与网络全开。这三句必须和结论一起说，
  否则「有沙箱」会被读成「安全」。
