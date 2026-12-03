import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { assembleTools } from '../../src/agent/assembly.ts'
import { 目录自工具们, runToolsCommand } from '../../../cli/src/tools.ts'

/**
 * 工具目录由**真实装配**导出 + 完备性守卫（`G2-26`，spec/tool-registry.md 演进节）。
 *
 * 本仓**刻意不做静态工具清单**（`mcp/server.ts` 的原话：*工具清单两处维护必然漂移*；架构闸还专门拦
 * 「UI 里硬编码工具名」）。所以这里的「完备性」不可能是「静态表与真实 boot 对账」——没有那张表。
 * 它守的是两件**会真漂**的事：
 * ① **导出面 ≡ 装配面**（`daluo tools` 少列一个、多列一个、重名，都当场红）；
 * ② **目录质量**（每个工具都有非空 description 与合法 parameters —— 文档站与模型都读这两样）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-catalog-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 真实装配（关掉外部资源：不配 env 就没有 MCP/LSP；记忆与检索在临时目录里自建）。 */
async function 真实装配(cwd: string): Promise<{ 名字s: string[]; 工具s: Awaited<ReturnType<typeof assembleTools>>['tools']; close: () => Promise<void> }> {
  const asm = await assembleTools({ cwd, env: {} })
  return { 名字s: asm.tools.map((t) => t.name), 工具s: asm.tools, close: asm.close }
}

describe('工具目录（G2-26）', () => {
  it('★ 导出面 ≡ 真实装配面：逐条对上、无重名、无空描述、参数是对象', async () => {
    const cwd = await tempDir()
    const asm = await 真实装配(cwd)
    try {
      const 目录 = 目录自工具们(asm.工具s)
      expect(目录.map((t) => t.名字).sort()).toEqual([...asm.名字s].sort())
      expect(new Set(asm.名字s).size, '不许重名').toBe(asm.名字s.length)
      for (const t of 目录) {
        expect(t.一句话.length, `${t.名字} 的 description 不许空`).toBeGreaterThan(3)
        expect(Number.isInteger(t.参数数)).toBe(true)
      }
      // 参数面：每条工具的 parameters 都该是 object 形状的 JSON Schema（模型与文档都照它读）
      for (const tool of asm.工具s) {
        expect(tool.parameters?.type, `${tool.name} 的 parameters.type`).toBe('object')
      }
    } finally {
      await asm.close()
    }
  }, 30_000)

  it('★ `daluo tools --json` 真跑：JSON 可解析、条数与装配一致、名字集合一致', async () => {
    const cwd = await tempDir()
    const asm = await 真实装配(cwd)
    const 名字s = [...asm.名字s].sort()
    await asm.close()
    const 行s: string[] = []
    const code = await runToolsCommand(['--json'], { out: (l) => 行s.push(l), err: () => {} }, { cwd })
    expect(code).toBe(0)
    const 报告 = JSON.parse(行s.join('\n')) as { 工具数: number; 工具: { 名字: string; 一句话: string }[] }
    expect(报告.工具数).toBe(报告.工具.length)
    expect(报告.工具.map((t) => t.名字).sort()).toEqual(名字s)
    expect(报告.工具.every((t) => t.一句话.length > 3)).toBe(true)
  }, 30_000)

  it('★ 人读形态也列全（不是「JSON 有、文本漏几个」）', async () => {
    const cwd = await tempDir()
    const 行s: string[] = []
    const code = await runToolsCommand([], { out: (l) => 行s.push(l), err: () => {} }, { cwd })
    expect(code).toBe(0)
    const 正文 = 行s.join('\n')
    const 首行条数 = /共 (\d+)）/.exec(正文)?.[1]
    expect(首行条数).toBeDefined()
    const 列出的 = 行s.slice(1).filter((l) => l.startsWith('  '))
    expect(列出的.length).toBe(Number(首行条数))
    // 抽样：几个必在场的工具。**按词边界判**——`'read_file'` 也含 `'read'`，子串断言抓不住回退。
    for (const n of ['bash', 'read', 'write', 'edit']) {
      expect(正文).toMatch(new RegExp(`(?<![\\w-])${n}(?![\\w-])`))
    }
    expect(正文, '人读目录里不该再出现旧名').not.toMatch(/read_file|write_file/)
  }, 30_000)
})

/**
 * 工具定义的字节稳定（`P1-36`）**不在这一层判**——原因值得记下来。
 *
 * 先写过一版「装配两次、逐工具比较 description+parameters」的判据，**它是假绿**：
 * `daluoTools` 是**模块级单例**（`tools/index.ts`），两次装配拿到的是同一批对象 ⇒ 指纹恒等，
 * 判据结构上永远绿。实测证据：把 `read` 的描述改成 `process.cwd() + '…'`，判据照样过
 * （同一进程里 `process.cwd()` 不变，而且是同一个对象）。
 *
 * 真风险不在「两次装配之间」，而在**模块加载期**读了环境（`process.cwd()` / `Date` / `os.homedir()`）——
 * 那是**跨进程**的：每个新会话的第一次请求都会带着与前一个会话不同的工具定义，前缀缓存从第一个 token
 * 就废。这条只能**静态判**，故落在闸里：`scripts/check-tool-definitions.ts`（`check:tool-defs`），
 * 判据 `test/scripts/tool-definitions-gate.test.ts`。
 */
