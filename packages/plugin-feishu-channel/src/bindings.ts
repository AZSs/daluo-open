/**
 * 飞书会话绑定（`chatKey` → 大罗会话文件）的**文件存储**。
 *
 * 归类（`spec/im-channels.md` 前置 2）：**进程外运行态**——非会话真相、不进事件日志、可丢弃，
 * 且**不能从日志重建**（日志里没有「群→会话」这条线）。落**用户级**目录（与 POPO 的 state 同层），
 * 不落 `.daluo/`（项目级）：同一个群在不同 cwd 启动不该变成两个会话。
 *
 * 与 `BindingStore`（`@daluo/channel`）的关系：契约只有 `get/put/remove`、没有枚举；
 * 状态页要列「哪个群连着哪个会话」应由本插件读自己的 state 文件，**不为状态页去改契约**。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { BindingStore, ChannelBinding } from '@daluo/channel'

export const 绑定文件名 = 'feishu-channel-bindings.json'

export interface 绑定文件 {
  readonly version: 1
  readonly bindings: Readonly<Record<string, ChannelBinding>>
}

export const 空绑定文件 = (): 绑定文件 => ({ version: 1, bindings: {} })

export function 绑定文件路径(userConfigDir: string): string {
  return join(userConfigDir, 绑定文件名)
}

const 记录 = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const 是绑定 = (v: unknown): v is ChannelBinding => {
  const b = 记录(v)
  return typeof b.sessionFile === 'string' && b.sessionFile !== '' && typeof b.lastUsedAt === 'string'
}

/**
 * 解析绑定文件（纯函数，可测）：版本不符 / 坏 JSON / 条目形状不对 ⇒ **回空**并给出原因。
 *
 * 为什么回空也可能是错的：丢弃绑定最坏结果是「同一个群开了一个新会话」，不是丢事实；
 * 所以这里回空可接受，但**必须把原因带出来**（调用方记日志），不许静默当成"本来就没有"。
 */
export function 解析绑定文件(raw: string): { readonly 文件: 绑定文件; readonly 损坏原因?: string } {
  let 值: unknown
  try {
    值 = JSON.parse(raw)
  } catch {
    return { 文件: 空绑定文件(), 损坏原因: '绑定文件不是合法 JSON' }
  }
  const 原 = 记录(值)
  if (原.version !== 1) return { 文件: 空绑定文件(), 损坏原因: `绑定文件版本不是 1（收到 ${String(原.version)}）` }
  const bindings: Record<string, ChannelBinding> = {}
  let 丢弃 = 0
  for (const [键, 条目] of Object.entries(记录(原.bindings))) {
    if (!是绑定(条目)) {
      丢弃++
      continue
    }
    bindings[键] = { sessionFile: 条目.sessionFile, lastUsedAt: 条目.lastUsedAt }
  }
  return {
    文件: { version: 1, bindings },
    ...(丢弃 > 0 ? { 损坏原因: `${String(丢弃)} 条绑定形状不对，已丢弃` } : {}),
  }
}

/** 读绑定文件：不存在 ⇒ 空（正常）；读坏 ⇒ 空 + 原因（由调用方记日志）。 */
export async function 读取绑定文件(path: string): Promise<{ readonly 文件: 绑定文件; readonly 损坏原因?: string }> {
  let 原文: string
  try {
    原文 = await readFile(path, 'utf8')
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'ENOENT') return { 文件: 空绑定文件() }
    return { 文件: 空绑定文件(), 损坏原因: `读绑定文件失败：${e instanceof Error ? e.message : String(e)}` }
  }
  return 解析绑定文件(原文)
}

/** 原子写：先写临时文件再 rename，避免半截文件把绑定读坏。 */
export async function 写入绑定文件(path: string, 文件: 绑定文件): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const 临时 = `${path}.tmp-${String(process.pid)}`
  await writeFile(临时, `${JSON.stringify(文件)}\n`, 'utf8')
  await rename(临时, path)
}

/** `BindingStore` 的文件实现：内存里有一份，`put`/`remove` 后落盘（串行）。 */
export class 文件绑定存储 implements BindingStore {
  private 文件: 绑定文件 = 空绑定文件()
  private 队列: Promise<void> = Promise.resolve()
  /** 显式字段（不用构造函数参数属性：`erasableSyntaxOnly` 下参数属性不是可擦除语法）。 */
  private readonly path: string

  private constructor(path: string) {
    this.path = path
  }

  static async 打开(userConfigDir: string): Promise<文件绑定存储> {
    const 存储 = new 文件绑定存储(绑定文件路径(userConfigDir))
    存储.文件 = (await 读取绑定文件(存储.path)).文件
    return 存储
  }

  get(chatKey: string): ChannelBinding | undefined {
    return this.文件.bindings[chatKey]
  }

  async put(chatKey: string, binding: ChannelBinding): Promise<void> {
    this.文件 = { version: 1, bindings: { ...this.文件.bindings, [chatKey]: binding } }
    await this.落盘()
  }

  async remove(chatKey: string): Promise<void> {
    const { [chatKey]: _删, ...剩下 } = this.文件.bindings
    void _删
    this.文件 = { version: 1, bindings: 剩下 }
    await this.落盘()
  }

  /** 状态页用：列全部绑定（契约没有这个口子，读自己的 state）。 */
  全部(): Readonly<Record<string, ChannelBinding>> {
    return this.文件.bindings
  }

  private 落盘(): Promise<void> {
    // 串行化写：并发 put 不会互相覆盖
    this.队列 = this.队列.then(() => 写入绑定文件(this.path, this.文件))
    return this.队列
  }
}
