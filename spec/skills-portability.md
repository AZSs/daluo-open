# 技能资产可移植：目录可配（R15）+ 脚本可执行（R16）+ frontmatter 多行/列表（R17）

> 来源：外部产品需求清单 `D:\DesktopProjects\python\analyse-codegen-bug\docs\daluo-base-requirements.md`
> 第四节「技能与提示词资产」。用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」
> 「产品暂无人使用，可进行破坏性变更，但**需要文档记录**」。
> 这是清单落地顺序 **S2** 的头一步（「领域层骨架 + 技能适配（R15/R16/R17）」里的技能那半）。

## Problem Statement（三条前提都已实测）

**R15：技能发现根写死，且 HTTP 那条路根本不传技能。**

```ts
// packages/core/src/skill/fs-provider.ts:110-116
this.roots = [
  { dir: join(opts.cwd, '.daluo', 'skills'), source: 'project' },
  { dir: join(configHome, 'skills'), source: 'user' },
  { dir: join(opts.cwd, '.claude', 'skills'), source: 'claude-project' },
  { dir: join(home, '.claude', 'skills'), source: 'claude-user' },
  ...(opts.extraRoots ?? []),
]
```

`extraRoots` 这个缝**存在**，但：①`Root` 类型**没有导出**（外部拿不到这个类型）；②**全仓只有一处**
建 provider——`packages/cli/src/cli-shared.ts:227` 的 `new FileSystemSkillProvider({ cwd })`，
**根一个都没多传**；③更要紧的是，**服务端那条路一个技能都不传**：`runner.ts` 收 `input.skills`
（`:698`），而 `packages/server/src/server.ts` 全文**没有 `skills` 这个词**——于是 HTTP 会话
`skillCandidates = []`，**技能工具压根不注册**。

需求原话「技能随我的代码仓走（`skills/` 目录，git 管理）」在这三条叠加下做不到。

**R16：技能目录在工作目录之外 ⇒ 脚本被策略层拒，且沙箱里根本看不见。**

技能带取证脚本（`.mjs`/`.sh`），模型要用 bash 跑它。两道墙：①策略侧 `policy.ts:308`
`if (path && !isWithinDir(config.cwd, path))` → 路径类工具的越界拒绝；`bash-escape.ts:230/240`
对命令里的**目标路径与程序路径**同样按 `cwd` 判。②OS 沙箱侧只挂工作区：bwrap 是
`['--bind', workspace, workspace]`（`sandbox.ts:278`）——**工作区之外的东西在挂载命名空间里不存在**，
连读都读不到（seatbelt 是 `allow default` + 列破坏面，路径在 `/Users` 下时读得到、写被 deny）。

**R17：frontmatter 只做标量。**

```ts
// fs-provider.ts:51-61
function parseFrontmatter(text: string): Record<string, string> {
  for (const line of text.split('\n')) {
    const t = line.trim()
    const i = t.indexOf(':')
    if (i <= 0) continue
    out[t.slice(0, i).trim()] = unquote(t.slice(i + 1))
  }
}
```

`description: >-` 会解析成**字面量 `>-`**，随后那些缩进的多行正文被整行跳过（没有 `:`）——
需求原话「平台的 `description` 常是多行」在 daluo 里变成一句 `>-`。

## Solution

### R15：`skillRoots`（一行接上）+ `skills`（整条接管）

```ts
// DaluoServerOptions
skillRoots?: readonly SkillRoot[]   // 便利缝：额外发现根（**排在默认根之前** ⇒ 产品仓里的技能优先）
skills?: SkillRegistry              // 整条接管：来源不止文件系统时（远程/打包/MCP）用
```

- `SkillRoot` = 现在那个私有 `interface Root` 的**导出**（`{ dir, source }`），不新造类型。
- **额外根排在默认根之前**（决策 1）：产品的 `skills/` 是"我的核心资产"，同名技能该由它说了算；
  顺序写死而不是"并进去看谁先扫到"——`first-wins` 的语义要能被人一眼看出。
- `skills` 与 `skillRoots` 同时给 ⇒ **`skills` 赢**（整条接管优先于加根），且**不静默**：
  装配期 warn 一句"两个都传了，用 skills"。
- **CLI 也认一个环境变量** `DALUO_SKILL_ROOTS`（路径分隔符分隔）：与既有 `DALUO_PLUGINS` /
  `DALUO_PLUGINS_FILE` 同款先例——**不写代码也能用时**才是真的可配（`daluo serve` / `daluo chat`）。
  接法分两跳、都由 CLI 侧做：`run`/`chat`/`tui`/`policy-check` 直接把根并进装配（`cli-shared.ts`）；
  `serve` 解析后转成 `ServerOptions.skillRoots`（服务包本身不读 env，见 `spec/skill.md` §5）。
