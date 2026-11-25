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
      '向用户提问。**只用于**用户拥有的选择（偏好/取舍/授权）或探索也答不出的实质性歧义；' +
      '能从仓库/环境查到的先查，对话层的「你是什么意思」直接用文本问，别弹选项。' +
      '有明确候选时用 options（单选或 multiSelect，2–4 个真实互斥项，推荐项排第一并标「推荐」）；否则自由文本 question。用户答后继续。',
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
      // 参数校验（2026-10-31，上游 wave `454a92b17`）：此前空 label 能过、形状不对的 option 被
      // `filter` **静默丢弃**——用户能选的项悄悄变少，模型却以为选项都在（沉默比报错危险）。
      // 现在**一次报全所有违规项**（模型一轮改对），且**不**在参数不合法时去打扰用户。
      const 违规: string[] = []
      const options: { label: string; description?: string }[] = []
      if (input.options !== undefined && !Array.isArray(input.options)) {
        违规.push('options 必须是数组')
      } else if (Array.isArray(input.options)) {
        input.options.forEach((raw, i) => {
          if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
            违规.push(`options[${i}] 必须是对象`)
            return
          }
          const { label, description } = raw as { label?: unknown; description?: unknown }
          if (typeof label !== 'string') 违规.push(`options[${i}].label 必须是字符串`)
          else if (label.trim() === '') 违规.push(`options[${i}].label 不能为空`)
          if (description !== undefined && typeof description !== 'string') {
            违规.push(`options[${i}].description 必须是字符串`)
          }
          if (typeof label === 'string' && label.trim() !== '' && (description === undefined || typeof description === 'string')) {
            options.push({ label, ...(description !== undefined ? { description } : {}) })
          }
        })
      }
      if (违规.length > 0) {
        return { kind: 'error', message: `${ASK_USER_QUESTION}: 参数不合法——${违规.join('；')}` }
      }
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
