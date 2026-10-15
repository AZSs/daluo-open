import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  SIDE_CHANNEL_WARN_MARK,
  WRITE_SITES,
  safeSideChannel,
  sideChannelWarn,
} from '../../../src/session/storage/side-channel.ts'

/**
 * 旁路记录绝不抛（`spec/side-channel-fail-safe.md`，`G3-32` / `G8-24`）。
 *
 * 本文件钉两件事：
 * - **seam 本体**：成功不吵；失败降级 + **出声**（恰一条 warn）；**绝不抛**。
 * - **机械穷尽**：第一方 `src` 里的**写盘调用点**收成可枚举注册表（`WRITE_SITES`），
 *   检测器实测 ⇄ 注册表**双向相等**；`side-channel` 类必须经 seam，其余三类**不许**经 seam。
 *
 * 形状对齐 `G3-36` / `G3-38` 的守卫：双向穷尽 + 条目保真 + 三条防塌陷自证 + 检测器自证。
 */

const here = dirname(fileURLToPath(import.meta.url))
// `here` = `<repo>/packages/core/test/session/storage` ⇒ 上溯 5 层才是仓根。
const 仓根 = resolve(here, '..', '..', '..', '..', '..')

/** 第一方面（与 `G3-38` 的守卫同一口径）。 */
const 第一方面 = ['packages/core/src', 'packages/server/src', 'packages/cli/src', 'packages/protocol/src']

type 读源码 = (相对路径: string) => string

function 列目录(相对目录: string): string[] {
  const 出: string[] = []
  const 走 = (绝对目录: string): void => {
    for (const 名 of readdirSync(绝对目录)) {
      const 绝对 = join(绝对目录, 名)
      if (statSync(绝对).isDirectory()) 走(绝对)
      else if (名.endsWith('.ts')) 出.push(relative(仓根, 绝对))
    }
  }
  走(join(仓根, 相对目录))
  return 出
}

/** 行级去注释：跳过整行注释、剥掉行尾注释（`http://` 这类带冒号的不剥）。 */
function 去注释(源: string): string {
  return 源
    .split('\n')
    .map((行) => {
      const 首 = 行.trimStart()
      if (首.startsWith('//') || 首.startsWith('*') || 首.startsWith('/*')) return ''
      const 位 = 行.indexOf('//')
      if (位 >= 0 && 行[位 - 1] !== ':') return 行.slice(0, 位)
      return 行
    })
    .join('\n')
}

/**
 * 写盘调用点检测器：**带左括号**才算（`writeFileSync` / 纯字符串不算）。
 *
 * **口径（别读大）**：它只认一次性写 API —— `writeFile` / `appendFile` / `createWriteStream`。
 * `open()` + `handle.write` 形态的写**有意不在面内**（`log-io.ts`、`jsonl.ts:204` 那类句柄写），
 * 理由与替代管控写在 `spec/side-channel-fail-safe.md` 决策 4 + 「边界」：检测面**如实标小**，
 * 句柄写的 fail loud 由反向判据钉住（`side-channel-degrade.test.ts` 的「真相写失败仍 fail loud」）。
 * ⇒ 本检测器的「双向穷尽」是**在这个口径内**的穷尽，不是「所有落盘写法都被覆盖」。
 * （2026-10-15 加这段：一次独立审计把它读成「闸宣称覆盖全部写盘却漏了最要紧那条」——
 * 面确实标小了，但小得有声明、有理由、有替代管控，不是隐形漏洞。）
 */
