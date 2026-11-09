/**
 * DALUO_LSP_SERVERS 环境解析（spec/c3-lsp.md 演进）：把 JSON 数组 [{command,args,extensions}] 宽松解析成 LspServerConfig[]。
 * 与 loadLlmConfig 的 fail-loud 相反：LSP 是可选能力（未配置 → 零回归），配错不该炸会话——
 * 缺省/坏 JSON/任一 item 非法 → undefined（特性关，调用方决定是否打 warn）。
 */
import { z } from 'zod'
import type { LspServerConfig } from './client.ts'

const LspServerConfigSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  extensions: z.array(z.string()).optional(),
  /**
   * `G2-60`：这三个字段 `LspServerConfig` **一直声明着**（client 也一直用：spawn 的 cwd/env、
   * 单请求超时缺省），但**解析器不认** —— zod 的缺省行为是丢掉未知键，于是用户写进
   * `DALUO_LSP_SERVERS` 的 `cwd` / `env` / `timeoutMs` 被**静默丢弃**（配置写着不生效，最难查）。
   */
  cwd: z.string().min(1).optional(),
  env: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
})

/**
 * 解析 DALUO_LSP_SERVERS。缺省/空/坏 JSON/任一 item 非法 → undefined（特性关）；
 * 合法（含 "[]"）→ config 数组。未知键忽略。
 */
export function parseLspServersEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): readonly LspServerConfig[] | undefined {
  const raw = env.DALUO_LSP_SERVERS
  if (raw === undefined || raw.trim() === '') return undefined
  let arr: unknown
  try {
    arr = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!Array.isArray(arr)) return undefined
  const out: LspServerConfig[] = []
  for (const item of arr) {
    const parsed = LspServerConfigSchema.safeParse(item)
    if (!parsed.success) return undefined // 任一 item 非法 → 整段放弃（防半配 server）
    out.push(parsed.data)
  }
  return out
}

/**
 * **自动探测开关**（`G2-59`）：缺省**开**（`DALUO_LSP_DETECT=0` 关）。
 *
 * 缺省开的理由：这条功能的意义就是「不手配也能用」——要用户先写一行 JSON 才生效，等于没修
 * 「须手配」那个毛病。探测本身够保守（标记文件 + 二进制真的在 PATH 上，两条都成立才登记），
 * 所以开着的代价是「装了 tsserver 的仓里，改一次 `.ts` 会起一次它」—— 那正是后置诊断要的东西。
 * 不想要就 `DALUO_LSP_DETECT=0`（只认显式配置，行为与加这条之前逐字相同）。
 */
export function lspDetectEnabled(env: NodeJS.ProcessEnv | Record<string, string | undefined>): boolean {
  return env.DALUO_LSP_DETECT !== '0'
}
