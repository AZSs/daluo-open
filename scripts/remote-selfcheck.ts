/**
 * **远端连通性自检**（`D-19`）：一条命令验完「隧道 + 认证 + 读到远端工作区」。
 *
 * ## 为什么单独一个脚本
 *
 * 用户把 `user@host:端口:token` 给我之后，我要跑的是**同一套链路**；把它做成命令有两个好处：
 * ① 用户可以先自己跑一遍（不用等我把 token 粘来粘去）；② 判据与我的验收跑的是同一条路径，
 * 不会出现「我手敲的步骤对了、但产品路径错了」。
 *
 * ## 判定（三态，与其它闸同口径）
 *
 * - `0` 通：隧道起来 + `/auth` 换到 cookie + `/workspaces` 的 `active` **不是本机 cwd**（真读到远端）
 * - `1` 不通：任一步失败，**说清是哪一步**（隧道 / 认证 / 读工作区）
 * - `2` 用法错：参数不是 `user@host:端口:token`
 *
 * 用法：`node scripts/remote-selfcheck.ts user@host:3901:<token>`
 */
import { 造远程Host } from '../packages/desktop/src/remote-host.ts'
import { 解析远程输入 } from '../packages/desktop/src/remotes.ts'

export interface 自检结果 {
  readonly ok: boolean
  /** 失败在哪一步（`用法` / `隧道` / `认证` / `读工作区`）；成功时为 `无`。 */
  readonly 步骤: '用法' | '隧道' | '认证' | '读工作区' | '无'
  readonly 说明: string
  readonly 远端根?: string
}

/**
 * **纯判定**：给「读到的 active」和「本机 cwd」，判是不是真的连上了远端。
 *
 * 为什么不能只判 `ok: 200`：本机也有一份 `/workspaces`。**`active` 是本机 cwd**
 * 就说明请求其实打到了本机的服务（例如隧道没建、端口指错），这时"通过"是假的。
 */
export function 判定远端根(读到的根: string | undefined, 本机cwd: string): 自检结果 {
  if (读到的根 === undefined || 读到的根.trim() === '') {
    return { ok: false, 步骤: '读工作区', 说明: '没读到工作区根（响应里没有 active）' }
  }
  if (读到的根 === 本机cwd) {
    return {
      ok: false,
      步骤: '读工作区',
      说明: `读到的根就是本机 cwd（${本机cwd}）—— 请求打到了本机服务，隧道或端口指错了`,
    }
  }
  return { ok: true, 步骤: '无', 说明: '通', 远端根: 读到的根 }
}

async function main(): Promise<void> {
  const 行 = process.argv[2] ?? ''
  const 解析 = 解析远程输入(行)
  if (!解析.ok) {
    process.stderr.write(`✗ 用法：node scripts/remote-selfcheck.ts user@host:端口:token（${解析.原因}）\n`)
    process.exit(2)
  }
  const 条 = 解析.条目
  let 远端: Awaited<ReturnType<typeof 造远程Host>>
  try {
    远端 = await 造远程Host({ 配置: { 目标: 条.目标, 远端端口: 条.端口, 令牌: 条.令牌 } })
  } catch (error) {
    const 消息 = error instanceof Error ? error.message : String(error)
    const 步骤 = 消息.includes('token') ? '认证' : '隧道'
    process.stderr.write(`✗ ${步骤}失败：${消息}\n`)
    process.exit(1)
  }
  try {
    const r = await 远端.fetch(new Request('http://127.0.0.1/workspaces'))
    if (!r.ok) {
      process.stderr.write(`✗ 读工作区失败：HTTP ${String(r.status)}\n`)
      process.exit(1)
    }
    const 体 = (await r.json()) as { active?: unknown }
    const 判定 = 判定远端根(typeof 体.active === 'string' ? 体.active : undefined, process.cwd())
    if (!判定.ok) {
      process.stderr.write(`✗ ${判定.步骤}：${判定.说明}\n`)
      process.exit(1)
    }
    process.stdout.write(`✓ 远端连通：${条.目标} · 工作区根 = ${String(判定.远端根)}（本地隧道 ${远端.本地源}）\n`)
  } finally {
    await 远端.dispose()
  }
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) void main()
