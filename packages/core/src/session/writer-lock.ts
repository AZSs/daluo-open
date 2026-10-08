/**
 * 会话日志的**写者锁**（spec/session-lifecycle.md 演进「跨进程写者」）。
 *
 * 为什么需要：`EventLog` 是**单写者**——append 前校验文件身份（dev/ino/size），外部改动即拒。
 * 那道校验保护的是「别把日志写坏」，但它**不能**在写入前告诉你「现在有人在写」：
 * 实测（2026-09-16）另一个进程往**正在跑**的会话里 append 之后，
 * ①运行中那轮的下一笔写入会直接抛（`已被外部改动`）→ run 断掉；
 * ②运行中的实例读的是内存 fold 态，**看不见**外部那条（于是「排队了但没人理」）。
 * 也就是说 CLI 的 `daluo queue add` 打在一个正在跑的会话上，**既没效果又把它弄坏**。
 *
 * 本锁把「有人在写」这件事**变成可读的**：写者在 run 期间持锁，其他人写之前先看锁，
 * 有活着的写者就**如实拒绝**（而不是写下去把对方撞死）。这是**检测+拒绝**，不是互斥等待——
 * 会话是长事务，等它结束不是「再加一行」该干的事。
 *
 * 边界（如实记）：锁是**建议性**的（不阻止绕过的人），且**按 pid 判活**
 * （同机、非跨容器；pid 复用理论上会误判为活着——那也只是多拒绝一次，不会写坏日志）。
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isMemoryLogRef } from './log-ref.ts'

/** 锁文件：与会话日志同目录、同前缀（`s-123.jsonl.writer`）。 */
export function writerLockFile(logFile: string): string {
  return `${logFile}.writer`
}

/** 持有写者锁；释放用返回值（幂等）。 */
export function claimWriterLock(logFile: string, pid = process.pid): () => void {
  // 内存会话（spec/embedding-sdk.md）：没有盘、也就没有跨进程写者——锁的意义为零（宣告了也没人能看见）。
  if (isMemoryLogRef(logFile)) return () => undefined
  const file = writerLockFile(logFile)
  try {
    writeFileSync(file, JSON.stringify({ pid, startedAt: new Date().toISOString() }), { mode: 0o600 })
  } catch {
    // 拿不到锁文件不该拦住建日志（锁是保护，不是依赖：真写冲突仍由 EventLog 的身份校验兜底）
    return () => undefined
  }
  let released = false
  return () => {
    if (released) return
    released = true
    try {
      rmSync(file, { force: true })
    } catch {
      /* 已经没了 */
    }
  }
}

/** pid 是否还活着（`kill(pid, 0)` 探活；EPERM 也算活着——进程在，只是不归我管）。 */
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * 现在有没有**活着的**写者；有就回它的 pid，没有回 `undefined`。
 * 死进程留下的锁当没有（并顺手清掉——否则崩过一次就永远写不了）。
 */
export function liveWriterPid(logFile: string): number | undefined {
  const file = writerLockFile(logFile)
  if (!existsSync(file)) return undefined
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }
    const pid = typeof raw.pid === 'number' ? raw.pid : Number(raw.pid)
    if (pidAlive(pid)) return pid
    rmSync(file, { force: true }) // 陈旧锁：清掉，别让一次崩溃把会话锁死
    return undefined
  } catch {
    return undefined // 坏锁文件当没有（宁可不拦，也不让一个坏文件挡住写入）
  }
}

/** 给「写之前先看锁」的调用方用的可读拒绝文案（CLI 与服务端共用一句，免得两边口径漂）。 */
export function writerBusyMessage(pid: number): string {
  return `这个会话正被另一个进程写（pid ${pid}，多半是 daluo serve / daluo run 在跑）：等它这一轮结束再写，或去那个界面里操作`
}