- **HTTP 那条路必须真的接上**：`server.ts` 把 `skills` 传进 run（这是 R15 的实质缺口，不是加根）。
  2026-11-12 复核：两跳俱在——`chat-routes.ts` 每 run `buildSkills()` 进 run 输入；
  `daluo serve` 从合并后的 env 读出根交给 `createDaluoServer`（判据在 `packages/cli/test/serve.test.ts`）。

### R17：块标量 + 简单列表（不上完整 YAML）

支持四种写法，其余一律按老规则（标量）走：

```yaml
description: >-        # 折叠块：续行拼成一行（换行变空格），`-` = 去掉结尾换行
  第一段
  第二段
description: |         # 字面块：续行保留换行（`|-` 去掉结尾换行）
  第一行
  第二行
tags:                  # 块式列表
  - a
  - b
tools: [read, write]   # 内联列表
```

- **续行的判据是缩进**（比 key 那一行更缩进、且非空）——YAML 就是这么定的，不猜别的。
- **列表解析出来要有读者**：`SkillCandidate` 增可选 `metadata?: Record<string, string | readonly string[]>`，
  装载时把 frontmatter 原样带上（工具层/产品据此过滤）。**不做"解析了但没人读"的分支**——
  这条是 spec 的自律：一个没有读者的解析分支就是死重。
- 已知**不做**的（有意收紧，逐条记）：锚点/别名（`&`/`*`）、多文档（`---` 分段）、嵌套映射、
  类型推断（`true`/`123` 仍是字符串）。要这些就上完整 YAML 解析器，而不是在本函数里堆特例。

### R16：`readOnlyRoots` —— **只加读，不加写**

```ts
// PolicyConfig
readOnlyRoots?: readonly string[]   // 额外**只读**可及根（技能目录自动进这里）
```

- 语义三条，缺一不可：①这些根里的文件**读得到**（路径类工具的越界判定放行**读**）；
  ②**写仍然拒**（写工具的越界判定**不看** `readOnlyRoots`）；③bash 里**程序与目标路径**可在其中
  （脚本要能被当程序跑），但**沙箱仍然只给读**。
- **自动接线**（需求原话「技能目录自动进入可读/可执行白名单」）：装配时把 `skillRoots` 的目录
  一并交给 `PolicyConfig.readOnlyRoots`——**产品不必写两遍**。这也是为什么这条属于基座：
  技能根与策略根是同一份事实，分两处写必然漂。
- **沙箱侧**（真正的墙）：bwrap 加 `--ro-bind <root> <root>`（只读绑定，不是 `--bind`）；
  seatbelt 对不在既有 deny 面上的根补 `(deny file-write* (subpath "<root>"))`——
  且**必须排在 allow workspace 之后**（SBPL 后写覆盖；`sandbox.ts:246` 那条实测教训同款）。
  **2026-11-19（issue #56）**：这些根还必须进**沙箱输入**（`agent/sandbox-input.ts` 的 `沙箱规格`）——
  只写在 `PolicyConfig` 里的话，策略允许了、bwrap 命名空间里却没有它（grep/glob 报「没有这个文件」）。
- **不做**的：不给 `readOnlyRoots` 开任何写口子（不做"技能可写自己的目录"）；不改 `cwd` 的作用
  （工作区仍是唯一的读写根）。

## 破坏性变更（逐条）

1. `parseFrontmatter` 的返回类型从 `Record<string, string>` 变成 `Record<string, string | string[]>`。
   **实际影响面为零**（它不导出，`parseSkillMd` 只读 `name`/`description` 两个标量键）——
   但如实记：块标量一落，**`description: >-` 的旧解析结果（字面量 `>-`）会变**。这是修 bug，不是破坏。
2. `SkillCandidate` 增可选 `metadata`：加字段，既有 provider 不受影响。
3. `PolicyConfig` 增可选 `readOnlyRoots`：加字段；**不传 = 与现在逐字相同**。
4. `DaluoServerOptions` 增 `skills` / `skillRoots`：加字段。**注意默认行为仍是不传**——
   即 HTTP 会话默认**依然没有技能**；要技能就得显式配（不偷偷去扫用户的 home，那会让
   "会话里突然出现一堆技能"变成没人能解释的事）。

## 判据与验证（本片落的，全部实红过）

**判据分布**（跟着实现走：策略/沙箱在 core，接线在 server）：

- `packages/server/test/skills-portability.test.ts`（**10 条**）：R17 的块标量/列表/老行为/不猜 +
  R15 的根优先级 / env 解析 / 两个都给要 warn / **HTTP 那条路真的传进 run 了**（结构断言——`skills` 是
  `runner.run` 的内部入参，HTTP 面上看不见；也没有"列出我有哪些技能"的端点）。
- `packages/core/test/agent/policy.test.ts`（+5 条）：`readOnlyRoots` 的只读放行 / **写仍拒** /
  不配时逐字相同 / 只覆盖它自己 / **bash 也认白名单**（这条是变异逼出来的，见下）。
