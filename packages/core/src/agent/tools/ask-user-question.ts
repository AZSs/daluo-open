/**
 * ask_user_question 工具（spec/ask-user-question.md）：LLM 主动向用户提问（多选/自由文本）。
 * 依赖注入（非纯工具——问题需回用户，由 AgentRunner.run 在 input.askQuestion 存在时装配）：
 * 无通道 = 工具不注册（模型不可见），不做 fail-safe 分支——别让模型问一个没人能答的问题。
 * 零新事件：问题在 assistant tool-call input、回答在 tool/result.output，均可重放。
 */
import type { Tool } from '../tool.ts'
import { ASK_USER_QUESTION } from './names.ts'

/** 向用户提的一个问题（与工具 parameters 同形，选项带 label/description）。 */
export interface UserQuestion {
  question: string
  options?: { label: string; description?: string }[]
  multiSelect?: boolean
}

/** 用户回答。answer 为自由文本；options 存在时 selected 为选中 label（multiSelect 多选）。 */
export interface UserAnswer {
  answer: string
  selected?: string[]
}

/** 问答通道（与权限布尔 confirm 分离——决策类型/fail-safe 不同）。 */
export type AskQuestion = (q: UserQuestion) => Promise<UserAnswer>

export function createAskUserQuestionTool(askQuestion: AskQuestion): Tool {
  return {
    name: ASK_USER_QUESTION,
    readOnly: true,
    description:
      '向用户提问以澄清需求/偏好/选择。有明确候选时用 options（单选或 multiSelect）；否则自由文本 question。用户答后继续。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要问用户的问题' },
        options: {
          type: 'array',
          description: '候选选项（用户从中选；省略则自由文本回答）',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '选项展示文本' },
              description: { type: 'string', description: '选项说明' },
            },
            required: ['label'],
          },
        },
        multiSelect: { type: 'boolean', description: '是否多选（缺省 false）' },
      },
      required: ['question'],
    },
    async run(input) {
      const question = typeof input.question === 'string' ? input.question.trim() : ''
      if (!question) return { kind: 'error', message: `${ASK_USER_QUESTION}: 缺 question` }
      const options = Array.isArray(input.options)
        ? (input.options.filter((o) => o && typeof o === 'object' && typeof (o as { label?: unknown }).label === 'string') as { label: string; description?: string }[])
        : []
      try {
        const ans = await askQuestion({ question, ...(options.length ? { options } : {}), ...(input.multiSelect === true ? { multiSelect: true } : {}) })
        if (ans.selected && ans.selected.length > 0) {
          // **多选**时用户还可能自己补一句（TUI 的「自己回答」那一行，刀58）：两者都要交给模型。
          // 此前这里只写 selected，补的话被静默丢掉——用户打了字却等于没打，是这层最不该有的失败。
          //
          // 单选不拼：那里的 `answer` 就是**选中项本身**（通道的既有语义，见 `UserAnswer.answer`），
          // 拼上去会写成「用户选择：方案 B（补充：b）」。测试钉住这条，是因为第一版真的这么写了。
          const 补 = input.multiSelect === true ? (ans.answer ?? '').trim() : ''
          return { kind: 'success', output: `用户选择：${ans.selected.join('、')}${补 === '' ? '' : `（补充：${补}）`}` }
        }
        return { kind: 'success', output: ans.answer || '(无回答)' }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
