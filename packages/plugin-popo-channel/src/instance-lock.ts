/**
 * **通道实例锁**（`spec/popo-channel.md` 决策 7）：同一台机器只允许一个进程收 POPO 消息。
 *
 * **为什么必须有**（2026-11-26 真实现场）：`~/.config/daluo/plugins.ts` 里装的插件由**每个** daluo
 * 进程装载（`serve` / `chat` / `tui` / `run` 都会）。而 popo 的长连接去重是**进程内**的
 * （`long-connection.ts` 的 `seen`）⇒ 同一台机器开 N 个 daluo，就变成 N 份长连接、N 倍回复：
 * 一条消息换来三遍「已开新会话」、三种口吻的打招呼，同一份会话日志还被并发写（409 busy 真现场）。
 *
 * **形态**：锁文件（`<userConfigDir>/popo-channel.lock`，0600）里写 `{ pid, startedAt }`。
 * 抢法用 `open(..., 'wx')` 的**原子创建**（不靠「先读再写」——那是竞态）；抢不到就读持有者 pid，
 * 用 `kill(pid, 0)` 判活：
 * - 活着 ⇒ 让路（`ok: false` + 谁是持有者），**调用方要如实告知**，不许静默不连；
 * - 死了（崩溃留下的陈旧锁）⇒ 删掉**重试一次**（只一次：两个进程同时自愈时不至于互相踩）；
 * - 内容读不懂 ⇒ 当陈旧锁处理，但**出声**（`warn`）——静默删别人的锁是另一种坑。
 *
 * **同 pid 幂等**：`reconfigure()` 会再走一遍启动流程，而锁是自己持有的 ⇒ 直接当成功（否则自己锁死自己）。
 *
 * 零跨包依赖（本包纪律）：只用 `node:` 内置。
 */
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'

/** 锁文件里记的东西（够排障就行：谁、什么时候拿的）。 */
export interface LockInfo {
  pid: number
  startedAt: string
}

export interface AcquireLockInput {
  /** 锁文件绝对路径。 */
  file: string
  /** 本进程 pid。 */
  pid: number
  /** 时间源（判据注入固定值）。 */
  now?: () => Date
  /** 判活（缺省 `process.kill(pid, 0)`；判据注入假实现来模拟「持有者已死」）。 */
  alive?: (pid: number) => boolean
  /** 出声通道（坏锁被回收之类）；缺省吞掉——调用方通常传插件的日志。 */
  warn?: (message: string) => void
  /**
   * **测试注入点**：**锁名刚出现的那一刻**调一次（内容必须已经完整——这是 `D-05` 的不变式）。
   *
   * 放在这里而不是「写完之后」：它要能观测「锁名可见 ⇒ 内容已完整」这条，而不是「写完可见」。
   *
   * 存在的理由（诚实记）：这条竞态靠纯函数判据**造不出来**——它发生在「我刚写完」与「我回读」
   * 之间，必须在这个瞬间把文件换掉才看得见。没有这个钩子，「写后回读校验」就是一条**改坏也不红**
   * 的代码（第一轮审查点名过这种「闸没红过」的形态）。
   */
  刚写完?: () => void
  /**
   * **测试注入点**：决定回收陈旧锁、动 `unlink` 之前调一次。
   * 用来造「读到陈旧内容 → 这中间别人接手了」那个窗口。
   */
  回收前?: () => void
}

export type AcquireLockResult =
  | { ok: true; release: () => void }
  | { ok: false; holder: LockInfo }

