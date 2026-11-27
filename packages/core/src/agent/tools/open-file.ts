/**
 * `open_file` 工具（GitHub issue #89）：**请求界面打开某个文件的某一行**，不读取内容。
 *
 * 为什么单独一条工具而不是让 `read_file` 顺手展示：展示是**给用户的**，读取是**给模型的**——
 * 混在一次动作里就没法分别审计（模型没读内容却说「打开了」；UI 展示被当成读取证据）。
 * 本工具只发一条进程内请求（`界面请求通道`），返回值说明「内容请用 read_file」。
 *
 * 边界：只认工作区内**普通文件**（路径按会话当前工作目录解析 + `isWithinDir` 兜一层；
 * 不可展示的路径直接报错，不静默不展示）；没有 UI 订阅（SDK/headless）时 fail loud。
 */
import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import type { Tool } from '../tool.ts'
import { isWithinDir } from '../bash-escape.ts'
import type { 界面请求通道 } from '../interface-requests.ts'
import { OPEN_FILE, READ_FILE } from './names.ts'

export const openFileTool: Tool = {
  name: OPEN_FILE,
  readOnly: true,
  pathScoped: true,
  cwdScoped: true,
  uiRequest: true,
  present: (input) => ({ title: `打开文件：${String(input.path ?? '')}`, kind: 'file-open' }),
  timeoutMs: 10_000,
  description:
    '在界面上打开/定位一个文件（Web 右栏预览、TUI 预览面），让用户看到你正在说的位置。'
    + '**不返回文件内容**——要看内容请用 ' + READ_FILE + '。路径必须是工作区内的普通文件（相对路径按会话工作目录解析）。'
    + '当前运行环境没有可展示文件的界面（SDK/headless）时返回错误。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径（工作区内；绝对路径或相对会话工作目录）' },
      line: { type: 'number', description: '可选：要定位到的行号（从 1 开始）', minimum: 1 },
    },
    required: ['path'],
  },
  async run(input) {
    const 通道 = input.界面请求通道 as 界面请求通道 | undefined
    if (通道 === undefined) {
      return { kind: 'error', message: `当前运行环境没有可展示文件的界面（SDK/headless）——要看内容请用 ${READ_FILE}。` }
    }
    /**
     * **path 不是字符串 ⇒ 报错，不许抛异常**（`U-26`）：`input.path as string` 之后直接交给
     * `resolve()`，传 `123` / `{}` 会抛 `TypeError`（node:path 的参数校验）—— 工具层抛异常 = 调用方
     * 看到的是崩溃而不是一条可读错误。经 dispatch 的 zod 校验时不可达，但**直接调用与其它装配可达**，
     * 而工具契约是「任何输入都返回 ToolOutcome」。
     */
    const raw = typeof input.path === 'string' ? input.path : ''
    if (raw.trim() === '') return { kind: 'error', message: `${OPEN_FILE}: path 必须是非空字符串` }
    const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd()
    const 绝对 = isAbsolute(raw) ? raw : resolve(cwd, raw)
    if (!isWithinDir(cwd, 绝对)) {
      return { kind: 'error', message: `路径不在会话工作目录内：${raw}（可及根：${cwd}）` }
    }
    try {
      const st = await stat(绝对)
      if (!st.isFile()) return { kind: 'error', message: `不是普通文件，无法预览：${绝对}` }
    } catch {
      return { kind: 'error', message: `文件不存在或不可读：${绝对}` }
    }
    const line = typeof input.line === 'number' && Number.isFinite(input.line) && input.line > 0
      ? Math.floor(input.line)
      : undefined
    const 相对路径 = relative(cwd, 绝对).split(sep).join('/')
    const 发出 = 通道.打开文件({ path: 绝对, ...(相对路径 === '' ? {} : { 相对路径 }), ...(line === undefined ? {} : { line }) })
    if (!发出) {
      return { kind: 'error', message: `当前没有界面在听（没有 Web/TUI 预览订阅者）——要看内容请用 ${READ_FILE}。` }
    }
    return {
      kind: 'success',
      output: `已请求界面打开 ${绝对}${line === undefined ? '' : `（第 ${String(line)} 行）`}——本次不读取内容；要看内容请用 ${READ_FILE}。`,
    }
  },
}
