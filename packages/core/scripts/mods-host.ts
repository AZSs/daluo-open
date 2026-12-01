#!/usr/bin/env node
/**
 * **隔离宿主子进程入口**（spec/mods-isolation.md）：在子进程里跑现有的 loader + sandbox。
 *
 * 协议：参数 1 = JSON 配置；stdin/stdout 各一行 JSON（见 protocol.ts）。
 * 诊断走 stderr；stdout 只出协议帧。
 */
import { createInterface } from 'node:readline'

import { createModManager } from '../src/mods/manager.ts'
import type { 子到父, 隔离帧, 父到子 } from '../src/mods/isolated/protocol.ts'

const 配置 = JSON.parse(process.argv[2] ?? '{}') as { dir?: string; workspace?: string; fsWrite?: 'workspace' | 'deny' }
const manager = createModManager({
  dir: 配置.dir ?? '',
  ...(配置.workspace === undefined ? {} : { workspace: 配置.workspace }),
  ...(配置.fsWrite === undefined ? {} : { fsWrite: 配置.fsWrite }),
  日志: (level, 文本) => { if (level !== 'log') process.stderr.write(`[mods-host] ${文本}\n`) },
})

const 发 = (帧: 子到父): void => { process.stdout.write(`${JSON.stringify(帧)}\n`) }

function 当前帧(): 隔离帧 {
  return {
    装上: manager.装上,
    坏掉: manager.坏掉,
    快照: manager.快照(),
    树s: [...manager.树s().entries()],
    面板s: [...manager.面板s().entries()],
    状态s: manager.状态行详情s(),
    命令s: manager.命令s(),
  }
}

let 上次版本 = manager.版本()
发({ type: 'ready', frame: 当前帧() })
manager.订阅(() => {
  const 版本 = manager.版本()
  if (版本 === 上次版本) return
  上次版本 = 版本
  发({ type: 'frame', frame: 当前帧() })
})

const 行 = createInterface({ input: process.stdin })
行.on('line', (文本) => {
  let 请求: 父到子
  try {
    请求 = JSON.parse(文本) as 父到子
  } catch {
    return
  }
  try {
    if (请求.op === '事件') {
      const result = manager.事件(请求.名, 请求.kind, 请求.key, 请求.value)
      发({ id: 请求.id, ok: true, result, frame: 当前帧() })
      return
    }
    if (请求.op === '运行命令') {
      const result = manager.运行命令(请求.modId, 请求.name, 请求.args)
      发({ id: 请求.id, ok: true, result, frame: 当前帧() })
      return
    }
    if (请求.op === '钩子') {
      const result = manager.钩子(请求.名, 请求.payload)
      发({ id: 请求.id, ok: true, result, frame: 当前帧() })
      return
    }
    if (请求.op === '关闭') {
      发({ id: 请求.id, ok: true, frame: 当前帧() })
      manager.关闭()
      process.exit(0)
    }
  } catch (e) {
    发({ id: 请求.id, ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

process.on('uncaughtException', (e) => {
  发({ type: 'fatal', error: e instanceof Error ? e.message : String(e) })
  process.exit(1)
})
