/**
 * `daluo tools`（`G2-26`，spec/tool-registry.md 演进节）：把**真实装配面**的工具目录导出来。
 *
 * **为什么由真实 boot 生成而不是抄一张静态表**：工具面是装配的产物（内置 + LSP + MCP + 记忆 +
 * 检索 + 终端 + 提交 + 计算机使用 + 代码图，还受 env 影响）—— 静态表必然漂（`spec/mcp/server.ts`
 * 的注释原话：*工具清单两处维护必然漂移*）。这里直接调 `assembleTools()`，导出的就是**这一刻真的
 * 装出来的那份**。
 *
 * 与 `daluo doctor` / `daluo ports` 同档：**本地只读、不需要 LLM 凭证**。`--json` 给脚本/文档站用。
 */
import { assembleProductTools } from './cli-shared.ts'

export interface ToolsIo {
  out: (line: string) => void
  err: (line: string) => void
}

export interface ToolEntry {
  名字: string
  只读: boolean
  能力?: string
  参数数: number
  一句话: string
}

/** 取 description 的第一句（人读目录用；工具描述可能很长）。 */
function 一句话(描述: string): string {
  const 首行 = 描述.split('\n')[0]!
  const 句 = 首行.split(/[。；]/)[0]!
  return 句.length > 0 ? 句 : 首行
}

/** 真实装配 ⇒ 目录条目（判据直接调它比对「导出 ≡ 装配」）。 */
export function 目录自工具们(工具s: readonly { name: string; readOnly?: boolean; capability?: string; description?: string; parameters?: { properties?: Record<string, unknown> } }[]): ToolEntry[] {
  return 工具s.map((t) => ({
    名字: t.name,
    只读: t.readOnly === true,
    ...(t.capability !== undefined ? { 能力: t.capability } : {}),
    参数数: Object.keys(t.parameters?.properties ?? {}).length,
    一句话: 一句话(t.description ?? ''),
  }))
}

export async function runToolsCommand(args: readonly string[], io: ToolsIo, opts: { cwd: string }): Promise<number> {
  const 要JSON = args.includes('--json')
  // **真实 boot**：env 用 process.env（与 CLI 其它入口一致 —— DALUO_MCP_SERVERS / DALUO_LSP_SERVERS 都按它装）。
  // LSP/MCP 的**进程**都是按需 spawn（装配只建 manager），所以列目录不会顺手起一堆语言服务器；
  // 结束照旧 `close()` 收干净。
  const asm = await assembleProductTools({ cwd: opts.cwd, env: process.env })
  try {
    const 目录 = 目录自工具们(asm.tools).sort((a, b) => (a.名字 < b.名字 ? -1 : a.名字 > b.名字 ? 1 : 0))
    if (要JSON) {
      io.out(JSON.stringify({ 工具数: 目录.length, 工具: 目录 }, null, 2))
      return 0
    }
    io.out(`工具目录（真实装配面，共 ${目录.length}）：`)
    for (const t of 目录) {
      io.out(`  ${t.名字}\t${t.只读 ? '只读' : '可写'}\t${t.能力 ?? '-'}\t${t.参数数} 参数\t${t.一句话}`)
    }
    return 0
  } finally {
    await asm.close()
  }
}
