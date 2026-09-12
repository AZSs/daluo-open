/**
 * 团队工具名常量（单一来源，防改名静默失效——对齐 tools/names.ts 的做法）。
 * 就近放在 team/ 下：Tools 层引用它，tools/names.ts 再转出统一出口。
 */
export const SPAWN_TEAMMATE = 'spawn_teammate'
export const SEND_MESSAGE = 'send_message'
export const LIST_AGENTS = 'list_agents'
export const WAKE_MEMBER = 'wake_member'
export const DISMISS_MEMBER = 'dismiss_member'
export const MEMBER_RESULT = 'member_result'
export const WAIT_AGENT = 'wait_agent'
export const INTERRUPT_AGENT = 'interrupt_agent'
export const READ_MESSAGES = 'read_messages'
export const TEAM_TASK_CREATE = 'team_task_create'
export const TEAM_TASK_LIST = 'team_task_list'
export const TEAM_TASK_GET = 'team_task_get'
export const TEAM_TASK_UPDATE = 'team_task_update'
export const TASK_REPORT = 'task_report'
