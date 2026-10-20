/**
 * 工具名常量（单一来源，防改名静默失效）。
 * 消费方（policy / tool-dispatch / request-step / runner 装配）不再手写字面量——
 * 工具改名只改这里；谁硬编码 'read_file' 谁就在 toolName 变更时悄悄失效。
 */
export const READ_FILE = 'read_file'
export const WRITE_FILE = 'write_file'
export const BASH = 'bash'
export const EDIT = 'edit'
export const GREP = 'grep'
export const GLOB = 'glob'
export const SUBAGENT = 'subagent'
export const REMEMBER = 'remember'
export const RECALL = 'recall'
export const FORGET = 'forget'
export const LSP = 'lsp'
export const VERIFY_WORK = 'verify_work'
export const DECLARE_UNVERIFIABLE = 'declare_unverifiable'
export const TODO_WRITE = 'todo_write'
export const ASK_USER_QUESTION = 'ask_user_question'
export const WEB_FETCH = 'web_fetch'
export const MULTIEDIT = 'multiedit'
export const SESSION_SEARCH = 'session_search'
export const ENTER_PLAN_MODE = 'enter_plan_mode'
export const EXIT_PLAN_MODE = 'exit_plan_mode'
export const GOAL = 'goal'
/** 会话工作目录切换（`G3-43`，spec/session-working-directory.md）。 */
export const WORKING_DIRECTORY = 'working_directory'
export const TASK_STOP = 'task_stop'
/** 异步任务的**唯一查询入口**（归一 task_output/subagent_query/member_result，2026-09-13）。 */
export const TASK_LIST = 'task_list'
export const WORKFLOW = 'workflow'
export const SUBAGENT_STOP = 'subagent_stop'
export const SUBAGENT_SEND = 'subagent_send'
export const ESCALATE = 'escalate'
/** 代码结构图查询（spec/code-graph.md）：派生索引的只读查询面。 */
export const REPO_GRAPH = 'repo_graph'
export const SKILL = 'skill'
/** computer use（`@trycua/cua-driver` 原生提供方，spec/mcp-client.md 演进节）：工具名前缀。 */
export const CUA_TOOL_PREFIX = 'cua_driver__'
/** Agent Teams（spec/agent-team.md）：对等协作工具面（team/names.ts 就近定义，此处转出防散落）。 */
export {
  SPAWN_TEAMMATE,
  SEND_MESSAGE,
  READ_MESSAGES,
  LIST_AGENTS,
  WAKE_MEMBER,
  WAIT_AGENT,
  INTERRUPT_AGENT,
  DISMISS_MEMBER,
  TEAM_TASK_CREATE,
  TEAM_TASK_LIST,
  TEAM_TASK_GET,
  TEAM_TASK_UPDATE,
  TASK_REPORT,
} from '../team/names.ts'
