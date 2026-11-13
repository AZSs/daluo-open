/**
 * 给外部 agent 子进程的环境：**白名单**，不是黑名单。
 *
 * **为什么不复用 core 的 `scrubbedParentEnv()`**（`packages/core/src/agent/env-scrub.ts`）：
 * 插件包必须**运行时零依赖**——`packages/plugin-codewave-gateway/src/index.ts:17-18` 写死了这条
 * （「插件要能被任意已安装的大罗以绝对路径 import，不能依赖 `@daluo/*` 的包解析」）。所以本包
 * import 不到它，只能自带一份。两份不会打架：那一份管的是 **bash/MCP 子进程**（黑名单，摘 `*KEY*`
 * 等四类），这一份管的是**外部 agent 产品**（白名单，只放行产品自己要用的名字）。
 *
 * **为什么这里是白名单**：外部 agent 会替我们跑几十分钟、写文件、出网，它是最不该拿到宿主环境
 * 的那类子进程。黑名单的风险是「漏掉一个没想到的敏感名就泄漏」（`DALUO_LLM_API_KEY` 只因为名字里
 * 带 KEY 才被摘掉——换个名字就漏）。白名单反过来：没列到的一律不给，`DALUO_*` 整个前缀因此
 * **天然**过不去，不需要我们记得去摘。
 *
 * **放行 `ANTHROPIC_*` / `CLAUDE_*` / `OPENAI_*` 的理由**：这些是**产品自己的**认证与配置面，
 * 不是大罗的密钥。摘掉它们会直接违背「原生认证是权威」这条契约（用户用 `ANTHROPIC_API_KEY`
 * 登录时，摘掉等于让外部 agent 静默失去认证）。
 */
export interface ExternalEnvOptions {
  /** 插件配置里显式给的额外环境（**最后**叠加，可以覆盖白名单值）。 */
  readonly extra?: Record<string, string> | undefined
  /** 父环境（判据直喂真形状）。缺省 `process.env`。 */
  readonly parent?: Record<string, string | undefined> | undefined
}

/** 精确放行的变量名（大小写不敏感比较）。 */
const EXACT_NAMES: readonly string[] = [
  // 进程基本运行面
  'PATH', 'HOME', 'USER', 'USERNAME', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD',
  // 临时目录（产品会往里写自己的状态）
  'TMPDIR', 'TEMP', 'TMP',
  // 语言与终端（产品输出本地化、着色判断）
  'LANG', 'TERM', 'COLORTERM',
  // Windows：缺了这几个连二进制都起不来
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
  'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA',
  // 代理（企业网络下不加就出不去）
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
]

/** 前缀放行（大小写不敏感）。 */
const PREFIXES: readonly string[] = [
  'ANTHROPIC_', // 产品自己的认证与端点
  'CLAUDE_',    // 产品自己的配置
  'OPENAI_',    // Codex 的认证与端点
  'CODEX_',     // Codex 自己的配置（CODEX_HOME / CODEX_EXECUTABLE 等）
  'XDG_',       // 用户目录约定（认证文件常落在这里）
  'LC_',        // 本地化
]

function allowed(name: string): boolean {
  const upper = name.toUpperCase()
  if (EXACT_NAMES.includes(upper)) return true
  return PREFIXES.some((prefix) => upper.startsWith(prefix))
}

/**
 * 产出交给外部 agent 子进程的 env。
 *
 * **顺序**：白名单筛出的父环境 → 显式 `extra` 覆盖。显式给的值**不再过白名单**——
 * 那是配置作者写下的，不是继承来的（与 DSH 的「显式 env 叠加在 scrub 之上」同款分工）。
 */
export function externalAgentEnv(options: ExternalEnvOptions = {}): Record<string, string> {
  const parent = options.parent ?? process.env
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue
    if (allowed(name)) out[name] = value
  }
  for (const [name, value] of Object.entries(options.extra ?? {})) out[name] = value
  return out
}
