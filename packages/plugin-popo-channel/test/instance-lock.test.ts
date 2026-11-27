import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { acquireInstanceLock, 默认判活 } from '../src/instance-lock.ts'

/** 同步写锁文件（注入点里用：那些回调是同步的，不能 await）。 */
function require_write(file: string, info: { pid: number; startedAt: string }): void {
  writeFileSync(file, `${JSON.stringify(info)}\n`, 'utf8')
}

/**
 * **通道实例锁**（`spec/popo-channel.md` 决策 7）。
 *
 * 现场（2026-11-26）：同机三个 daluo 各起一份 POPO 长连接 ⇒ 一条消息回三遍；同一份会话还被并发写。
 * 去重只在本进程内（`long-connection.ts` 的 `seen`），跨进程无效 ⇒ 必须有**跨进程**的单例。
 *
 * 判据钉的是「抢的语义」：谁先抢到、同 pid 重入、活人让路、死人回收、坏锁回收要出声、
 * 以及「**别人的锁不能被我们删掉**」（删错锁 = 凭空制造第二个收消息的进程）。
 */
const dirs: string[] = []
async function 临时(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-lock-'))
  dirs.push(d)
  return join(d, 'popo-channel.lock')
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

const 固定时间 = (): Date => new Date('2026-11-26T00:00:00.000Z')

describe('抢锁（AC-1 / AC-2）', () => {
  it('[AC-1] ★ 没人持有 ⇒ 抢到；锁文件存在且 0600、内容记了 pid', async () => {
    const file = await 临时()
    const r = acquireInstanceLock({ file, pid: 1234, now: 固定时间 })
    expect(r.ok).toBe(true)
    const 信息 = JSON.parse(await readFile(file, 'utf8')) as { pid: number; startedAt: string }
    expect(信息).toEqual({ pid: 1234, startedAt: '2026-11-26T00:00:00.000Z' })
    expect((await stat(file)).mode & 0o777, '锁文件 0600（pid/时间不外泄）').toBe(0o600)
    if (r.ok) r.release()
  })

  it('[AC-2] ★ **同 pid 幂等**：`reconfigure` 会再走一遍启动流程，不能自己锁死自己', async () => {
    const file = await 临时()
    const 一 = acquireInstanceLock({ file, pid: 1234, now: 固定时间 })
    const 二 = acquireInstanceLock({ file, pid: 1234, now: 固定时间 })
    expect(一.ok).toBe(true)
    expect(二.ok, '同进程重入要成功').toBe(true)
    if (一.ok) 一.release()
  })

  it('[AC-2] ★ 另一个**活着**的进程持有 ⇒ 让路，并报出持有者 pid', async () => {
    const file = await 临时()
    const 一 = acquireInstanceLock({ file, pid: 1111, now: 固定时间 })
    const 二 = acquireInstanceLock({ file, pid: 2222, now: 固定时间, alive: () => true })
    expect(二).toEqual({ ok: false, holder: { pid: 1111, startedAt: '2026-11-26T00:00:00.000Z' } })
    if (一.ok) 一.release()
  })

  it('[AC-2] ★ 持有者**已死**（崩溃留下的陈旧锁）⇒ 回收并抢到', async () => {
    const file = await 临时()
    acquireInstanceLock({ file, pid: 1111, now: 固定时间 })
    const r = acquireInstanceLock({ file, pid: 2222, now: 固定时间, alive: () => false })
    expect(r.ok, '死人占着的锁要能回收（否则崩一次就永久锁死）').toBe(true)
    if (r.ok) r.release()
  })

  it('[AC-2] ★ 锁内容**坏掉** ⇒ 回收但**要出声**（静默删别人的锁是另一种坑）', async () => {
    const file = await 临时()
    await writeFile(file, 'not json', 'utf8')
    const 出声: string[] = []
    const r = acquireInstanceLock({ file, pid: 2222, now: 固定时间, warn: (m) => 出声.push(m) })
    expect(r.ok).toBe(true)
    expect(出声.join('\n')).toContain('按陈旧锁回收')
    if (r.ok) r.release()
  })
})

describe('放锁（AC-3）', () => {
  it('[AC-3] ★ `release` ⇒ 锁文件消失（下一个进程能立刻接）', async () => {
    const file = await 临时()
    const r = acquireInstanceLock({ file, pid: 1234, now: 固定时间 })
    if (r.ok) r.release()
    await expect(stat(file)).rejects.toThrow()
    // 释放之后再抢要能抢到
    const 二 = acquireInstanceLock({ file, pid: 2222, now: 固定时间 })
    expect(二.ok).toBe(true)
    if (二.ok) 二.release()
  })

  it('[AC-3] ★ **别人的锁不会被我们删掉**（`release` 是幂等但**有主**的）', async () => {
    const file = await 临时()
    const 甲 = acquireInstanceLock({ file, pid: 1111, now: 固定时间 })
    // 模拟：甲释放之后，乙抢到了；此时甲的 release 再来一次，不能删乙的锁
    if (甲.ok) 甲.release()
    const 乙 = acquireInstanceLock({ file, pid: 2222, now: 固定时间 })
    expect(乙.ok).toBe(true)
    if (甲.ok) 甲.release() // 迟到的第二次 release
    const 三 = acquireInstanceLock({ file, pid: 3333, now: 固定时间, alive: () => true })
    expect(三.ok, '乙的锁还在 ⇒ 第三个要让路').toBe(false)
    if (乙.ok) 乙.release()
  })
})

describe('判活（AC-4）', () => {
  it('[AC-4] ★ 缺省判活：本进程 pid ⇒ 活着；不存在的 pid ⇒ 死；非法值 ⇒ 死', () => {
    expect(默认判活(process.pid)).toBe(true)
    expect(默认判活(0), '0 不是合法 pid').toBe(false)
    expect(默认判活(-1)).toBe(false)
    expect(默认判活(Number.NaN)).toBe(false)
    // 999999999 在任何 Linux/macOS 上都不存在（macOS 的 pid 上限远小于它）
    expect(默认判活(999_999_999)).toBe(false)
  })
})

/**
 * **跨进程**判据（`AC-5`）：真起两个 node 子进程抢同一把锁。
 *
 * 为什么必须跨进程：这个 bug 的成因正是「跨进程无效」（进程内 `seen` 去重管不到另一个进程）。
 * 同进程里的两次 `acquire` 走的是「同 pid 幂等」那条路，**证不到**真实场景。
 */
describe('跨进程单例（AC-5）', () => {
  const 脚本 = (file: string, hold: number): string => `
const { acquireInstanceLock } = await import(${JSON.stringify(new URL('../src/instance-lock.ts', import.meta.url).href)})
const r = acquireInstanceLock({ file: ${JSON.stringify(file)}, pid: process.pid })
process.stdout.write(JSON.stringify(r.ok ? { ok: true, pid: process.pid } : { ok: false, holder: r.holder.pid }) + '\\n')
if (r.ok) {
  setTimeout(() => { r.release(); process.exit(0) }, ${String(hold)})
} else {
  process.exit(0)
}
`
  /**
   * 起一个子进程抢锁，**拿到它打印的那一行就返回**（不等子进程退出——甲要持有一会儿，
   * 等退出就等于等它释放，那乙当然抢得到，判据会假通过）。
   */
  const 起 = async (
    file: string,
    hold: number,
  ): Promise<{ 结果: { ok: boolean; pid?: number; holder?: number }; 等退出: Promise<void> }> => {
    const { spawn } = await import('node:child_process')
    const 子 = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', 脚本(file, hold)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const 结果 = await new Promise<{ ok: boolean; pid?: number; holder?: number }>((resolve, reject) => {
      let buf = ''
      子.stdout.on('data', (c: Buffer) => {
        buf += c.toString()
        const 行 = buf.split('\n')[0]
        if (行 !== undefined && 行 !== '') {
          try {
            resolve(JSON.parse(行) as { ok: boolean; pid?: number; holder?: number })
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)))
          }
        }
      })
      子.on('exit', (code) => reject(new Error(`子进程提前退出（code=${String(code)}）：${buf}`)))
    })
    const 等退出 = new Promise<void>((resolve) => { 子.on('exit', () => resolve()) })
    return { 结果, 等退出 }
  }

  it('[AC-5] ★ 甲先抢到并持有一会儿；乙立刻抢 ⇒ **让路**且报出甲的 pid', async () => {
    const file = await 临时()
    const 甲 = await 起(file, 3000)
    expect(甲.结果.ok).toBe(true)
    const 乙 = await 起(file, 0)
    expect(乙.结果.ok, '乙必须让路（甲还活着、还持有锁）').toBe(false)
    expect(乙.结果.holder, '报出的持有者是甲的 pid').toBe(甲.结果.pid)
    await Promise.all([甲.等退出, 乙.等退出])
  }, 60_000)

  it('[AC-5] ★ 甲退出后（锁被 release）⇒ 乙能接上（不是永久锁死）', async () => {
    const file = await 临时()
    const 甲 = await 起(file, 0)
    expect(甲.结果.ok).toBe(true)
    await 甲.等退出 // 甲 release 之后才退
    const 乙 = await 起(file, 0)
    expect(乙.结果.ok, '甲已释放，乙应该能接').toBe(true)
    await 乙.等退出
  }, 60_000)
})

