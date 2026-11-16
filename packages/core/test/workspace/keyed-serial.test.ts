import { describe, expect, it } from 'vitest'

import { byKey, pendingKeys } from '../../src/workspace/keyed-serial.ts'

/**
 * 按键串行 `byKey`（`spec/workspace-rewind.md` 硬约束④的实现件）。
 *
 * 判据钉四件事：**同 key 严格排队**（最大并发度恒为 1、顺序 = 提交顺序）· **不同 key 互不阻塞** ·
 * **排队对调用方透明**（返回值/异常原样）· **跑空即回收**（不随用过的 key 无限长住）。
 *
 * 这一格**没有「先红」**：本文件与它测的模块一同出生（模块不存在时判据连断言都跑不到）。
 * 红由变异证 —— 照 `G9-10` 先例如实点明。
 */

/** 可控闸门：`等()` 给一个挂住的 promise，`放()` 让它 resolve。 */
function 闸门(): { 等: () => Promise<void>; 放: () => void } {
  let 放行: () => void = () => undefined
  const p = new Promise<void>((r) => {
    放行 = r
  })
  return { 等: () => p, 放: 放行 }
}

/** 让出一轮宏任务：保证此前的微任务（排队、回收）都跑完。 */
const 让一轮 = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('按键串行 byKey（硬约束④的实现件）', () => {
  it('★ 同一个 key 上严格串行：最大并发度恒为 1，且顺序 = 提交顺序', async () => {
    const 顺序: string[] = []
    let 在跑 = 0
    let 峰值 = 0
    const 任务 = (名: string) => async (): Promise<string> => {
      在跑 += 1
      峰值 = Math.max(峰值, 在跑)
      顺序.push(`进 ${名}`)
      await new Promise((r) => setTimeout(r, 5)) // 有窗口才能暴露交叠
      顺序.push(`出 ${名}`)
      在跑 -= 1
      return 名
    }

    const 结果 = await Promise.all([byKey('k', 任务('a')), byKey('k', 任务('b')), byKey('k', 任务('c'))])

    expect(峰值).toBe(1) // ★ 没有任何两个任务同时在跑
    expect(顺序).toEqual(['进 a', '出 a', '进 b', '出 b', '进 c', '出 c']) // ★ 顺序 = 提交顺序
    expect(结果).toEqual(['a', 'b', 'c'])
  })

  it('★ 不同 key 互不阻塞：甲还挂着时，乙照样跑完', async () => {
    const 甲闸 = 闸门()
    let 甲进了 = false
    const 甲 = byKey('甲', async () => {
      甲进了 = true
      await 甲闸.等()
      return '甲'
    })

    await 让一轮()
    expect(甲进了).toBe(true) // 甲已经跑到 await（证明它真的在跑，不是排队中）

    // ★ 甲的锁不该波及乙：乙必须能拿到自己的结果。
    // 带超时兜底（`Promise.race`）而不是干等：被甲的锁挡住时拿到的是「超时」⇒ 红成 AssertionError，
    // 而不是把整个用例挂到 vitest 的 30s 超时上（那不算「真红」，分不清是谁的错）。
    const 乙 = await Promise.race([
      byKey('乙', async () => '乙'),
      new Promise<string>((r) => setTimeout(() => r('超时'), 1000)),
    ])
    expect(乙).toBe('乙')

    甲闸.放()
    expect(await 甲).toBe('甲')
  })

  it('★ 前一个任务失败不阻断后一位，且异常原样交给调用方', async () => {
    const 坏 = byKey('k', async () => {
      throw new Error('坏')
    })
    const 好 = byKey('k', async () => '好')

    await expect(坏).rejects.toThrow('坏') // ★ 异常没被吞、没被换
    expect(await 好).toBe('好') // ★ 后一位照跑（失败不传染）
  })

  it('排队对调用方透明：返回就是任务自己的返回值', async () => {
    expect(await byKey('透明', async () => 42)).toBe(42)
    await expect(
      byKey('透明', async () => {
        throw new Error('x')
      }),
    ).rejects.toThrow('x')
  })

  it('队列跑空即回收 key（不随用过的 key 无限长住）', async () => {
    await 让一轮() // 此前用例的 key 先回收干净
    expect(pendingKeys()).toBe(0)

    await byKey('回收一', async () => 1)
    await byKey('回收二', async () => 2)

    await 让一轮()
    expect(pendingKeys()).toBe(0) // ★ 不是「越用越长」
  })

  /**
   * 重入（issue #27）：任务里对**同一个 key** 再调 `byKey` ⇒ 就地执行。
   *
   * 为什么必须有：服务端每个写端点的形状是「进闸（byKey 路径键）→ 闸内 `log.append`」，而 `append`
   * 自己也按同一个路径键排队 —— 没有重入检测就是「把自己排到自己后面」，症状是**请求永远挂着**
   * 而不是报错。运行期认「当前异步上下文已持有这个 key」（`AsyncLocalStorage`），不由调用方传 token。
   */
  it('★ 任务里对同一个 key 再调 ⇒ 就地执行，不死锁（改前自己等自己，永远挂住）', async () => {
    const 结果 = await byKey('重入', async () => {
      const 内层 = await byKey('重入', async () => '内层跑到了')
      return `外层拿到 ${内层}`
    })
    expect(结果).toBe('外层拿到 内层跑到了')
  })

  it('重入**只**对同一个 key 生效：内层换个 key 仍要排队（不能变成「谁在里面谁免排」）', async () => {
    const 顺序: string[] = []
    const 闸 = 闸门()
    const 先跑的 = byKey('甲', async () => {
      顺序.push('甲起')
      await 闸.等()
      顺序.push('甲完')
    })
    await 让一轮()
    const 后跑的 = byKey('乙', async () => {
      顺序.push('乙起')
      // 内层对**另一个** key 排队：甲还没完，丙必须等 —— 证明内层没被当成本上下文已持有
      await byKey('甲', async () => {
        顺序.push('丙')
      })
      顺序.push('乙完')
    })
    await 让一轮()
    expect(顺序, '丙被排在甲后面，还没轮到时不许跑').toEqual(['甲起', '乙起'])
    闸.放()
    await Promise.all([先跑的, 后跑的])
    expect(顺序).toEqual(['甲起', '乙起', '甲完', '丙', '乙完'])
  })
})
