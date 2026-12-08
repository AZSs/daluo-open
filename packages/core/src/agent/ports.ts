/**
 * **端口发现**（`G2-45`，spec/ports.md）：本机在听哪些端口 / 哪些**属于这个工作区**。
 *
 * **要解决什么**：模型跑起一个 dev server（`npm run dev`，多半还走了 `G2-18` 的转后台）之后，
 * 想验证就得知道「它听在哪个端口」——今天只能去啃命令输出里那行 `Local: http://localhost:5173/`，
 * 输出一被截断就抓瞎。
 *
 * **两条纪律**（都在判据里）：
 * ① **归属靠进程树，不靠端口号/进程名**：一个端口算「本仓的」，只有当我们能证明那个 pid 是我们起的
 *    （孤儿账本 `G2-47` 记过的 pid）**或它的子孙**；否则一律算「别处」——绝不按端口盲认（对齐
 *    `spec/orphan-reaper.md` 的同一条态度）。
 * ② **基线固定为首次快照**：第一次采到的监听集合落成基线（`<cwd>/.daluo/ports-baseline.json`），
 *    之后每次只把**基线里没有的**标成「新出现」——不然满机的系统服务会淹掉自己刚起的那一个。
 *
 * 采集用 `lsof -nP -iTCP -sTCP:LISTEN`（macOS/Linux 都有；缺失就 fail-soft 说「采不到」，不假装空）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { 子孙pid快照 } from './process-group.ts'
import { 孤儿账本路径 } from './orphan-reaper.ts'
import { atomicWriteFile } from '../session/storage/atomic-file.ts'

export interface 监听项 {
  命令: string
  pid: number
  /** 监听地址（`*` / `127.0.0.1` / `[::1]`）。 */
  地址: string
  端口: number
}

/**
 * 端口级去重：同一进程在同一地址、同一端口上的 IPv4/IPv6 双栈 socket 在 `lsof` 里是两行，
 * 但解析后字段完全相同 —— 对用户和 JSON 消费者应只呈现一个监听项。
 * 地址不同的监听（如 `127.0.0.1:5173` 与 `[::1]:5173`）仍是两条，不误合并。
 */
export function 去重监听项(项s: readonly 监听项[]): 监听项[] {
  const 见过 = new Set<string>()
  const 出: 监听项[] = []
  for (const 项 of 项s) {
    const 键 = `${项.pid}\0${项.地址}\0${项.端口}`
    if (见过.has(键)) continue
    见过.add(键)
    出.push(项)
  }
  return 出
}

export interface 带归属的监听项 extends 监听项 {
  归属: '本仓' | '别处'
  /** 基线里有没有它（基线文件不存在时一律 undefined —— 不假装有基线）。 */
  新增?: boolean
}

/**
 * 解析 `lsof -nP -iTCP -sTCP:LISTEN` 的输出（**纯函数**，判据直接喂样例文本）。
 * 只认 `(LISTEN)` 行；`NAME` 形如 `*:5173` / `127.0.0.1:8080` / `[::1]:3000`（lsof 的 `-nP` 已把
 * 服务名/主机名关掉了）。
 */
export function 解析lsof(文本: string): 监听项[] {
  const 出: 监听项[] = []
  for (const 行 of 文本.split('\n')) {
    if (!行.includes('(LISTEN)')) continue
    const 段 = 行.trim().split(/\s+/)
    if (段.length < 9) continue
    const [命令, pidS, , , , , , , ...其余] = 段
    const pid = Number(pidS)
    if (!Number.isInteger(pid)) continue
    const 地址段 = 其余[其余.length - 2] // `NAME` 是最后一列，前一列是 `TCP`
    if (地址段 === undefined) continue
    const m = /^(\[?[^\]]*\]?):(\d+)$/.exec(地址段)
    if (m === null) continue
    出.push({ 命令: 命令!, pid, 地址: m[1]!, 端口: Number(m[2]) })
  }
  return 去重监听项(出)
}

/** 采一次监听集合；`lsof` 不可用 / 出错 ⇒ 返回原因（**不假装空集**）。 */
export function 读监听端口(): { 项s: 监听项[] } | { 不可用: string } {
  if (process.platform === 'win32') return { 不可用: 'win32 平台不支持（没有 lsof）' }
  let 文本: string
  try {
    文本 = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8', timeout: 8000 })
  } catch (error) {
    // lsof 无匹配时退出码非 0（但 stdout 可能仍有内容）——按「采不到」处理，如实说
    return { 不可用: `lsof 跑不起来或没有输出：${error instanceof Error ? error.message.split('\n')[0] : String(error)}` }
  }
  return { 项s: 解析lsof(文本) }
}

