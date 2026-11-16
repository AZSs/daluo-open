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
 * **领取是原子的、释放是认主的**（issue #25）：此前 `claimWriterLock` 只是 `writeFileSync`，
 * 于是它其实是「最后写入者胜」——第二个写者直接覆盖第一个的锁，第一个释放时又无条件 `rmSync`，
 * 把第二个的锁一起删掉（第三个进程于是看到「没有写者」，锁的语义彻底失效）。
 * 现在：`open(..., 'wx')` 独占创建；已存在就判活——活着 ⇒ 返回 `ok: false`（带持有者 pid），
 * 死了 ⇒ 清掉重试一次；锁里带随机 token，**释放只删 token 还是自己的那一份**。
 *
 * 边界（如实记）：锁是**建议性**的（不阻止绕过的人），且**按 pid 判活**
 * （同机、非跨容器；pid 复用理论上会误判为活着——那也只是多拒绝一次，不会写坏日志）。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isMemoryLogRef } from './log-ref.ts'

/** 锁文件：与会话日志同目录、同前缀（`s-123.jsonl.writer`）。 */
export function writerLockFile(logFile: string): string {
  return `${logFile}.writer`
}

/** 领取结果：`ok: false` 时带**活着的持有者 pid**——调用方翻成可读拒绝，不静默覆盖。 */
export type WriterClaim = { ok: true; release: () => void } | { ok: false; pid: number }

/**
 * 领取写者锁（原子）。拿到 ⇒ `ok: true` + 幂等的 `release`；有活着的写者 ⇒ `ok: false` + 它的 pid。
 *
 * 落不了盘（权限/只读盘）**不拦住建日志**：锁是保护，不是依赖——真写冲突仍由 `EventLog` 的
 * 身份校验兜底，而「因为锁坏了所以一条都写不进去」是更坏的失败方向。
 */
export function claimWriterLock(logFile: string, pid = process.pid): WriterClaim {
  // 内存会话（spec/embedding-sdk.md）：没有盘、也就没有跨进程写者——锁的意义为零（宣告了也没人能看见）。
  if (isMemoryLogRef(logFile)) return { ok: true, release: () => undefined }
  const file = writerLockFile(logFile)
  const token = randomUUID()
  const 内容 = JSON.stringify({ pid, token, startedAt: new Date().toISOString() })
  let 拿到 = false
  for (let 试 = 0; 试 < 2 && !拿到; 试++) {
    try {
      writeFileSync(file, 内容, { mode: 0o600, flag: 'wx' }) // 'wx' = O_CREAT|O_EXCL：已存在就 EEXIST，绝不覆盖
      拿到 = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: true, release: () => undefined }
      const 持有者 = liveWriterPid(logFile) // 顺手清掉死进程留下的锁
      if (持有者 !== undefined) return { ok: false, pid: 持有者 }
      // 走到这里：没有**活着的**持有者。`liveWriterPid` 会删「pid 已死」的锁，但**坏锁**
      // （读不出 pid——比如上次崩在 `writeFileSync` 中间留下的半截文件）它不删，不删就等于
      // 这份会话**永远**写不进去（每次 EEXIST，又判不出活人）。所以这里补一刀再重试。
      // 边界（如实记）：这一 rm 有极小竞态窗口（刚好有人在这一刻建了锁）——锁是**保护**不是依赖，
      // 真写冲突仍由 `EventLog` 的身份校验兜底；两次都没抢到就如实说「有人在写」，不硬闯。
      try {
        rmSync(file, { force: true })
      } catch {
        /* 已经没了 */
      }
    }
  }
  if (!拿到) return { ok: false, pid } // 两轮都没抢到（极端竞态）：如实说「有人在写」，不硬闯
  let released = false
  return {
    ok: true,
    release: () => {
      if (released) return
      released = true
      try {
        const 现值 = JSON.parse(readFileSync(file, 'utf8')) as { token?: unknown; pid?: unknown }
        // 认主：token 变了 = 锁已经被别人重新领取（我这份早已不存在），**不删别人的**。
        // 没有 token 的老锁（本修之前留下的）按 pid 认——与上面「判活」同一口径。
        const 是我的 = 现值.token === token || (现值.token === undefined && 现值.pid === pid)
        if (是我的) rmSync(file, { force: true })
      } catch {
        /* 已经没了 / 坏锁文件：不删（那不是我写的） */
      }
    },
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
    return undefined // 坏锁文件当没有（宁可不拦，也不让一个坏文件挡住写入；把它清掉的是 claimWriterLock）
  }
}

/** 给「写之前先看锁」的调用方用的可读拒绝文案（CLI 与服务端共用一句，免得两边口径漂）。 */
export function writerBusyMessage(pid: number): string {
  return `这个会话正被另一个进程写（pid ${pid}，多半是 daluo serve / daluo run 在跑）：等它这一轮结束再写，或去那个界面里操作`
}

/**
 * **写者忙**——具名错误，供上层**按类**翻译成 HTTP 状态（issue #32）。
 *
 * 为什么要有类：同一个领域状态（「这个会话正被另一个进程写」）此前在 `POST /chat` 被映射成
 * `500 internal`，而 `/sessions/rename` / `/queue` 对同样的忙返回 `409 busy`。文案本来就带 pid
 * （给人看），类名给机器认——服务端在派发兜底按类翻成 409，不必去解析那句中文
 * （正是 `spec/web-errors.md` R3 要消除的事）。
 */
export class WriterBusyError extends Error {
  /** 活着的持有者 pid（文案里那句 `pid N` 与它同源）。 */
  readonly pid: number
  constructor(pid: number) {
    super(writerBusyMessage(pid))
    this.name = 'WriterBusyError'
    this.pid = pid
  }
}

/**
 * `claimWriterLock` 的**抛错版**：拿不到就抛出 `writerBusyMessage`，拿到就只返回 `release`。
 *
 * 为什么还要这一层：会「拒绝」的调用方（`AgentRunner.run` 入口）拿 pid 只是为了拼那句话——
 * 每处都写一遍 `if (!ok) throw new Error(writerBusyMessage(pid))` 就是把同一条策略抄 N 份。
 * 只关心 pid 的调用方（CLI 的 `queue add`、服务端的 409）仍用 `liveWriterPid` / `claimWriterLock`。
 */
export function claimWriterLockOrThrow(logFile: string, pid = process.pid): () => void {
  const 领取 = claimWriterLock(logFile, pid)
  if (!领取.ok) throw new WriterBusyError(领取.pid)
  return 领取.release
}
