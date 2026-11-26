# 0013 — 同机三个 daluo ⇒ POPO 一条消息回三遍：去重只在本进程内

> 状态：已归档（2026-11-26）。触发条件：`CLAUDE.md` 提交前清单第 5 条 —— **用户踩到的缺陷**
> （用户原话：「为什么我说一个问题，却有多次回复」）。

## Executive summary

用户在一个 POPO 会话里说一句话，收到**三条一模一样的「已开新会话」**、**三种不同口吻的打招呼**，
UI 上还冒出「这个会话正被另一个进程写（pid 28554）」。

不是 POPO 重复投递，是**同一台机器上三个 daluo 进程各自收了一遍**：`plugins.ts` 里的插件由**每个**
daluo 入口装载（serve / chat / tui / run 都会），而长连接的重复消息去重是**进程内**的（`seen` map 按
`messageId`）——跨进程无效。⇒ `N 个进程 = N 份长连接 = N 倍回复`，且三个客户端都往同一个
`daluoBaseUrl` 发 `/chat`，同一份会话日志被并发写（`409 busy`）。

## Impact

- **面**：所有「同机开了不止一个 daluo」的用户 —— 而这不是异常用法：`serve` 常驻、想临时问一句开个
  `tui` 或 `chat` 就够了。
- **表现**：一条消息回 N 遍；三种不同口吻（N 份会话各自的人格）；UI 上「会话正被另一个进程写」。
- **阶段**：`popo-channel` 插件落地（2026-11-20）起就在。
- **代价**：排查两轮（先量进程与连接、再量插件装载点），实现 + 两轮 `claude -p` 对抗评审。

## Timeline

- 用户报「一个问题多次回复」+ 截图：21:25:54 三条同文「已开新会话」、21:26:00 三种不等口吻的招呼 [证据: file postmortem/0013-reply-triple.txt:1]
- 查进程：三个 daluo 同时活着 —— `daluo serve`(:3000)、`run.ts serve 3210 --cwd …`、`daluo chat 你好`（4 小时前） [证据: file postmortem/0013-reply-triple.txt:6]
- 查连接：三个进程**各自**持有到 POPO 长连接服务器 `1.95.22.115:11012` 的 ESTABLISHED [证据: file postmortem/0013-reply-triple.txt:11]
- 定位去重位置：`PopoLongConnection` 的 `seen` 是**实例字段**（进程内），`:341-347` 按 `messageId` 去重 ⇒ 跨进程无效 [证据: file packages/plugin-popo-channel/src/long-connection.ts:134]
- 定位装载位置：插件由每个入口经 `assembleDecisionContext` 装载（serve / chat / tui / run 都走这条） [证据: file packages/core/src/plugin/assembly.ts:187]
- 落法①：`instance-lock.ts` —— `open('wx')` 原子抢、同 pid 幂等、死锁回收、写后回读、回收前复核、`release` 有主 [证据: file packages/plugin-popo-channel/src/instance-lock.ts:120]
- 落法②：抢不到就**让路**——不建连接、状态面 `held-elsewhere` + `heldBy`、日志出声 [证据: file packages/plugin-popo-channel/src/index.ts:157]
- 落法③：只在「关通道/清凭据」与 `dispose` 放锁（`stopRuntime` 不放——那会让改设置=掉锁重抢）+ 让路时的 60s 有界重试 [证据: file packages/plugin-popo-channel/src/index.ts:171]
- 第一轮审查：P0 无 / P1 五条，全部已修（抢锁竞态 · 关通道不放锁 · 让路无重试 · spec 与实现不符 · TODO 未同步） [证据: file spec/popo-channel.md:70]
- 第二轮审查：P0 无 / P1 五条，其中一条**纠正了第一轮的判断**（不该在 `stopRuntime` 放锁：改设置会掉锁重抢，留插队窗口）——第一轮给的修法本身是错的 [证据: file packages/plugin-popo-channel/src/index.ts:144]
- 判据：`instance-lock` 16 条（含**真起 4 个 node 子进程同时抢 ⇒ 恰好 1 个拿到**）+ `status` 4 条 + `plugin` 5 条装配级 [证据: file packages/plugin-popo-channel/test/instance-lock.test.ts:120]

## Root cause

**「同一份外部消息流只该有一个消费者」这条性质，从来没有被写进任何一层。**
去重写在**连接对象内部**（那个对象天然是进程内的），装载写在**进程入口**（每个入口都装一遍）——
两处各自都合理，合起来就是 N 倍。没有任何代码或文档说过「这个通道全机只该有一个在收」。

第二层原因是**让路不可见**：即使加了锁，如果抢不到只是安静地不连，用户看到的现象会从「回三遍」变成
「有时候不回」——那更糟。所以让路必须进状态面（`held-elsewhere` + `heldBy`）而不只是日志。

## Guardrails added

- `instance-lock.ts` 是**跨进程**的单例原语，且**判据覆盖了它自己的竞态**（写后回读、回收前复核
  两段防护各有一条**注入点**判据——第一轮审查点名它们「改坏也不红」）。
- **装配级判据**（假 ctx 真 `apply`）钉「让路时一条连接都不建」：第一版只有纯函数判据，把 `index.ts`
  里抢锁那一段整段删掉，18 条全绿——这是「闸没红过等于没加」的活样本，记在 `spec/popo-channel.md`。
- 状态面新增 `held-elsewhere` / `heldBy`：让路**看得见**，且**不许冒领 error**（那不是故障）。

## Lessons

- **「进程内」是个会漏的边界**：任何「去重 / 单例 / 锁」写到对象内部时，先问一句「这东西是每进程一份吗」。
  这回栽的是同一份外部消息流被多个进程消费，上一回（`postmortem/0011`）是句柄；形态不同，问法是同一个。
- **让路必须可见**：加了单例却不做状态面，用户体感会从「回三遍」变成「有时不回」——**更难查**。
- **闸要能失败才叫闸**：第一版 18 条判据把「不抢锁」改掉全绿。之后补的装配级判据才让 3 个变异变红，
  两个竞态防护还得靠**注入点**才造得出来（正常时序下它们不可观测）。
