import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { assembleTools } from '../../src/agent/assembly.ts'

/**
 * **工具定义的字节稳定性**（`G1-41`，spec/llm-transport.md 缓存节）。
 *
 * 为什么单独钉它：工具 schema 在请求里位于 **token 流的前部**（在系统提示之后、消息之前）——
 * 任何一个字节变了，**从那里起的整段前缀缓存全部失效**（不是少命中一点，是全丢）。
 * 而「往 description 里塞一句动态文案」（cwd、时间、在场工具数……）是**最容易被顺手写进去**的一类改动，
 * 它的代价只在**账单**上看得出来（命中率掉、成本涨），代码评审时几乎不可见。
 *
 * 判据两条：
 * 1. **两次真实装配**（不同 cwd / 不同 env / 相隔一点时间）⇒ 每个工具的 `{name, description, parameters}`
 *    **逐字节相同**（字符串化后比对）；
 * 2. **schema 里不许出现本次装配的 cwd**（那是「往描述里插环境」的典型形状，直接点名）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-schemastab-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 只取**进请求**的那三样（`schemas()` 之外的东西——呈现元数据、执行旋钮——本来就不进请求）。 */
async function 请求面(cwd: string, env: Record<string, string> = {}): Promise<{ 全: string; 每工具: Map<string, string>; cwd: string }> {
  const asm = await assembleTools({ cwd, env })
  try {
    const 每工具 = new Map<string, string>()
    for (const t of asm.tools) {
      每工具.set(t.name, JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }))
    }
    return { 全: JSON.stringify([...每工具.entries()]), 每工具, cwd }
  } finally {
    await asm.close()
  }
}

/**
 * **换一次模块加载**（`vi.resetModules` + 重新 import）：同一个进程里，模块级常量**只求值一次** ——
 * `description: \`${Date.now()}\`` 这种「模块加载时定死」的写法，两次装配看到的是**同一个**字符串，
 * 只有重新加载模块才能暴露它。
 *
 * **边界如实记**：它抓的是「**每次模块加载**都变」的值（`Date.now()`、随机数、读一次环境变量）；
 * `process.pid` / 主机名那种**每个 OS 进程**才变的值，在同一进程里重新加载也看不出来
 * —— 那要真起子进程（`daluo tools --json` 跑两次比对）才钉得住，今天没有消费方要求那条。
 */
async function 换进程请求面(cwd: string): Promise<{ 每工具: Map<string, string> }> {
  vi.resetModules()
  const 新 = (await import('../../src/agent/assembly.ts')) as { assembleTools: typeof assembleTools }
  const asm = await 新.assembleTools({ cwd, env: {} })
  try {
    const 每工具 = new Map<string, string>()
    for (const t of asm.tools) {
      每工具.set(t.name, JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }))
    }
    return { 每工具 }
  } finally {
    await asm.close()
  }
}

describe('工具定义字节稳定（G1-41）', () => {
  it('★ 重新加载模块再装配 ⇒ 请求面仍逐字节相同（模块级动态文案在这里现形）', async () => {
    const 甲 = await 请求面(await tempDir())
    const 乙 = await 换进程请求面(await tempDir())
    expect([...甲.每工具.keys()].sort()).toEqual([...乙.每工具.keys()].sort())
    for (const [名, 甲文] of 甲.每工具) {
      expect(乙.每工具.get(名), `${名} 的 schema 每次加载都不同 ⇒ 每个新会话的前缀缓存都从那里失效`).toBe(甲文)
    }
  }, 30_000)

  it('★ 两次真实装配（不同 cwd / env）⇒ 每个工具的请求面逐字节相同', async () => {
    const 甲 = await 请求面(await tempDir(), { DALUO_SESSION_MAX_TURNS: '40' })
    await new Promise((r) => setTimeout(r, 5)) // 让「顺手插个时间戳」这类改动有机会暴露
    const 乙 = await 请求面(await tempDir(), {})
    expect(甲.每工具.size, '装配面非空（否则这条判据是空集上的真命题）').toBeGreaterThan(10)
    expect([...甲.每工具.keys()].sort(), '名字集合也要一样').toEqual([...乙.每工具.keys()].sort())
    for (const [名, 甲文] of 甲.每工具) {
      expect(乙.每工具.get(名), `${名} 的 schema 变了 ⇒ 前缀缓存从那里起全失效`).toBe(甲文)
    }
  }, 30_000)

  it('★ schema 里不许出现本次装配的 cwd（把环境插进描述 = 每次换目录都掉缓存）', async () => {
    const 甲 = await 请求面(await tempDir())
    for (const [名, 文] of 甲.每工具) {
      expect(文.includes(甲.cwd), `${名} 的 schema 里出现了 cwd：${甲.cwd}`).toBe(false)
    }
  }, 30_000)
})