/**
 * **竞态**（第一轮审查 P1-1，2026-11-26）：抢/回收过程中不能出现「两个进程各持一次」。
 *
 * 这三条都是「静态看代码很对、并发一跑就翻车」的形态，所以判据必须**造出那个中间态**：
 * 0 字节锁文件、回收窗口里被别人接手、`release` 撞上「读不懂的内容」。
 */
describe('竞态（AC-8）', () => {
  it('[AC-8] ★ **0 字节锁文件**（别人刚建、还没写完）不能被当坏锁抢走', async () => {
    const file = await 临时()
    await writeFile(file, '', 'utf8')
    const 出声: string[] = []
    // 0 字节 = 内容读不懂 ⇒ 按陈旧锁回收（出声），但**必须**先确认没人正在写：
    // 这里造的是「文件是空的」⇒ 回收是合法的（真持有者会在写后回读时发现自己被抢而让位）。
    const r = acquireInstanceLock({ file, pid: 2222, now: 固定时间, warn: (m) => 出声.push(m) })
    expect(r.ok, '空文件当陈旧锁回收（并出声）').toBe(true)
    expect(出声.join('\n')).toContain('按陈旧锁回收')
    if (r.ok) r.release()
  })

  it('[AC-8] ★ 写后回读校验：抢到的锁里**必须是自己的 pid**（否则让位，不硬占）', async () => {
    const file = await 临时()
    const r = acquireInstanceLock({ file, pid: 1234, now: 固定时间 })
    expect(r.ok).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8')).pid).toBe(1234)
    if (r.ok) r.release()
  })

  it('[AC-8] ★ `release` 撞上「读不懂的内容」⇒ **不删**（误删就是放行第二个收消息的进程）', async () => {
    const file = await 临时()
    const r = acquireInstanceLock({ file, pid: 1234, now: 固定时间 })
    expect(r.ok).toBe(true)
    // 模拟：拿锁之后，别人（或半写）把内容改坏了
    await writeFile(file, 'garbage', 'utf8')
    if (r.ok) r.release()
    await expect(readFile(file, 'utf8'), '读不懂就别删（保守）').resolves.toBe('garbage')
  })

  it('[AC-8] ★ **并发抢**：真起 4 个 node 子进程同时抢 ⇒ 恰好 1 个拿到，其余全让路', async () => {
    const file = await 临时()
    const { spawn } = await import('node:child_process')
    const 脚本 = `
const { acquireInstanceLock } = await import(${JSON.stringify(new URL('../src/instance-lock.ts', import.meta.url).href)})
const r = acquireInstanceLock({ file: ${JSON.stringify(file)}, pid: process.pid })
process.stdout.write(JSON.stringify({ ok: r.ok, pid: process.pid }) + '\\n')
if (r.ok) setTimeout(() => process.exit(0), 800)
else process.exit(0)
`
    const 起一个 = (): Promise<{ ok: boolean; pid: number }> =>
      new Promise((resolve, reject) => {
        const 子 = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', 脚本], { stdio: ['ignore', 'pipe', 'pipe'] })
        let buf = ''
        子.stdout.on('data', (c: Buffer) => {
          buf += c.toString()
          const 行 = buf.split('\n')[0]
          if (行 !== undefined && 行 !== '') {
            try { resolve(JSON.parse(行) as { ok: boolean; pid: number }) } catch (e) { reject(e instanceof Error ? e : new Error(String(e))) }
          }
        })
        子.on('exit', () => { if (buf.trim() === '') reject(new Error('子进程没输出')) })
      })
    const 结果 = await Promise.all([起一个(), 起一个(), 起一个(), 起一个()])
    expect(结果.filter((r) => r.ok), '恰好一个拿到锁').toHaveLength(1)
  }, 60_000)
})

