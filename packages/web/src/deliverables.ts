/**
 * **本轮交付物**（`spec/web-desktop.md` 的对齐清单 · `D-14`）：从**既有工具调用**派生，不新增真相。
 *
 * ## 为什么只认 `send_file`（这条最重要）
 *
 * 「本轮改了哪些文件」页面**已经有了** —— 回合末尾的 `TurnChangesCard` 用服务端真快照 diff
 * （`GET /turn-changes`）给出**逐文件增删**、撤销、查看变更。那份是**磁盘真相**，比从工具调用推更准
 * （`bash` 里 `echo > x` 造的文件它也算得上）。
 *
 * 所以这里**不重复统计 `write_file` / `edit`** —— 否则同一个文件在一屏里出现两次，而两份口径必然漂。
 *
 * **真正缺的是「交付」**：`send_file` 把工作区里的一个文件**交给用户**（语义是「这次活儿的产物，拿走」）。
 * 它只弹一次预览（`交付文件` 帧），**没有持久的「本轮交付了哪些」**；而交付一个**未修改**的文件时，
 * 改动卡里根本不会出现它（没有 diff）。这一行补的就是这个缺口。
 *
 * ## 判据要钉的四件事
 * 1. **只算成功的调用**（`state: 'done'`）—— 失败/被拒的没交付任何东西；
 * 2. **去重**（同一个文件交付两次仍是一条）；
 * 3. **路径归一成工作区相对**（前端要拿它拼 `/file/raw` 与预览）；
 * 4. **不统计 `write_file`/`edit`**（那是改动卡的活，重复就是两个真相）。
 */

/** 会产生「交付」的工具（只有它 —— 见上面的理由）。 */
export const 交付工具 = ['send_file'] as const
export type 交付工具名 = (typeof 交付工具)[number]

export interface 交付物 {
  /** **工作区相对**路径（`send_file` 返回的就是这个口径）。 */
  readonly 路径: string
  /** 哪个工具交付的。 */
  readonly 来源: 交付工具名
}

/** 喂进来的最小形状（与 `ThreadToolCallData` 兼容，但不必依赖它）。 */
export interface 调用形状 {
  readonly toolName: string
  readonly input: unknown
  readonly state: 'running' | 'done' | 'error'
}

const 是字符串 = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** 归一成工作区相对（去掉工作区前缀与 `./`；正斜杠）。 */
export function 归一路径(路径: string, 工作区根?: string): string {
  let p = 路径.trim().replaceAll('\\', '/')
  const 根 = (工作区根 ?? '').replaceAll('\\', '/').replace(/\/+$/u, '')
  if (根 !== '' && p.startsWith(`${根}/`)) p = p.slice(根.length + 1)
  return p.replace(/^\.\//u, '')
}

/**
 * 派生本轮交付物。顺序 = 首次出现顺序（与对话一致），同一路径只留一条。
 */
export function 交付物们(调用们: readonly 调用形状[], opts: { 工作区根?: string } = {}): 交付物[] {
  const 序: string[] = []
  const 表 = new Map<string, 交付物>()
  for (const 调 of 调用们) {
    if (调.state !== 'done') continue
    if (!(交付工具 as readonly string[]).includes(调.toolName)) continue
    const 入 = (typeof 调.input === 'object' && 调.input !== null ? 调.input : {}) as Record<string, unknown>
    const 原 = 入['path']
    if (!是字符串(原)) continue
    const 路径 = 归一路径(原, opts.工作区根)
    if (路径 === '') continue
    if (!表.has(路径)) 序.push(路径)
    表.set(路径, { 路径, 来源: 'send_file' })
  }
  return 序.map((p) => 表.get(p)!)
}

/** 一行摘要文案（没交付就返回空串 —— 调用方据此不画那一行）。 */
export function 交付物摘要(交付物们: readonly 交付物[]): string {
  if (交付物们.length === 0) return ''
  return `本轮交付 ${String(交付物们.length)} 个文件`
}
