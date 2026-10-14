/**
 * multiedit 工具（spec/multiedit.md）：多文件多处精确替换。
 * 两阶段真原子：阶段1 读所有文件 + 内存顺序 apply（任一 op 失败 → 一个字节都不写，error 指明文件与 op 序号）；
 * 阶段2 顺序写盘（个别写失败 → 如实报告「已应用 N 个文件，X 失败」，不谎称全成功）。
 * 与 edit 共享 edit-core.applyEdits 引擎。fileAccess.op='edit'（read-first + 防陈旧 + 后置诊断）；pathScoped（多文件 cwd 白名单）。
 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { EDIT, MULTIEDIT, READ_FILE } from './names.ts'
import { 串行写, 原子写文件 } from './atomic-write.ts'
import { applyEdits, type EditOp } from './edit-core.ts'

export const multieditTool: Tool = {
  name: MULTIEDIT,
  readOnly: false,
  pathScoped: true,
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
      edits.push({ path: e.path, op: { old_string: e.old_string, new_string: e.new_string, replace_all: e.replace_all === true } })
    }
    if (edits.length === 0) return { kind: 'error', message: `${MULTIEDIT}: edits 不能为空` }

    // 阶段1：读所有涉及文件 + 内存顺序 apply（任一失败零写盘）
    const contents = new Map<string, string>()
    for (const e of edits) {
      if (contents.has(e.path)) continue
      try {
        contents.set(e.path, await readFile(e.path, 'utf8'))
      } catch (error) {
        return { kind: 'error', message: `${MULTIEDIT}: 无法读取 ${e.path}（${error instanceof Error ? error.message : String(error)}）` }
      }
    }
    const applied = new Map<string, { text: string; count: number }>()
    const 降级过 = new Set<string>()
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i]!
      const current = applied.get(e.path)?.text ?? contents.get(e.path)!
      const r = applyEdits(current, [e.op])
      if (!r.ok) {
        return { kind: 'error', message: `${MULTIEDIT}: ${e.path} 第 ${i + 1} 处替换失败：${r.message}` }
      }
      // 同文件多 edit 累积 count（否则覆盖成最后一次的 count，成功文案少报替换数）
      applied.set(e.path, { text: r.text, count: (applied.get(e.path)?.count ?? 0) + r.count })
      for (const 级 of r.降级 ?? []) 降级过.add(级)
    }

    // 阶段2：顺序写盘（部分失败如实报告）。写盘走**原子写 + 同路径串行**（`G2-38/39`，spec/file-write.md）：
    // 半截文件与「两个调用各读同一份底稿」这两件事在用户文件上同样不该发生。
    let written = 0
    let failed = 0
    for (const [path, r] of applied) {
      try {
        await 串行写(path, async () => { await 原子写文件(path, r.text) })
        written += 1
      } catch {
        failed += 1
      }
    }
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