/** 读孤儿账本里的 pid（我们起过的进程）。 */
export function 我们的pid们(cwd: string): number[] {
  const 文件 = 孤儿账本路径(cwd)
  if (!existsSync(文件)) return []
  const pid们: number[] = []
  try {
    for (const 行 of readFileSync(文件, 'utf8').split('\n')) {
      if (行.trim() === '') continue
      const v = JSON.parse(行) as { pid?: unknown }
      if (typeof v.pid === 'number' && Number.isInteger(v.pid)) pid们.push(v.pid)
    }
  } catch {
    return [] // 账本读不了 ⇒ 没有可证明的归属（宁可不认，也不乱认）
  }
  return pid们
}

/**
 * 归属判定（**纯逻辑**）：`本仓` ⟺ 端口那行的 pid 在 `我们的` 集合里（或它的子孙里）。
 * `我们的` 由调用方给（账本记过的 pid ∪ 它们的子孙）——本函数不碰盘，判据直接喂。
 */
export function 标归属(项s: readonly 监听项[], 我们的: ReadonlySet<number>): 带归属的监听项[] {
  return 项s.map((项) => ({ ...项, 归属: 我们的.has(项.pid) ? '本仓' : '别处' }))
}

/** 账本记过的 pid ∪ 它们的子孙（进程树归属判定）。 */
export function 我方进程树(cwd: string): Set<number> {
  const 集 = new Set<number>()
  for (const pid of 我们的pid们(cwd)) {
    集.add(pid)
    for (const 孙 of 子孙pid快照(pid)) 集.add(孙)
  }
  return 集
}

/** 基线文件路径（与孤儿账本同层：`<cwd>/.daluo/`）。 */
export function 基线路径(cwd: string): string {
  return join(cwd, '.daluo', 'ports-baseline.json')
}

type 基线项 = { 地址: string; 端口: number }

/** 基线条目的唯一口径：`(地址, 端口)`。写入与读取共用，避免「写 2 条、读 1 条」。 */
function 去重基线项(项s: readonly 基线项[]): 基线项[] {
  const 见过 = new Set<string>()
  return 项s.filter((x) => {
    const 键 = `${x.地址}\0${x.端口}`
    if (见过.has(键)) return false
    见过.add(键)
    return true
  })
}

/** 读基线；没有/坏掉 ⇒ `undefined`（调用方据此「建立基线」而不是假装有）。 */
export function 读基线(cwd: string): { 项s: 基线项[] } | undefined {
  const 文件 = 基线路径(cwd)
  if (!existsSync(文件)) return undefined
  try {
    const v = JSON.parse(readFileSync(文件, 'utf8')) as { 项s?: { 地址?: unknown; 端口?: unknown }[] }
    if (!Array.isArray(v.项s)) return undefined
    const 项s = v.项s.flatMap((x) => (typeof x.地址 === 'string' && typeof x.端口 === 'number' ? [{ 地址: x.地址, 端口: x.端口 }] : []))
    // 兼容 #156 之前写下的重复基线：端口级视图只留一条，避免基线条数继续虚高。
    return { 项s: 去重基线项(项s) }
  } catch {
    return undefined
  }
}

/**
 * 写基线（`{ create: false }` 的读侧纪律不适用于**写**：这是显式的「定基线」动作）。
 * 返回实际写入的端口条数——与 `读基线` 同一口径，调用方不要另按 socket 数报数。
 */
export async function 写基线(cwd: string, 项s: readonly 基线项[]): Promise<number> {
  const 文件 = 基线路径(cwd)
  const 端口级 = 去重基线项(项s)
  // 并发读侧不能看到半截 JSON：同目录 tmp + rename 原子替换（与配置/设置同一纪律）。
  await atomicWriteFile(文件, `${JSON.stringify({ 定于: new Date().toISOString(), 项s: 端口级 }, null, 2)}\n`)
  return 端口级.length
}

/** 基线差（**纯逻辑**）：基线里没有的算「新出现」。没有基线 ⇒ 全算新（如实）。 */
export function 标新增(
  项s: readonly 带归属的监听项[],
  基线: { 项s: { 地址: string; 端口: number }[] } | undefined,
): 带归属的监听项[] {
  if (基线 === undefined) return 项s.map((项) => ({ ...项, 新增: true }))
  const 键 = (地址: string, 端口: number): string => `${地址}:${端口}`
  const 已有 = new Set(基线.项s.map((x) => 键(x.地址, x.端口)))
  // 端口是同一件事的两种写法（`*:5173` 与 `127.0.0.1:5173` 常常同一个服务）⇒ 端口号相同也算「基线里有」
  const 端口s = new Set(基线.项s.map((x) => x.端口))
  return 项s.map((项) => ({ ...项, 新增: !已有.has(键(项.地址, 项.端口)) && !端口s.has(项.端口) }))
}
