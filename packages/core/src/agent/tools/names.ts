/**
 * 工具名常量（单一来源，防改名静默失效）。
 * 消费方（policy / tool-dispatch / request-step / runner 装配）不再手写字面量——
 * 工具改名只改这里；谁硬编码 'read' 谁就在 toolName 变更时悄悄失效。
 */
export const READ_FILE = 'read'
/** 请求界面打开文件/行号（issue #89；不读内容）。 */
export const OPEN_FILE = 'open_file'
/** 把工作区里的文件**交付给用户**（`T-02`）：界面收到后预览/下载，工具不返回内容。 */
export const SEND_FILE = 'send_file'
export const WRITE_FILE = 'write'
export const BASH = 'bash'
/** Windows 上的命令面（`T-03`：没有 Git Bash 时的 PowerShell）。 */
export const POWERSHELL = 'powershell'
export const EDIT = 'edit'
export const GREP = 'grep'
export const GLOB = 'glob'
export const SUBAGENT = 'subagent'
export const REMEMBER = 'remember'
export const RECALL = 'recall'
export const FORGET = 'forget'
export const LSP = 'lsp'
export const VERIFY_WORK = 'verify_work'
/** 结构化评审发现（`spec/code-review.md`）：给渲染层的 `data.findings`，不靠散文。 */
export const REPORT_FINDINGS = 'report_findings'
/** 按需 Playwright 的网页驱动（`spec/verify.md` §3）：驱动一次改动并留截图证据。 */
export const WEB_VERIFY = 'web_verify'
/** Playwright `_electron` 的桌面驱动（`spec/verify.md` §3）：驱动桌面应用并截图。 */
export const DESKTOP_VERIFY = 'desktop_verify'
export const DECLARE_UNVERIFIABLE = 'declare_unverifiable'
export const TODO_WRITE = 'todo_write'
export const ASK_USER_QUESTION = 'ask_user_question'
export const WEB_FETCH = 'web_fetch'
/** Code Mode：一个脚本编排多个只读工具（`R-01`，spec/repl-tool.md）。 */
export const REPL = 'repl'
/** 联网搜索（`T-01`，spec/web-fetch.md 演进节「模式 2 落地」）：只在配了搜索端点时注册。 */
export const WEB_SEARCH = 'web_search'
export const MULTIEDIT = 'multiedit'
export const SESSION_SEARCH = 'session_search'
export const DOCS_SEARCH = 'docs_search'
/** 按 seq 读回会话原文（`P0-5`：压缩/裁剪遮蔽后的可寻址回查）。 */
export const SESSION_READ = 'session_read'
/** 工具组按需激活的元工具（`V-07`，spec/tool-groups.md）：只在配置了 `DALUO_TOOL_GROUPS` 时注册。 */
export const LOAD_TOOLS = 'load_tools'
export const ENTER_PLAN_MODE = 'enter_plan_mode'
export const EXIT_PLAN_MODE = 'exit_plan_mode'
export const GOAL = 'goal'
/** 会话工作目录切换（`G3-43`，spec/session-working-directory.md）。 */
export const WORKING_DIRECTORY = 'working_directory'
export const TASK_STOP = 'task_stop'
/** 异步任务的**唯一查询入口**（归一 task_output/subagent_query/member_result，2026-09-13）。 */
export const TASK_LIST = 'task_list'
/** 工作树（`P2` 编排类工具）：list/add/remove 并行隔离的工作树。 */
export const WORKTREE = 'worktree'
/** 通知（`P2` 编排类工具）：长任务收尾时提醒人。 */
export const NOTIFY = 'notify'
/** 监视（`P2` 编排类工具）：等一个文件出现变化（mtime/size）。 */
export const MONITOR = 'monitor'
/** 回合让出等待（`P2`）：阻塞等后台任务完成或超时让出（替代模型侧轮询）。 */
export const TASK_WAIT = 'task_wait'
export const WORKFLOW = 'workflow'
export const SUBAGENT_STOP = 'subagent_stop'
export const SUBAGENT_SEND = 'subagent_send'
export const ESCALATE = 'escalate'
/** 代码结构图查询（spec/code-graph.md）：派生索引的只读查询面。 */
export const REPO_GRAPH = 'repo_graph'
export const SKILL = 'skill'
/** computer use（`@trycua/cua-driver` 原生提供方，spec/mcp-client.md 演进节）：工具名前缀。 */
export const CUA_TOOL_PREFIX = 'cua_driver__'

/**
 * **改名前的旧名**（2026-12：`read_file`→`read`、`write_file`→`write`，向单字命名对齐）。
 *
 * 只用于**读旧数据**：旧会话日志里的 tool-call、用户 `permission.rules` 里手写的旧名、
 * 旧技能的 `allowed-tools`、旧 `DALUO_TOOL_GROUPS` 声明。它们**不再注册**——新调用一律用规范名。
 *
 * 为什么必须留：`write_file` 是**会改文件**的工具名。旧日志里认不出它 ⇒ 完成门的「改过文件要
 * 独立验证」会静默失效；用户写的 `deny write_file` 旧规则认不出新名 ⇒ 直接绕过权限。
 */
export const LEGACY_READ_FILE = 'read_file'
export const LEGACY_WRITE_FILE = 'write_file'

const LEGACY_ALIASES: Readonly<Record<string, string>> = {
  [LEGACY_READ_FILE]: READ_FILE,
  [LEGACY_WRITE_FILE]: WRITE_FILE,
}

/** 旧名 → 规范名（认不出的原样返回）。用在**读事件 / 读配置**这一侧，不要用在写路径。 */
export function 规范工具名(name: string): string {
  return LEGACY_ALIASES[name] ?? name
}
// Agent Teams 的 13 个工具名常量已随引擎拆出（第 7 刀，@daluo/team 的 src/names.ts）——
// core 侧零消费（policy/文件门只认 bash/edit 等内核工具名），契约跟搬不留垫印。
