/**
 * 飞书会话绑定（`chatKey` → 大罗会话文件）的**文件存储**。
 *
 * ## 一个键一个文件（不是一份整表）
 * 第一版把所有绑定写进一个 JSON，`put` 是「读整份快照 → 覆盖写整份」。本仓明确存在同一台机器
 * 跑多个 daluo 进程装载插件的场景（POPO 为此有实例锁），那时两个进程各自持旧快照写回，
 * 后写者会覆盖先写者的新键。改成**每键一个文件**后，不同群的写入天然互不影响，
 * 也不再需要跨进程锁。
 *
 * 归类（`spec/im-channels.md` 前置 2）：**进程外运行态**——不进事件日志、可丢弃，
 * 且不能从日志重建（日志里没有「群→会话」这条线）。落**用户级**目录，不落 `.daluo/`。
 */
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { BindingStore, ChannelBinding } from '@daluo/channel'

export const 绑定目录名 = 'feishu-channel-bindings'
/** 绑定目录里最多保留多少个会话（超出按 `lastUsedAt` 淘汰最旧的；写时顺手做）。 */
export const 最多会话 = 16

export function 绑定目录(userConfigDir: string): string {
  return join(userConfigDir, 绑定目录名)
}

/** 键 → 文件名：`encodeURIComponent` 不产生 `/`，所以一个键就是一个文件。 */
export const 键文件名 = (chatKey: string): string => `${encodeURIComponent(chatKey)}.json`

const 记录 = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const 是绑定 = (v: unknown): v is ChannelBinding => {
  const b = 记录(v)
  return typeof b.sessionFile === 'string' && b.sessionFile !== '' && typeof b.lastUsedAt === 'string'
}

let 临时序号 = 0

/** 原子写：唯一临时名（pid + 序号）再 rename，避免同进程并发撞名与半截文件。 */
async function 原子写(path: string, 内容: string): Promise<void> {
  const 临时 = `${path}.tmp-${String(process.pid)}-${String(++临时序号)}`
  await writeFile(临时, 内容, 'utf8')
  await rename(临时, path)
}

/** 一条绑定的解析：坏 JSON / 形状不对 ⇒ `损坏原因`（调用方记日志；读不到就重开会话，不丢事实）。 */
export function 解析一条(raw: string): { readonly 绑定?: ChannelBinding; readonly 损坏原因?: string } {
  let 值: unknown
  try {
    值 = JSON.parse(raw)
  } catch {
    return { 损坏原因: '绑定文件不是合法 JSON' }
  }
  if (!是绑定(值)) return { 损坏原因: '绑定形状不对（缺 sessionFile / lastUsedAt）' }
  return { 绑定: { sessionFile: 值.sessionFile, lastUsedAt: 值.lastUsedAt } }
}

export async function 读一条(目录: string, chatKey: string): Promise<{ readonly 绑定?: ChannelBinding; readonly 损坏原因?: string }> {
  try {
    return 解析一条(await readFile(join(目录, 键文件名(chatKey)), 'utf8'))
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'ENOENT') return {}
    return { 损坏原因: `读绑定失败：${e instanceof Error ? e.message : String(e)}` }
  }
}

/**
 * 写一条。**坏文件先备份再覆盖**（`<名字>.corrupt-<ts>`）：手改坏一行的用户还能捡回原文件，
 * 而不是被静默清空。写成功后顺手按 `最多会话` 淘汰最旧的（尽力而为，失败不影响本次写入）。
 */
export async function 写一条(目录: string, chatKey: string, binding: ChannelBinding): Promise<void> {
  await mkdir(目录, { recursive: true })
  const path = join(目录, 键文件名(chatKey))
  await 备份坏文件(path)
  await 原子写(path, `${JSON.stringify(binding)}\n`)
  // 淘汰是"尽力而为"但**必须等完**：不等的话紧接着 `列全部` 会看到超额的残留（测试抓过）
  try {
    await 淘汰旧会话(目录)
  } catch {
    /* 淘汰失败不影响本次写入 */
  }
}

async function 备份坏文件(path: string): Promise<void> {
  let 原文: string
  try {
    原文 = await readFile(path, 'utf8')
  } catch {
    return // 不存在：没什么可备份的
  }
  if (解析一条(原文).损坏原因 === undefined) return
  try {
    await rename(path, `${path}.corrupt-${String(Date.now())}`)
  } catch {
    /* 备份失败不该拦住写入：最坏是这次覆盖掉坏文件 */
  }
}

async function 淘汰旧会话(目录: string): Promise<void> {
  const 全部 = await 列全部(目录)
  const 条目 = Object.entries(全部)
  if (条目.length <= 最多会话) return
  条目.sort((a, b) => a[1].lastUsedAt.localeCompare(b[1].lastUsedAt))
  for (const [键] of 条目.slice(0, 条目.length - 最多会话)) {
    await unlink(join(目录, 键文件名(键))).catch(() => undefined)
  }
}

export async function 删一条(目录: string, chatKey: string): Promise<void> {
  await unlink(join(目录, 键文件名(chatKey))).catch((e: { code?: string }) => {
    if (e.code !== 'ENOENT') throw e
  })
}

/** 列全部（状态页用；契约 `BindingStore` 没有这个口子，读插件自己的目录）。 */
export async function 列全部(目录: string): Promise<Record<string, ChannelBinding>> {
  let 名字们: string[]
  try {
    名字们 = await readdir(目录)
  } catch {
    return {}
  }
  const 出: Record<string, ChannelBinding> = {}
  for (const 名 of 名字们) {
    if (!名.endsWith('.json') || 名.includes('.corrupt-')) continue
    const 键 = decodeURIComponent(名.slice(0, -'.json'.length))
    const r = await 读一条(目录, 键)
    if (r.绑定 !== undefined) 出[键] = r.绑定
  }
  return 出
}

/** `BindingStore` 的目录实现：**不缓存**，每次读盘——多进程各写各的键，不会互相覆盖。 */
export class 文件绑定存储 implements BindingStore {
  private readonly 目录: string

  private constructor(目录: string) {
    this.目录 = 目录
  }

  static 打开(userConfigDir: string): 文件绑定存储 {
    return new 文件绑定存储(绑定目录(userConfigDir))
  }

  async get(chatKey: string): Promise<ChannelBinding | undefined> {
    return (await 读一条(this.目录, chatKey)).绑定
  }

  async put(chatKey: string, binding: ChannelBinding): Promise<void> {
    await 写一条(this.目录, chatKey, binding)
  }

  async remove(chatKey: string): Promise<void> {
    await 删一条(this.目录, chatKey)
  }

  /** 状态页：列全部绑定。 */
  async 全部(): Promise<Record<string, ChannelBinding>> {
    return 列全部(this.目录)
  }
}