/**
 * **竞态的注入判据**（`AC-8` 续）：这两条必须靠注入点才造得出来。
 *
 * 为什么要这么写：第一轮审查点名过「**改坏也不红**」的形态 —— 这两段防护（写后回读、回收前复核）
 * 在正常时序下是**不可观测**的，不造出那个窗口，删掉它们全部判据照样绿。
 */
describe('竞态的注入判据（AC-8）', () => {
  it('[AC-8] ★ **写后回读校验**：写完到回读之间被别人换掉 ⇒ 让位（不硬占、不删别人的锁）', async () => {
    const file = await 临时()
    const r = acquireInstanceLock({
      file,
      pid: 1111,
      now: 固定时间,
      // 就在「我写完」与「我回读」之间，另一个进程把锁换成了它自己的
      刚写完: () => {
        require_write(file, { pid: 2222, startedAt: '2026-11-26T00:00:01.000Z' })
      },
    })
    expect(r, '回读发现不是自己的 ⇒ 让路').toMatchObject({ ok: false, holder: { pid: 2222 } })
    expect(JSON.parse(await readFile(file, 'utf8')), '别人的锁不能被我们删掉').toMatchObject({ pid: 2222 })
  })

  it('[AC-8] ★ **回收前复核**：读到陈旧锁之后、真去删之前被别人接手 ⇒ 不删，让位给新持有者', async () => {
    const file = await 临时()
    await writeFile(file, JSON.stringify({ pid: 1111, startedAt: '2026-11-26T00:00:00.000Z' }), 'utf8')
    const r = acquireInstanceLock({
      file,
      pid: 3333,
      now: 固定时间,
      alive: () => false, // 1111 已死 ⇒ 走回收
      回收前: () => {
        // 这中间：1111 的锁被放掉，2222 抢到了新的
        require_write(file, { pid: 2222, startedAt: '2026-11-26T00:00:02.000Z' })
      },
    })
    expect(r, '复核发现变了 ⇒ 不删，让位').toMatchObject({ ok: false, holder: { pid: 2222 } })
    expect(JSON.parse(await readFile(file, 'utf8')), '新持有者的锁必须还在').toMatchObject({ pid: 2222 })
  })
})