const 写盘正则 = /\b(?:writeFile|appendFile|createWriteStream)\(/g

function 检测写盘(文件表: readonly string[], 读: 读源码): Map<string, number> {
  const 出 = new Map<string, number>()
  for (const 文件 of 文件表) {
    const 源码 = 去注释(读(文件).replaceAll('\r\n', '\n'))
    const 命中 = 源码.match(写盘正则)
    if (命中 !== null) 出.set(文件, 命中.length)
  }
  return 出
}

function 假读(表: readonly (readonly [string, string])[]): 读源码 {
  const 索引 = new Map(表.map(([路径, 源码]) => [路径, 源码]))
  return (路径) => 索引.get(路径) ?? ''
}

const 真读: 读源码 = (路径) => readFileSync(join(仓根, 路径), 'utf8')
const 真文件表 = 第一方面.flatMap(列目录)

/** 「不该发生」类判据的支架：**别用 `resolves`** —— 真抛出来是崩出来的红，不是 `AssertionError`。 */
async function 捕获<T>(fn: () => Promise<T>): Promise<{ 错误: unknown; 值: T | undefined }> {
  try {
    return { 错误: undefined, 值: await fn() }
  } catch (错误) {
    return { 错误, 值: undefined }
  }
}

const 收 = (袋子: string[]) => (消息: string): void => void 袋子.push(消息)

afterEach(() => {
  vi.restoreAllMocks()
})

describe('seam 本体：成功不吵、失败降级且出声、绝不抛', () => {
  it('★ 成功 ⇒ true，且不产生任何 warn（噪声防护）', async () => {
    const 袋子: string[] = []
    const 结果 = await 捕获(() => safeSideChannel('demo-ok', async () => undefined, 收(袋子)))
    expect(结果.错误).toBeUndefined()
    expect(结果.值).toBe(true)
    expect(袋子).toHaveLength(0)
  })

  it('★ 失败 ⇒ false + 恰一条 warn（含前缀 / what / 原因），且绝不抛', async () => {
    const 袋子: string[] = []
    const 结果 = await 捕获(() =>
      safeSideChannel(
        'demo-boom',
        async () => {
          throw new Error('磁盘满')
        },
        收(袋子),
      ),
    )
    expect(结果.错误).toBeUndefined() // ← 桩版在这里就是 AssertionError（真抛出来了）
    expect(结果.值).toBe(false)
    expect(袋子).toHaveLength(1)
    expect(袋子[0]).toContain(SIDE_CHANNEL_WARN_MARK)
    expect(袋子[0]).toContain('demo-boom')
    expect(袋子[0]).toContain('磁盘满')
  })

  it('不注入 sink 时走缺省 console.warn（同一出口）', async () => {
    const 间谍 = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await safeSideChannel('demo-default', async () => {
      throw new Error('默认出口')
    })
    expect(间谍).toHaveBeenCalledTimes(1)
    expect(String(间谍.mock.calls[0]?.[0])).toContain('demo-default')
  })

  it('sideChannelWarn 与 safeSideChannel 用同一个前缀（一条喊法）', () => {
    const 袋子: string[] = []
    sideChannelWarn('demo-mark', new Error('x'), 收(袋子))
    expect(袋子).toHaveLength(1)
    expect(袋子[0]?.startsWith(SIDE_CHANNEL_WARN_MARK)).toBe(true)
  })

  it('★ 前缀是**字面**的 `[side-channel]`（钉住字面量，不用导出常量自指）', () => {
    // 为什么单来一条：上面两条都用**导入的常量**断言 ⇒ 把常量本身改掉时判据跟着变、**自指**。
    // 变异实测过：`SIDE_CHANNEL_WARN_MARK` 改成 `'[sidechannel]'` 时那两条**照样绿**。
    // 这里故意写字面量：常量与字面量必须一致，换掉任何一个都会红。
    expect(SIDE_CHANNEL_WARN_MARK).toBe('[side-channel]')
    const 袋子: string[] = []
    sideChannelWarn('demo-literal', new Error('x'), 收(袋子))
    expect(袋子[0]?.startsWith('[side-channel] ')).toBe(true)
  })
})

describe('写盘调用点注册表：双向穷尽', () => {
  it('★ 检测器实测的文件集合 ⇄ WRITE_SITES 两向相等，且计数逐个相等', () => {
    const 实测 = 检测写盘(真文件表, 真读)
    const 登记 = new Map(WRITE_SITES.map((条目) => [条目.file, 条目.sites]))
    for (const [文件, 数] of 实测) {
      expect(登记.get(文件), `检测到未登记的写盘文件 ${文件}（×${数}）—— 新的写盘点必须登记`).toBe(数)
    }
    for (const 条目 of WRITE_SITES) {
      expect(实测.get(条目.file), `${条目.file} 是幽灵条目（检测器在它身上找不到写盘点）`).toBe(条目.sites)
    }
    expect(实测.size).toBe(WRITE_SITES.length)
  })

  it('★ side-channel 类必须经 seam；truth / tool-artifact / user-file 一律不许', () => {
    // 非空锚：注册表空 ⇒ 下面的循环空转、判据假绿（桩版实测踩到过）。
    expect(WRITE_SITES.length).toBeGreaterThanOrEqual(8)
    expect(
      WRITE_SITES.filter((条目) => 条目.role === 'side-channel').length,
      '注册表里一条 side-channel 都没有 —— 这条判据会空转',
    ).toBeGreaterThanOrEqual(1)
    for (const 条目 of WRITE_SITES) {
      const 源码 = 去注释(真读(条目.file))
      if (条目.role === 'side-channel') {
        expect(源码, `${条目.file} 是旁路写，必须经 safeSideChannel（否则失败会打崩主流程）`).toContain(
          'safeSideChannel(',
        )
      } else {
        expect(源码, `${条目.file} 是 ${条目.role}，不许被 safeSideChannel 吞掉失败`).not.toContain('safeSideChannel(')
      }
    }
  })

  it('★ 防塌陷自证：扫描面与命中面都不许缩水，四种 role 都要出现', () => {
    expect(真文件表.length).toBeGreaterThanOrEqual(50)
    const 实测 = 检测写盘(真文件表, 真读)
    expect(实测.size).toBeGreaterThanOrEqual(8)
    expect([...实测.values()].reduce((和, 数) => 和 + 数, 0)).toBeGreaterThanOrEqual(10)
    const 角色 = new Set(WRITE_SITES.map((条目) => 条目.role))
    for (const 应到 of ['truth', 'side-channel', 'tool-artifact', 'user-file'] as const) {
      expect(角色.has(应到), `注册表里没有 ${应到} 类的条目 —— 分类塌了`).toBe(true)
    }
  })

  it('条目保真：why 成文、role 合法、file 存在、sites ≥ 1', () => {
    expect(WRITE_SITES.length).toBeGreaterThanOrEqual(8)
    for (const 条目 of WRITE_SITES) {
      expect(['truth', 'side-channel', 'tool-artifact', 'user-file']).toContain(条目.role)
      expect(条目.why.length, `${条目.file} 的 why 太短（要写清为什么是这一类）`).toBeGreaterThanOrEqual(12)
      expect(existsSync(join(仓根, 条目.file)), `${条目.file} 不存在`).toBe(true)
      expect(条目.sites).toBeGreaterThanOrEqual(1)
    }
  })
})

describe('检测器自证', () => {
  it('★ 正例：真写盘点被数出来（含 `handle.writeFile` 形态）', () => {
    const 表 = [
      ['a.ts', 'const h = await open(p)\nawait h.writeFile(c)\n'],
      ['b.ts', 'await appendFile(p, line)\n'],
    ] as const
    const 实测 = 检测写盘(['a.ts', 'b.ts'], 假读(表))
    expect(实测.get('a.ts')).toBe(1)
    expect(实测.get('b.ts')).toBe(1)
  })

  it('负例：注释里的 / 不带左括号的字符串不算', () => {
    const 表 = [
      [
        'c.ts',
        [
          '// 落盘 writeFile(p, c) 会怎样',
          '/** 这里提 appendFile(x) 也不行 */',
          'const 名字 = "writeFile"',
          'const 同步 = writeFileSync(p, c)',
        ].join('\n'),
      ],
    ] as const
    expect(检测写盘(['c.ts'], 假读(表)).size).toBe(0)
  })
})
