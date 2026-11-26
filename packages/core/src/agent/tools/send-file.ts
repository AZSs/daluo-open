/**
 * `send_file` 工具（`T-02`，对齐 CC 的 SendUserFile）：把工作区里的一个文件**交付给用户**。
 *
 * **要解决什么**：模型产出一个报告 / 截图 / 压缩包 / 生成的表格之后，只能写一句「我放在 `out/report.md`」——
 * 用户得自己去文件树里扒。这里给它一条「交到手上」的出口：界面收到就预览 / 下载，路径与大小都写进
 * 工具结果（**模型可见 ⟺ 已记录**）。
 *
 * 与 `open_file` 的分工（两条流，见 `interface-requests.ts`）：
 * - `open_file` = 「顺便看一眼某个文件的某一行」（**给用户定位**，通常与模型的讲解配套）；
 * - `send_file` = 「这次活儿的产物，拿走」（**交付**）。
 *
 * 边界（每条都 fail loud，不静默）：
 * - 只认工作区内**普通文件**（不能借它探查工作区外的东西）；
 * - 上限 `SEND_FILE_MAX_BYTES`（25 MB）：再大就不是「交付」而是「搬文件」，且会把 UI 拖死；
 * - 没有 UI 订阅（SDK / headless / 页面没连上）⇒ 报错，**不假装已交付**。
 */
import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import type { Tool } from '../tool.ts'
import { isWithinDir } from '../bash-escape.ts'
import type { 界面请求通道 } from '../interface-requests.ts'
import { READ_FILE, SEND_FILE } from './names.ts'

/**
 * 单文件交付上限：**16 MiB**。
 *
 * 为什么和 Web 的 `/file/raw` 对齐（`MAX_RAW_BYTES`）：交付之后用户是在预览栏里**下载**它的，
 * 而那条路超过 16 MiB 会 413。上限设 25 MB 的话，16–25 MB 的文件会被「交付成功」但**下载必失败**
 * （第二轮独立审查 P1）——宁可在这里如实拒，也不要让用户点开一个必挂的下载。
 */
export const SEND_FILE_MAX_BYTES = 16 * 1024 * 1024

/** 人类可读的字节数（界面/结果里显示；判据直接钉它）。 */
export function 文件大小文本(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小'
  if (bytes < 1024) return `${String(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(1)} MB`
}

export const sendFileTool: Tool = {
  name: SEND_FILE,
  /** 它不改世界（只投递一条界面请求）⇒ 只读；但仍受路径闸约束（`pathScoped`）。 */
  readOnly: true,
  pathScoped: true,
  cwdScoped: true,
  uiRequest: true,
  present: (input) => ({ title: `交付文件：${String(input.path ?? '')}`, kind: 'file-send' }),
  timeoutMs: 10_000,
  description:
    '把一个文件**交付给用户**（界面会预览/下载）：产出物（报告、截图、表格、压缩包）做完后用这个，'
    + '不要让用户自己去文件树里找。只接受工作区内的普通文件，单文件上限 '
    + `${String(SEND_FILE_MAX_BYTES / 1024 / 1024)} MB；**不返回文件内容**（要看内容用 ${READ_FILE}）。`
    + '当前运行环境没有界面（SDK/headless）时返回错误。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要交付的文件路径（工作区内；绝对路径或相对会话工作目录）' },
    },
    required: ['path'],
  },
  async run(input) {
    const 通道 = input.界面请求通道 as 界面请求通道 | undefined
    if (通道 === undefined) {
      return { kind: 'error', message: `当前运行环境没有可交付文件的界面（SDK/headless）——产物路径写在回复里即可。` }
    }
    const raw = typeof input.path === 'string' ? input.path : ''
    if (raw.trim() === '') return { kind: 'error', message: `${SEND_FILE}: 缺 path` }
    const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd()
    const 绝对 = isAbsolute(raw) ? raw : resolve(cwd, raw)
    if (!isWithinDir(cwd, 绝对)) {
      return { kind: 'error', message: `路径不在会话工作目录内：${raw}（可及根：${cwd}）` }
    }
    let 大小: number
    try {
      const st = await stat(绝对)
      if (!st.isFile()) return { kind: 'error', message: `不是普通文件，无法交付：${绝对}` }
      大小 = st.size
    } catch {
      return { kind: 'error', message: `文件不存在或不可读：${绝对}` }
    }
    if (大小 > SEND_FILE_MAX_BYTES) {
      return {
        kind: 'error',
        message: `文件太大，无法交付（${文件大小文本(大小)} > 上限 ${文件大小文本(SEND_FILE_MAX_BYTES)}）：${绝对}`
          + '——换一个更小的产物，或把路径写在回复里让用户自己取。',
      }
    }
    const 相对路径 = relative(cwd, 绝对).split(sep).join('/')
    const 发出 = 通道.交付文件({ path: 绝对, ...(相对路径 === '' ? {} : { 相对路径 }), 大小 })
    if (!发出) {
      return { kind: 'error', message: `当前没有界面在听（没有 Web/TUI 订阅者）——已生成的文件在 ${绝对}，请把路径告诉用户。` }
    }
    return {
      kind: 'success',
      output: `已交付：${相对路径 === '' ? 绝对 : 相对路径}（${文件大小文本(大小)}）——`
        + '已交给界面（TUI 直接打开预览；Web 在页面连上后展示，可在预览栏下载）。'
        + '不要再用 bash 把它复制到别处。',
    }
  },
}
