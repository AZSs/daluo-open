# 0017 — serve 对外形态的四堵静默墙：缺 token 退回随机值、探活被围栏挡、工作根静默继承、项目根两条链

> 状态：已归档（2026-12-02）。触发条件：`CLAUDE.md` 提交前清单第 5 条 —— **下游踩到的缺陷**
> （多任务控制面把 `daluo web` 当执行器接进容器/K8s，2026-12-02 的审查清单）。
> 本篇只覆盖清单里**是 bug / 纪律不一致**的四条（#1、#2、#8、#10）；其余六条（#3–#7、#9）是形态边界，
> 如实记在 `spec/web-transport.md` §8「对外形态的已知边界」，**没有修**——每条都要先立决策，不属于补一个 fail loud。

## Executive summary

下游把 `daluo web` 以对外模式（声明了 `DALUO_SERVE_PUBLIC_ORIGIN`）跑在容器里，撞到四件互不相同、根因同族的事：

1. **没设 `DALUO_SERVE_TOKEN` 时服务照常起**，改用进程内随机生成的那枚——它只打印在本机启动行，云端没有那个终端。
   表现：`/health` 200、业务调用一律 401，可用凭据只在 stdout 一行、重启即换；启动行还自称「token 来自 DALUO_SERVE_TOKEN」。
2. **`/health` 被信任围栏挡**：围栏在派发之前、对所有请求无例外，`auth: 'public'` 只免认证、不免围栏。
   K8s kubelet 直连 Pod IP 的 `Host` 不带域，后缀白名单铺不到 ⇒ 403、Pod 永远 NotReady。
3. **不传 `--cwd` 时工作根静默继承**用户级设置里上次的项目，没有任何一行输出说明根是从哪来的——配置目录一持久化，
   重启后会话目录、技能根、只读白名单全跟着漂。
4. **同一个进程里有两个「项目根」**：其余路由读活动根，provider 设置页读 `opts.cwd ?? process.cwd()`——
   页面说「没有 .env」，而跑着的那份正读着它。

四条在源码上逐条核实属实后，先在真实进程里复现留证，再写判据跑红（18 红 / 90 绿）、修、跑绿（108 绿）、
9 处变异全红。

## Impact

- **面**：`daluo web` / `daluo serve` 的对外模式（§8，2026-09-20 起），以及「不传 `--cwd`」的本机/容器形态。
- **#1**：所有「声明了公开源但没给 token」的部署——能连到端口的人全进不去；靠刮 stdout 能进，但每次重启凭据都变。
- **#2**：所有探活 Host 不是 loopback、也不在白名单里的编排器（K8s 直连 Pod IP；部分 Docker / 反代形态）。
  2026-09-20 立对外模式时目标平台的探针走的是后缀域名，所以当时没撞上。
- **#8 / #10**：配置目录被持久化或共享的容器。下游 12-02 的探针实测：cwd 传的是 `/tmp/daluo-probe/ws`，
  agent 实际跑在另一个项目里，零行日志。
- **阶段**：#1、#2 自对外模式上线（2026-09-20）起一直在；#8 自「决策 3 修订」起；#10 自 provider 路由拆出起。
- **代价**：下游一轮审查 + 本仓核实 / 复现 / 判据 / 实现 / 变异约一个工作段。没有数据损失——下游列的
  「产物落到半路换掉的目录」属于 #9（活动根是进程级的），是未修的形态边界，不在本篇。

## Timeline

- 修前代码（HEAD `7a545d3f`）：`resolveServeToken` 只在长度不足时抛；围栏对 `/health` 无例外；provider 路由的 `projectRoot` 是 `opts.cwd ?? process.cwd()`；根的来源没有任何出口。下游清单十条逐条对照，全部属实 [证据: commit 7a545d3f]
- 10:41 真实进程复现 #1：对外模式未设 token ⇒ 启动行打出 `/auth?token=<随机>` 且自称来自 `DALUO_SERVE_TOKEN`；`/health` 200、`/sessions` 401；同一份配置再起一次 token 换了 [证据: file postmortem/logs/0017-repro-issue1-before.txt:13]
- 10:41 真实进程复现 #2：`Host: 10.244.0.7:<port>` 的 `GET /health` → 403（对照 loopback / 公开主机 200）；同一个 Host 带**正确**的 Bearer 打 `/auth`、`/sessions` 也是 403 [证据: file postmortem/logs/0017-repro-issue2-before.txt:12]
- 10:41 真实进程复现 #8 / #10：不传 `--cwd`、设置里记着另一个工作区 ⇒ `GET /workspace` 报的根是记着的那个，启动行里 grep「工作区|workspace|root|cwd」是 0 行；`GET /provider` 的 `projectDotenv` 报 false，而活动根下有 `.env` [证据: file postmortem/logs/0017-repro-issue8-10-before.txt:15]
- 10:47 判据先行：七个测试文件共 108 条，**18 红 / 90 绿**，每条红的理由对应一个要修的点 [证据: file postmortem/logs/0017-red.txt:192]
- 10:51 修完转绿：同一组 **108 绿**，`exit=0` [证据: file postmortem/logs/0017-green.txt:308]
- 10:52 变异 9 处（去掉「只在对外模式成立」/ 派发不转交豁免 / 去掉建表校验 / 命令层不传 trust / 项目根改回 `process.cwd()` / 豁免扩到所有路由 / 启动行不接工作根 / 切根不记 `switched` / 来源一律报 `process`）全部转红（各 `exit=1`），还原后 md5 一致 [证据: file postmortem/logs/0017-mutations.txt:11]
- 10:52 变异 M3 抓出一条**空红**：建表校验那条判据第一轮的「红」是「字段被测试辅助函数重摆时吃掉」，不是「缺了校验」；改成直接构造 `RouteDef` 之后才是真红真绿 [证据: file postmortem/logs/0017-mutations.txt:4]

