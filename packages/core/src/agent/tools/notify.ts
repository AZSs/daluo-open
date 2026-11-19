/**
 * `notify` 工具（`P2` 编排类，spec/tools.md 演进「编排类工具面」）：长任务收尾时提醒人。
 *
 * 缺口（研究结论）：本仓长任务跑完只有终端提示（TUI 的 OSC 通知），**模型面没有"提醒人"的能力**；
 * 若存有 notify 工具。本工具让模型在「跑完一批活 / 需要人来看一眼」时主动发一条桌面通知。
 *
 * 边界（如实记）：
 * - **通道按平台探测**：macOS `osascript display notification`、Linux `notify-send`；都没有 ⇒ **报错并说清**
 *   （不静默返回成功——"通知发出去了"是断言，发不出去必须让模型知道，它才能改用其它方式收尾）；
 * - 通知内容截断（标题 80 / 正文 400 字符）：桌面通知不是结果载体，长内容该写文件；
 * - 注入面 `notify` 供测试/宿主替换（server 可接自己的推送通道）；
 * - **不排进程、不阻塞**：只发一次通知（长任务"定时提醒"要宿主调度，不在工具层假装）。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type { Tool } from '../tool.ts'
import { NOTIFY } from './names.ts'

const exec = promisify(execFile)

/** 通知载荷（宿主可替换 `send` 以接自己的通道）。 */
export interface 通知载荷 {
  title: string
  body: string
}

/** 发送结果：`desktop` = 真发到桌面；`unsupported` = 本平台没有通道（必须让调用方知道）。 */
export type 通知结果 = { channel: 'desktop' | 'unsupported'; detail: string }

/** 缺省实现：按平台探测命令（macOS osascript / Linux notify-send / Windows PowerShell 的 toast 不保证，报不支持）。 */
export async function 发送桌面通知(载荷: 通知载荷): Promise<通知结果> {
  const title = 载荷.title.slice(0, 80)
  const body = 载荷.body.slice(0, 400)
  if (process.platform === 'darwin') {
    // 用 argv 传脚本，避免把正文拼进 shell 字符串（正文可能带引号/反引号）
    const script = 'on run argv\n display notification (item 2 of argv) with title (item 1 of argv)\nend run'
    await exec('osascript', ['-e', script, title, body], { encoding: 'utf8' })
    return { channel: 'desktop', detail: 'macOS 通知中心' }
  }
  if (process.platform === 'linux') {
    try {
      await exec('notify-send', [title, body], { encoding: 'utf8' })
      return { channel: 'desktop', detail: 'notify-send' }
    } catch {
      return { channel: 'unsupported', detail: 'Linux 上没找到 notify-send（装 libnotify-bin 后再试）' }
    }
  }
  return { channel: 'unsupported', detail: `本平台（${process.platform}）没有内建桌面通知通道——把结论写进回复/文件，别假定已提醒到人` }
}

export function createNotifyTool(opts: { send?: (载荷: 通知载荷) => Promise<通知结果> } = {}): Tool {
  const send = opts.send ?? 发送桌面通知
  return {
    name: NOTIFY,
    readOnly: true,
    // 描述必须是静态文案（工具定义字节稳定，spec/llm-transport.md）：不写平台名/时间等环境量
    description: '给人发一条桌面通知（长任务收尾提醒）。标题/正文都会被截断；没有可用通知通道时返回错误而不是假装成功。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '标题（≤80 字符）' },
        body: { type: 'string', description: '正文（≤400 字符）——长内容请写文件并在正文里给路径' },
      },
      required: ['title', 'body'],
    },
    async run(raw) {
      const title = typeof raw.title === 'string' && raw.title !== '' ? raw.title : 'daluo'
      const body = typeof raw.body === 'string' ? raw.body : ''
      if (body === '') return { kind: 'error', message: `${NOTIFY}: body 不能为空（通知要说明提醒什么）` }
      try {
        const r = await send({ title, body })
        if (r.channel === 'unsupported') return { kind: 'error', message: `${NOTIFY}: ${r.detail}` }
        return { kind: 'success', output: `已发桌面通知（${r.detail}）：${title}` }
      } catch (error) {
        return { kind: 'error', message: `${NOTIFY}: 发通知失败——${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}
