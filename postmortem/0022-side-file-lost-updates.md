# 0022 — 侧文件并发读改写丢更新：原子写被当成事务

> 冻结于 2026-12-08。GitHub #132 / #131 / #130 由用户用真 HTTP 并发稳定复现：`/settings` 丢键、
> `/reminders` 丢提醒、`/read-position` 丢读位。体例见 `spec/postmortem.md`；本条属提交前清单第 5 条
> （用户踩到的缺陷，三个 Issue 同一根因，合并成一篇复盘）。

## Executive summary

三处侧文件都采用了同一种看起来安全的写法：读整份 JSON → 在内存改一块 → `atomicWriteFile` 原子替换。
原子写确实消除了半截文件，但它**只覆盖落盘那一步**，没有覆盖「读 → 改 → 写」事务。两个并发请求各自读到
同一份旧快照，分别算出只含自己那一块的新表，最后一个 rename 覆盖前一个；两次 HTTP 都返回 200，
用户却丢了一次成功更新。修复不是在三个端点各加一把临时锁，而是抽出一个文件级读改写原语
`withFileLock(file, task)`，由它同时负责进程内排队、跨进程互斥与同异步上下文重入。

## Impact

- 影响面：`POST /settings` 的局部更新、`POST/DELETE /reminders` 与 `/reminders/ack`、
  `POST /read-position`；都是用户可触发的主路径。
- 严重度：**高**。API 报成功但持久化状态丢掉一次用户操作；设置是静默改错，提醒/读位是静默丢数据。
- 未波及：事件日志的 append 事务、权限判定、LLM 调用；这些路径各自已有写闸或身份校验。

## Timeline

- 2026-12-07：用户报告 #132/#131/#130，均给出真 HTTP 并发最小复现；#130 的补充评论还确认 `/reminders` 同型。 [证据: file packages/server/test/side-file-concurrency.test.ts:55]
- 同日：定位到三个处理器都在锁外完成 `load → modify → save`；`atomicWriteFile` 只防半截，不串行化事务。 [证据: file packages/server/src/settings-routes.ts:119]
- 2026-12-08：新增 `withFileLock`：进程内 `byKey` + 跨进程 `带锁运行` + 同 async 上下文重入。 [证据: file packages/core/src/workspace/file-lock.ts:148]
- 同日：`/settings`、`/reminders` 增删 ack、`/read-position` 的整段读改写都进锁；锁超时映射 409 `busy`。 [证据: file packages/server/src/session-routes.ts:86]
- 同日：补真 HTTP 并发判据与跨进程计数判据；修复前 5/5 红，修复后 5/5 绿。 [证据: file packages/core/test/workspace/file-transaction.test.ts:14]
- 同日：首轮对抗审查发现 `/sessions/order`、workspace/provider/plugin 路由与 CLI 仍绕过锁；抽 `updateSettings(file, mutate)` 统一所有 settings 写点，并补交叉写者判据。 [证据: file packages/core/src/settings/settings.ts:302]
- 同日：受影响既有 server 78/78、CLI 102/102、锁/分类 26/26 通过；spec 与 TODO 同步。 [证据: file spec/settings.md:144]
- 同日：最终对抗用 24 个真进程预置陈旧锁，6 轮有 3 轮丢更新，抓到接管路径「读 → 裸 unlink」双删窗口；改 `<lock>.takeover` 原子互斥 + 复核原文后再删。 [证据: file packages/core/src/workspace/file-lock.ts:60]
- 同日：补 12 进程陈旧锁接管、4 进程 updateSettings ×10、DELETE/ack 并发、缺父目录软链、unknown 不接管判据；全部通过。 [证据: file packages/core/test/workspace/file-transaction.test.ts:68]

## Root cause

**共因：把「原子落盘」误当成「事务串行化」。**

`atomicWriteFile` 的契约是 tmp + fsync + rename：它保证任何读者看到的是旧完整文件或新完整文件，
不会看到一半。但并发正确性还缺一层：两个请求必须在**读之前**排队，或者在写之前做 CAS；否则
两个合法快照会互相覆盖。三个端点的代码形状完全一致，说明不是实现者各自疏忽，而是缺少一个可复用的
「文件读改写」原语——每个新侧文件都会重新踩一次。

为什么此前没抓到：既有测试都串行调用接口，`Promise.all` 级别的并发也常被事件循环里的同步段掩盖；
Issue 的复现用真实 HTTP，才让 `await` 窗口稳定暴露。

## Guardrails added

- `withFileLock(file)`：进程内 `byKey` 按规范化路径排队；跨进程 `<file>.lock` 用 `open('wx')` 独占创建、
  pid 三态探活接管陈旧锁、token 认主释放；同 async 上下文重入不自锁。
- 三处路由的完整读改写都进锁；GET 仍无锁（原子替换保证读到完整快照）。
- `锁占用错误` 统一映射 409 `busy`，不落成 500。
- `packages/server/test/side-file-concurrency.test.ts`：6 路并发 settings / 6 条 reminders / 6 个 read-position
  的成功更新全部保留。
- `packages/core/test/workspace/file-transaction.test.ts`：两个真子进程各 ++ 10 次，最终必须 20；
  同上下文嵌套 `withFileLock` 不死锁；软链与真身共用同一把锁。
- 所有 settings 生产写点走 `updateSettings`；`/settings` × `/sessions/order` 交叉写者判据钉住“同一文件多个入口”的整类漏洞。
- 坏锁文件超过 10s 按崩溃残留清理；锁键向上找最近存在祖先做 realpath；陈旧锁接管用 `<lock>.takeover` 目录原子互斥，复核原文后才 unlink。
- 12 个真进程预置陈旧锁并发接管两轮均 12/12；4 个真进程 `updateSettings` 各 10 次最终 40；最终独立对抗（8 进程 ×30 次 ×5 轮）均 240/240。
- **再加固（2026-12-08 用户追问 P2）**：锁内容带进程启动标识（Linux `/proc` starttime / macOS `ps lstart`），pid 复用不再误判活锁；嵌套多锁强制字典序，反向取锁立即 `锁序错误`；接管位写 owner token，释放只删自己那份，陈旧接管位先 rename 隔离再核 owner。
- **残余 P2（如实记）**：接管位陈旧清理仍以 mtime + rename 两步完成，理论上有极端交错窗口（未能复现）；真正的无窗口 CAS 需要 fcntl/flock 类 OS 原语。
- `spec/settings.md` 与 `spec/web-desktop-shell.md` 记录「原子写 ≠ 事务」的边界。

## Lessons

1. **原子写和并发事务是两件事**：前者管「读到的文件完整」，后者管「两个成功操作的更新都不丢」。
2. **同型代码第三次出现时抽原语，不要抽第三把锁**：三个端点共享同一个 `withFileLock`；同一文件的**所有写者**还必须共享同一个事务入口（`updateSettings`），只包住被点名的那个端点等于没修根因。
3. **锁必须同时覆盖进程内与跨进程**：HTTP handler 同进程要排队，CLI/多个 serve 之间要有文件锁；
   只做其中一层，另一层仍会丢更新。
4. **成功响应必须与持久化事实同义**：两次 200 只保留一次更新，是最难查的假成功。
5. **陈旧锁接管也必须 CAS**：先读再裸删会把别人刚重建的活锁删掉；接管必须用独立的原子互斥位，并在删前复核锁原文。
6. **并发判据要用真 HTTP / 真子进程**：串行测试和同进程 `Promise.all` 会把 `await` 窗口掩盖掉；陈旧锁场景尤其要用多进程压。