## Root cause

- **#1：校验挂错了问题。** `resolveServeToken` 回答的是「这枚 token 够不够强」（值的形状），而事故要防的不变量是
  「对外模式 ⇒ 必须有固定的 token」（两个旋钮是一对）。函数作者在注释里把坑的身份写对了（「云端没有那个终端」），
  但代码只对「设了但太短」这条路径抛；「没设」走了 `undefined` 的早退分支，而早退在**本机形态**是对的。
  两种形态共用一条早退，缺的是「谁在调用」这一维。启动行那句「token 来自 DALUO_SERVE_TOKEN」是同一个根因的另一面：
  它按**模式**说话，没按**事实**说话。
- **#2：声明面不完整。** 「免认证」只有 `auth: 'public'` 一个词，而围栏是另一道关、没有对应的声明；于是唯一能表达
  「这个端点不需要凭证」的词被（合理地）用在存活探针上，围栏那一关却无从表达「探活的调用方不是浏览器」。
  §2 把「不区分路径」当成纯度立着——但例外本身需要能被声明出来；没有声明面，就只剩「全过」或「全豁」两种错法。
  K8s 的 Host 不带域，让这个缺口从「理论」变成「Pod 永远 NotReady」。
- **#8 / #10：同一个值的两种病。** #8 是「取值链没有出口」：三档链本身是对的，但落在哪一档没有任何可观测面——
  在一个会把配置目录持久化/共享的形态里，静默选档就是静默换根。#10 是「同一个旋钮两个入口两套待遇」
  （本仓 planMode / sessionCompactBudget / skillRoots 修过同一形状）：活动根是装配闭包里的一个 `let`，
  别的消费者要读它只能写一个 getter；而「读 `opts.cwd`」与「读 `process.cwd()`」是伸手就够得着的现成值——
  现成值比正确的 getter 更容易被写出来。
- **共同点**：四条都不是「逻辑写错」，是**某个事实没有出口**（token 的来源、围栏的例外、根的来源、根的单一来源）。
  下游是从进程外面看的（stdout、状态行、Pod 状态），本仓的判据是从函数里面看的——两种视角之间的缝，就是这四条藏身的地方。

## Guardrails added

- `resolveServeToken(raw, trust)`：trust 非空而 token 为空 ⇒ 抛，报错点名两个旋钮与修法；校验留在命令层，seam 不拦 [证据: file packages/cli/src/serve.ts:61]
- `RouteDef.fence: 'liveness'`（`routes.ts`）+ 建表校验「只许挂在 `public` 上」；派发先查表再过围栏，把声明转交给 `evaluateTrust`；规则只在 `trust.ts`——只在对外模式成立、只豁免判据一 [证据: file packages/server/src/trust.ts:220]
- `/health` 是唯一声明 `fence` 的路由，读表数得出（判据钉「恰好一条」）[证据: file packages/server/src/auth-routes.ts:38]
- 句柄如实报根与来源（`workspaceRoot()` / `workspaceRootSource()`，四种来源），`switchRoot` 记 `switched`；启动行末尾多一行「工作区根」 [证据: file packages/server/src/server.ts:402]
- provider 路由的 `projectRoot` 统一到活动根——「同一个旋钮不许两个入口两套待遇」再多一例判据 [证据: file packages/server/src/server.ts:580]
- 真进程判据 `packages/cli/test/serve-public-e2e.test.ts`（缺 token 起不来 / 给了 token 起得来 / 不传 `--cwd` 时说出根落在哪）+ 9 处变异记录 [证据: file postmortem/logs/0017-mutations.txt:2]

## Lessons

- **校验要挂在不变量上，不挂在值的形状上。** 「≥ 32 字符」查的是形状；「对外 ⇒ 必须有 token」才是不变量。
  一个函数同时服务两种形态时，问的不该只是「值合法吗」，还要问「这份声明完整吗」。
- **两道关就要两个声明面。** 「免认证」不等于「免围栏」——少一个声明面，剩下的那个词一定会被人拿来表达别的意思，
  而缺的那一关只能「全过」。
- **静默选档必须有出口。** 本机形态里「继承上次的项目」是功能；同一个静默动作换到会持久化配置目录的形态就是静默换根。
  判据不是「要不要静默」，而是「操作员能不能看见它选了哪档」——启动行是他在容器里唯一能照着查的东西。
- **判据要打在操作员 / 编排器看到的那一面。** 本仓围栏判据几十条全绿，下游一轮探针抓到四条——因为下游看的是
  stdout、HTTP 状态行和 Pod 状态，本仓看的是函数返回值。`serve-public-e2e.test.ts` 是第一次给 `daluo web`
  的对外模式立真进程判据。
- **「先红后绿」里的红要问原因。** 建表校验那条第一轮的红是空红（测试辅助函数重摆字段时把 `fence` 吃掉了），
  不跑变异就看不出来。辅助函数「善意地重建对象」正是闸失效的常见形状——与 `check-erasable` 的 `ROOTS`
  少一层是同一类问题。