/** 缺省判活：`kill(pid, 0)` —— 进程在就 true；`EPERM` 也算在（只是没权限发信号）；`ESRCH` = 不在。 */
export function 默认判活(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** 读锁文件；不存在 / 读不懂 / 形状不对 ⇒ `undefined`（并给一句原因，便于出声）。 */
function 读锁(file: string): { info: LockInfo | undefined; why?: string } {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { info: undefined }
    return { info: undefined, why: `读不到（${(error as NodeJS.ErrnoException).code ?? String(error)}）` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { info: undefined, why: '不是合法 JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null) return { info: undefined, why: '不是 JSON 对象' }
  const pid = (parsed as { pid?: unknown }).pid
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return { info: undefined, why: '缺合法的 pid' }
  const startedAt = (parsed as { startedAt?: unknown }).startedAt
  return { info: { pid, startedAt: typeof startedAt === 'string' ? startedAt : '' } }
}

/**
 * 抢锁：**先把完整内容写成唯一临时名，再 `link` 到锁名**（`D-05`）。
 *
 * **为什么不是 `open('wx')` + 写**：那条路会先建出一个**空文件**，而「内容还没写进去」的那几毫秒里
 * 另一个进程读到的就是空 ⇒ 它按「坏锁」回收并抢走；只要前者的回读发生在文件被换掉**之前**，
 * 两个进程就各持一次（真实现场：4 个进程抢锁，**2 个拿到**）。
 * 「写后回读校验」只能让**后者**发现自己被顶掉，救不了这个顺序。
 *
 * `link(oldpath, newpath)` 是原子的，且**目标已存在就失败**（`EEXIST`）——所以：
 * - 锁名**一出现就是完整内容**，不存在「读到一个空锁」这个状态；
 * - 「谁抢到」仍然只由一次原子的 link 决定，不靠「先读再写」；
 * - 临时名带 pid + 随机，天然不会互相覆盖；失败路径自己清掉。
 */
function 试创建(file: string, info: LockInfo, 刚写完?: () => void): boolean {
  // **自己保证父目录在**（`linkSync` 不会替你建目录；锁不该依赖「调用方先建过配置目录」这种约定）
  mkdirSync(dirname(file), { recursive: true })
  const 临时 = `${file}.claim-${String(info.pid)}-${randomBytes(6).toString('hex')}`
  writeFileSync(临时, `${JSON.stringify(info)}\n`, { mode: 0o600 })
  try {
    try {
      linkSync(临时, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
    // 锁名已指向**完整内容**的 inode；从这里起任何进程读到的都是有效内容
  } finally {
    try {
      unlinkSync(临时)
    } catch {
      // 清不掉只是留个临时文件（唯一名字，不挡任何人）
    }
  }
  /**
   * **写后回读校验**（第一轮审查 P1-1）：`open('wx')` 建出文件与 `write` 之间有一个**0 字节窗口**，
   * 此刻另一个进程读到的内容是空的 ⇒ 它会把这把锁当「坏锁」回收并抢走 —— 于是两个进程各持一次。
   * 回读确认「里面是我的 pid」才算抢到。
   *
   * **回读失败时不 unlink**：文件里既然不是我的 pid，那它（现在）就不是我的锁——删掉等于凭空
   * 放行第二个收消息的进程。留给下一次 `acquire` 按「坏锁 / 陈旧锁」那条路收拾（它会出声）。
   */
  刚写完?.()
  const 回读 = 读锁(file)
  return 回读.info !== undefined && 回读.info.pid === info.pid
}

/** 删锁（只有确认是自己的才删——删别人的锁等于凭空制造第二个收消息的进程）。 */
function 删自己的锁(file: string, pid: number): void {
  const { info } = 读锁(file)
  /**
   * **只删确认是自己的锁**（第一轮审查 P1-1）：内容读不懂（`info === undefined`，可能是别人正在写的
   * 那 0 字节窗口、也可能是坏锁）就**不删**——误删等于凭空放行第二个收消息的进程。
   * 坏锁由下一次 `acquire` 走「回收 + 出声」那条路收拾。
   */
  if (info === undefined || info.pid !== pid) return
  try {
    unlinkSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/**
 * 抢锁。返回 `release` 时**调用方必须**在停止通道时调它（进程崩溃时靠「判活」自愈，不靠 release）。
 */
export function acquireInstanceLock(input: AcquireLockInput): AcquireLockResult {
  const alive = input.alive ?? 默认判活
  const now = input.now ?? ((): Date => new Date())
  const warn = input.warn ?? ((): void => {})
  const info: LockInfo = { pid: input.pid, startedAt: now().toISOString() }
  const 自己已持有 = (holder: LockInfo): boolean => holder.pid === input.pid
  const 成功 = (): AcquireLockResult => ({ ok: true, release: () => { 删自己的锁(input.file, input.pid) } })

  if (试创建(input.file, info, input.刚写完)) return 成功()

  const 第一次 = 读锁(input.file)
  if (第一次.info !== undefined) {
    if (自己已持有(第一次.info)) return 成功() // reconfigure 重入：锁本来就是自己的
    if (alive(第一次.info.pid)) return { ok: false, holder: 第一次.info }
  } else if (第一次.why !== undefined) {
    warn(`实例锁内容不可用（${第一次.why}），按陈旧锁回收：${input.file}`)
  }

  /**
   * 陈旧锁（持有者已死 / 内容坏）⇒ 回收后重试一次。
   *
   * **删之前复核**（第一轮审查 P1-1）：从「读到陈旧内容」到「真去删」之间，原持有者可能刚好自己
   * `release` 掉、另一个进程又抢到了新锁 —— 此时无条件 unlink 就是**删别人的锁**，直接造成双持有。
   * 复核口径：文件内容仍与刚才读到的那份一致（同 pid 同 startedAt）才删。
   */
  const 删陈旧 = (): void => {
    input.回收前?.()
    const 现在 = 读锁(input.file)
    const 同一把 = (a: LockInfo | undefined, b: LockInfo | undefined): boolean =>
      a === undefined ? b === undefined : b !== undefined && a.pid === b.pid && a.startedAt === b.startedAt
    if (!同一把(第一次.info, 现在.info)) return // 变了：别人接手了，交给下面重试去抢（抢不到就让路）
    try {
      unlinkSync(input.file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  删陈旧()
  if (试创建(input.file, info, input.刚写完)) return 成功()
  // 重试也失败 ⇒ 有人在这中间抢到了：让路，并把他报上去（读不到就给 pid 0，调用方仍会说「有人在跑」）
  const 第二次 = 读锁(input.file)
  return { ok: false, holder: 第二次.info ?? { pid: 0, startedAt: '' } }
}