- `packages/core/test/agent/sandbox-c4.test.ts`（+4 条）：bwrap 是 `--ro-bind` 而非 `--bind` /
  不给根时参数逐字相同 / seatbelt 的 deny **排在 allow workspace 之后** / 不给根时 profile 逐字相同。
- `packages/core/test/agent/bash-escape.test.ts`（+3 条）：给白名单认程序与 `cd` 目标 / 不给时照旧逃逸 /
  白名单只覆盖它自己（`/repo/skills-x` 不算）。
- `packages/cli/test/serve.test.ts`（+2 条，2026-11-12 补）：`daluo serve` 那两跳——真起服务 + `POST /chat`，
  看**模型请求体里的工具名**有没有 `skill`（阳性 + 阴性对照）；env → 传参的点位守卫（含「读 `merged`」）。

**变异 17 处，全部真红**（`.scratch/web-skills/mutate-skills-gates.mjs`）：块标量不认 / 折叠与字面搞反 /
去尾标志忽略 / 内联列表不解析 / 块式列表不解析 / 续行缩进判据去掉 / metadata 不送到候选 /
附加根排到最后 / 两个都给不 warn / env 不过滤相对 / **server 不传 skills** /
**写工具也认白名单**（最要紧那条）/ 策略不把根交给 bash 判 / bash 判忽略额外根 /
bwrap 改可写绑定 / seatbelt deny 顺序反了。

**两次"没红得不对"，都是变异无效而不是闸弱**（都值得记）：

1. **R17⑥ 与 R16② 的多行锚点**：这个仓是 CRLF，用带裸 `\n` 的多行锚点会返 −1（老坑，本片又踩两次）。
2. **R16② 第一版只改了第一处调用**：`String.replace` 默认只替换一次，而策略里有**两处**
   `inspectBashEscape`（plan 分支与主 bash 分支）——只改一处 ⇒ 主路仍带白名单 ⇒ 判据不红。
   改成 `split/join` 全改之后立刻红。
3. **R16② 还暴露了一处判据缺口（真收获）**：它一开始跑的是 `bash-escape.test.ts`——
   那个文件测的是 `inspectBashEscape` **本身**（它本来就支持额外根），测不到"**策略有没有把根交给它**"。
   于是补了一条策略级判据（bash 认白名单 + 对照：不配就拒），缺口才被钉住。

## 活体验收（真目录 + 真脚本 + 真子进程）

产品仓里放 `skills/wave-fetch/`（git 管理的那种），工作目录在**别处**（需求原话的场景）：

| 探测 | 结果 |
|---|---|
| `[R17]` 多行 description | `"下载并解包 wave 沙箱日志。 触发场景：(1) … (2) …"`（`>-` 折叠成一行） |
| `[R17]` 列表 | `metadata.tags=["evidence","sandbox"]`、`metadata.allowed-tools=["bash","read_file"]` |
| `[R15]` 发现 | `name=wave-fetch source=product`，`resourceBase` 指向技能目录（= R16 要进白名单的那个目录） |
| `[R16]` `cd <技能目录> && sh fetch.sh` | 配白名单 **allow** / 不配 **deny** ← 改造前的行为就是 deny |
| `[R16]` 脚本当程序跑（绝对路径） | 配白名单 **allow** / 不配 **deny** |
| `[R16]` `read_file` 技能脚本 | **allow**（改造前 deny） |
| `[R16]` **`write_file` 技能脚本** | **deny**（只加读、不加写） |
| `[R16]` `read_file /etc/passwd` | deny（白名单只覆盖它自己） |
| `[真跑]` 真的执行那支脚本 | 输出 `"取证脚本跑了：--date 2026-09-19\ncwd=…/live-skills-ws-…"` |
| `[R15]` `DALUO_SKILL_ROOTS` | 解析出绝对那条，相对那条丢掉 |

**活体顺带查清一件本来就存在的事**（如实记，不是本片引入的）：`sh <绝对路径>` 这种
「程序是 `sh`、路径是**参数**」的写法，静态逃逸门**本来就不看**——`bash-escape.ts` 文件头自述
「只对看得懂的写法下结论……不假装完备」，它只看 `cd`/`pushd` 类目标与绝对路径**程序**。
所以 R16 的真正屏障是「路径类工具的越界判定」+「沙箱挂载」，**不是**这个静态门；
控制用例（同一个 `cd` 写法、不配白名单 ⇒ deny）证明白名单确实在起作用，不是"bash 一律放行"。

**另一处 Node 语义**（写进注释免得日后当 bug 报）：Windows 上 `isAbsolute('/x')` 是 **true**
（那是"盘符根"，不是相对路径），所以 `DALUO_SKILL_ROOTS` 里只丢真正相对的写法。
