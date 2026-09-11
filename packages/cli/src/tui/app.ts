/**
 * ink TUI App（B2，复刻 claudecode 单列消息流语义）：header + 滚动消息 + 流式 assistant 尾 + 底部输入。
 * 数据模型复用 tui/screen.ts（纯函数，可测）；流式经 runner.onAssistantText → applyStreamDelta 逐 delta 进模型。
 * 用官方 ink（react-reconciler），不手写 raw 键解析/渲染；交互壳可依赖，内核仍自研。
 */
import { createElement as h } from 'react'
import { useState } from 'react'
import { Box, Text } from 'ink'
import TextInput from 'ink-text-input'
import {
  applyStreamDelta, emptyTui, finishAssistant, pushTool, submitUser, type TuiModel,
} from './screen.ts'

export interface TuiAppProps {
  header: string
  /** 跑一轮（流式增量经 onDelta；工具执行经 onTool 落状态行——spec/agent-complete.md G2）。 */
  run: (prompt: string, onDelta: (t: string) => void, onTool: (line: string) => void) => Promise<string>
}

export function createTuiApp(props: TuiAppProps): ReturnType<typeof h> {
  return h(TuiApp, props)
}

const VIEWPORT = 40

function TuiApp(props: TuiAppProps): ReturnType<typeof h> {
  const [model, setModel] = useState<TuiModel>(() => emptyTui(props.header))
  const [input, setInput] = useState('')
  const busy = model.busy

  const submit = (value: string): void => {
    const text = value.trim()
    if (!text || busy) return
    setInput('')
    setModel((m) => submitUser(m, text))
    props.run(
      text,
      (delta) => setModel((m) => applyStreamDelta(m, delta)),
      (line) => setModel((m) => pushTool(m, line)), // 工具状态行（G2）
    ).then(
      (reply) => setModel((m) => finishAssistant(m, reply)),
      (err: unknown) =>
        setModel((m) =>
          finishAssistant(m, `（运行失败）${err instanceof Error ? err.message : String(err)}`),
        ),
    )
  }

  const shown = model.entries.slice(-VIEWPORT)
  const rows = shown.map((e, i) => {
    if (e.role === 'tool') {
      return h(Text, { key: i, color: 'yellow' }, `  ⚙ ${e.text}`)
    }
    const marker = e.role === 'user' ? '你> ' : e.role === 'system' ? '[系统] ' : 'assistant> '
    const color = e.role === 'user' ? 'green' : e.role === 'assistant' ? 'white' : 'gray'
    return h(Text, { key: i, color }, `${marker}${e.text}`)
  })

  return h(
    Box,
    { flexDirection: 'column', height: '100%' },
    h(Text, { bold: true }, model.header),
    h(Box, { flexDirection: 'column', flexGrow: 1 }, ...rows),
    model.streamTail ? h(Text, { color: 'cyan' }, `assistant> ${model.streamTail}`) : null,
    busy ? h(Text, { color: 'yellow' }, '  ⏳ 运行中…（工具执行/生成）') : null,
    h(Box, { flexDirection: 'row' }, h(Text, { color: 'gray' }, '> '), h(TextInput, {
      value: input,
      onChange: setInput,
      onSubmit: submit,
    })),
  )
}