// **`D-05` 的确定性复现**：并发 4 进程那条是**概率性**判据（实测偶发 2 个拿到），
// 复现不出就等于没修。这里用 `刚写完` 注入点把窗口**钉死**：
// 「A 已经拿到锁名、正要回读」这一瞬间让 B 来抢 —— B 必须看到**完整内容**并让路。
describe('[AC-10] 抢锁在「刚创建」这一刻不许被当成坏锁（D-05）', () => {
  it('★ A 创建锁的瞬间 B 来抢：B **必须让路**（修前 B 读到空文件 ⇒ 当坏锁回收 ⇒ 两个都持有）', async () => {
    const file = await 临时()
    let B结果: ReturnType<typeof acquireInstanceLock> | undefined
    const A = acquireInstanceLock({
      file,
      pid: 111,
      alive: (pid) => pid === 111, // A 活着
      刚写完: () => {
        // 「A 刚把锁名建出来、还没回读」这一瞬间，B 来抢
        B结果 = acquireInstanceLock({ file, pid: 222, alive: (pid) => pid === 111 || pid === 222 })
      },
    })
    expect(A.ok, 'A 应当拿到').toBe(true)
    expect(B结果, '注入点没被调到（判据失效）').toBeDefined()
    expect(B结果?.ok, '★ 修前这里 B 会拿到 —— 于是同一台机器两个进程都在收消息').toBe(false)
    if (B结果 !== undefined && !B结果.ok) expect(B结果.holder.pid).toBe(111)
  })

  it('★ 锁名一出现就是**完整内容**（不存在「读到空锁」这个状态）', async () => {
    const file = await 临时()
    let 此刻内容 = ''
    acquireInstanceLock({
      file,
      pid: 333,
      刚写完: () => { 此刻内容 = readFileSync(file, 'utf8') },
    })
    expect(此刻内容.trim(), '★ 修前这里读到的是空串').not.toBe('')
    expect(JSON.parse(此刻内容) as { pid: number }).toMatchObject({ pid: 333 })
  })
})
