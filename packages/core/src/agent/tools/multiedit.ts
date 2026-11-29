/**
 * multiedit 工具（spec/multiedit.md）：多文件多处精确替换。
 * 两阶段真原子：阶段1 读所有文件 + 内存顺序 apply（任一 op 失败 → 一个字节都不写，error 指明文件与 op 序号）；
 * 阶段2 顺序写盘（个别写失败 → 如实报告「已应用 N 个文件，X 失败」，不谎称全成功）。
 * 与 edit 共享 edit-core.applyEdits 引擎。fileAccess.op='edit'（read-first + 防陈旧 + 后置诊断）；pathScoped（多文件 cwd 白名单）。
 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { 解析路径 } from './agent-path.ts'
import { EDIT, MULTIEDIT, READ_FILE } from './names.ts'
import { 串行写, 原子写文件 } from './atomic-write.ts'
import { 校验写前指纹 } from '../file-gate.ts'
import { applyEdits, type EditOp } from './edit-core.ts'
import { 解码文本, 解码可写回, 有BOM, 文件字符集声明, 编码回原样 } from '../../net/charset.ts'

export const multieditTool: Tool = {
  name: MULTIEDIT,
  readOnly: false,
  pathScoped: true,
  /** 相对路径以**会话工作目录**为基点（`U-30`；此前每个 `edits[].path` 直接落 `process.cwd()`）。 */
  cwdScoped: true,
  fileAccess: { op: 'edit' },
  // dispatch 级截止（spec/tool-registry.md 演进）：fs 类无内部超时，且 multiedit 一批可能写多文件 → 给宽一点
  timeoutMs: 60_000,
  description:
    `对多个文件做多处精确文本替换（一次调用优于多次 ${EDIT}）。edits 每项 {path(绝对路径), old_string(须唯一), new_string, replace_all?}；修改前须先 ${READ_FILE} 过目标文件。原子语义：任一替换失败则所有文件都不写。`,
  parameters: {
    type: 'object',
    properties: {
      edits: {
        type: 'array',
        description: '要应用的编辑列表（跨文件/同文件多处）',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '目标文件绝对路径' },
            old_string: { type: 'string', description: '要替换的精确文本（须唯一）' },
            new_string: { type: 'string', description: '替换后的文本' },
            replace_all: { type: 'boolean', description: '替换全部出现（默认 false）' },
            instruction: { type: 'string', description: '一句话说明这处改什么 / 为什么（可选）——会出现在权限确认里' },
          },
          required: ['path', 'old_string', 'new_string'],
        },
      },
    },
    required: ['edits'],
  },
  maxResultSizeChars: 20_000,
  async run(input) {
    const rawEdits = Array.isArray(input.edits) ? input.edits : []
    type MultiOp = { path: string; op: EditOp }
    const edits: MultiOp[] = []
    for (let i = 0; i < rawEdits.length; i++) {
      const e = rawEdits[i] as Record<string, unknown>
      if (!e || typeof e.path !== 'string' || typeof e.old_string !== 'string' || typeof e.new_string !== 'string') {
        return { kind: 'error', message: `${MULTIEDIT}: 第 ${i + 1} 处编辑缺 path/old_string/new_string` }
      }
      edits.push({ path: 解析路径(e.path, input), op: { old_string: e.old_string, new_string: e.new_string, replace_all: e.replace_all === true } })
    }
    if (edits.length === 0) return { kind: 'error', message: `${MULTIEDIT}: edits 不能为空` }

    /**
     * **读也必须在同路径的串行段里**（`P1`，2026-11-27 真机探针）：原先「先各自读、再各自进串行写」
     * ⇒ 两个并发 multiedit（同文件）各读同一份底稿、各写一次 ⇒ **后写的把先写的整段吞掉**
     * （lost update），两边都报成功。`edit` 早就是「读-改-写整段进串行段」，multiedit 没对齐。
     *
     * 现在读 + apply + 写**整段**包在串行段里（阶段 1 的「任一失败零写盘」不变：先在串行段内算好，
     * 全成功才写）。
     */
    const 申请了 = [...new Set(edits.map((e) => e.path))].sort()
    if (申请了.length === 0) return { kind: 'error', message: `${MULTIEDIT}: edits 不能为空` }

    const 编码表 = new Map<string, { 编码: string; 带BOM: boolean }>()
    const applied = new Map<string, { text: string; count: number }>()
    const 降级过 = new Set<string>()
    let 失败: string | undefined
    let written = 0
    let failed = 0

    /**
     * **读-改-写整段都在锁里**（`P1`，2026-11-27 二轮审查）：第一版只把「读」挪进锁、写又在锁外另取一次
     * ⇒ 单文件 multiedit 与 `edit` 并发时仍各读同一底稿、各写一次（lost update），两条都报成功。
     * 现在与 `edit` **完全同款**：一个串行段里读完、算完、写完。
     *
     * **多文件按「规范性路径排序」依次取锁**（经典 lock ordering）：两次并发调用申请同一组路径时顺序一致
     * ⇒ 不会死锁。这比「只锁第一把」正确（后者对另外几个文件毫无保护）。
     */
    const 持锁 = async (路径们: readonly string[], 任务: () => Promise<void>): Promise<void> => {
      const [头, ...余] = 路径们
      if (头 === undefined) {
        await 任务()
        return
      }
      await 串行写(头, () => 持锁(余, 任务))
    }

    try {
      await 持锁(申请了, async () => {
        // ① 读（同一把锁里，别人进不来）
        const contents = new Map<string, string>()
        for (const p of 申请了) {
          const 字节 = await readFile(p)
          // S1-B2：每个文件在锁内复核期望指纹（任一不符 ⇒ 整批零写盘）
          const 指纹错 = await 校验写前指纹(input, p, 字节)
          if (指纹错 !== undefined) {
            失败 = `${MULTIEDIT}: ${指纹错}`
            return
          }
          const 解码 = 解码文本(字节, 文件字符集声明(p, 字节))
          if (!解码可写回(解码)) {
            失败 = `${MULTIEDIT}: ${p} 的编码无法安全写回（${解码.如实 ?? `检测到 ${解码.编码}`}），为避免写成乱码本次**没有改动**`
            return
          }
          contents.set(p, 解码.text)
          编码表.set(p, { 编码: 解码.编码, 带BOM: 有BOM(字节, 解码.编码) })
        }
        // ② 内存顺序 apply（任一失败 ⇒ 零写盘）
        for (let i = 0; i < edits.length; i++) {
          const e = edits[i]!
          const current = applied.get(e.path)?.text ?? contents.get(e.path)!
          const r = applyEdits(current, [e.op])
          if (!r.ok) {
            失败 = `${MULTIEDIT}: ${e.path} 第 ${i + 1} 处替换失败：${r.message}`
            return
          }
          applied.set(e.path, { text: r.text, count: (applied.get(e.path)?.count ?? 0) + r.count })
          for (const 级 of r.降级 ?? []) 降级过.add(级)
        }
        // ③ 写（**仍在同一把锁里**）
        for (const [path, r] of applied) {
          const 元 = 编码表.get(path)
          try {
            await 原子写文件(path, 元 === undefined ? r.text : 编码回原样(r.text, 元.编码, 元.带BOM))
            written += 1
          } catch {
            failed += 1
          }
        }
      })
    } catch (error) {
      return { kind: 'error', message: `${MULTIEDIT}: 读写失败（${error instanceof Error ? error.message : String(error)}）` }
    }
    if (失败 !== undefined) return { kind: 'error', message: 失败 }

    if (failed > 0) {
      return { kind: 'error', message: `${MULTIEDIT}: 已应用 ${written} 个文件，${failed} 个写入失败（请检查磁盘/权限后重试）` }
    }
    const total = [...applied.values()].reduce((s, r) => s + r.count, 0)
    return {
      kind: 'success',
      output: `已应用 ${written} 个文件的编辑（共 ${total} 处替换）`
        + (降级过.size > 0 ? `（其中用了降级匹配：${[...降级过].join('→')} —— 对得上所以改了，但 old_string 与文件里的原文并不逐字相同）` : ''),
    }
  },
}
