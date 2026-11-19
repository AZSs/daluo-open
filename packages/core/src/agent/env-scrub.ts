/**
 * 子进程环境脱敏（spec/sandbox.md 演进「子进程环境」，S-07 / dsh `scrubbedParentEnv()`）。
 *
 * **缺陷对象**：bash 前台 `execFile` 与后台 `spawn` 此前**都不传 `env`** ⇒ 子进程继承**完整父环境**——
 * 包括 `DALUO_LLM_API_KEY` 这类（实测：父进程里有、子进程 `printenv` 就能读到）。
 * dsh 的纪律：「Never hand untrusted output the ambient environment or predictable paths」
 * （`F-dsh-sirius.md:167-174`）。
 *
 * **与 `memory/scrub.ts` 不是一回事**：那是**记忆写入前**的敏感内容过滤（对齐天枢 memory-scrub），
 * 不管子进程环境；这里是**发给子进程前**摘掉敏感变量。
 *
 * **为什么只 drop、不做 tombstone**（dsh 会补一条空值覆盖）：空串与「未设」在某些工具里语义不同
 * （`no_proxy=''` 会让 curl 走代理、`FOO=''` 会让 `[ -n "$FOO" ]` 为假但 `env` 里仍看得见它），
 * 而本仓今天**没有**需要「变量在场但为空」的场景 ⇒ 只做最小的那一步（删掉），并在 spec 里写明这条差异。
 */
export interface SensitiveEnvPattern {
  /** 模式名（审计用）。 */
  name: string
  /** 匹配**变量名**（不匹配值）。 */
  test: (name: string) => boolean
  /** 为什么要摘它（**每条都要有理由**，防「一刀切」式脱敏混进来）。 */
  reason: string
}

/** 敏感变量名模式（对齐 dsh 四类 + issue #63 补的常见漏网形态；大小写不敏感）。 */
export const SENSITIVE_ENV_PATTERNS: readonly SensitiveEnvPattern[] = [
  { name: 'key', test: (n) => /KEY/i.test(n), reason: 'API/SSH/签名密钥（DALUO_LLM_API_KEY 等）' },
  { name: 'secret', test: (n) => /SECRET/i.test(n), reason: '客户端密钥/共享密钥' },
  { name: 'token', test: (n) => /TOKEN/i.test(n), reason: '访问令牌（GH_TOKEN/GITHUB_TOKEN 等）' },
  { name: 'password', test: (n) => /PASSWORD/i.test(n), reason: '口令（DB_PASSWORD 等）' },
  // issue #63：`*KEY*/*SECRET*/*TOKEN*/*PASSWORD*` 漏掉的常见凭据名。
  // **PAT 的边界**：`(^|_)PAT(_|$)` —— 裸 `PAT` 子串会误伤 `PATH`（每个子进程都要用）；
  // `GITHUB_PAT`/`GH_PAT` 命中，`PATH`/`AUTHORIZED_KEYS_PATH` 不命中。
  { name: 'pat', test: (n) => /(^|_)PAT(_|$)/i.test(n), reason: '个人访问令牌（GITHUB_PAT/GH_PAT 等）' },
  { name: 'credential', test: (n) => /CREDENTIAL/i.test(n), reason: '凭据包/凭据 JSON（AWS_CREDENTIALS 等）' },
  // `AUTH` 只认 `_AUTH` / `AUTH_` 两种边界：`AUTHORIZED_KEYS_PATH` 这类合法配置不许被误摘。
  { name: 'auth', test: (n) => /(^|_)AUTH(_|$)/i.test(n), reason: '平台/仓库认证（NPM_CONFIG__AUTH、BASIC_AUTH 等）' },
]

/**
 * **值形状**敏感模式（issue #63）：名字完全不带敏感词、但值里就写着凭据——典型是
 * `DATABASE_URL=postgres://user:pass@host/db`。按名字扫永远扫不到，只能看值。
 */
export const SENSITIVE_VALUE_PATTERNS: readonly { name: string; test: (值: string) => boolean; reason: string }[] = [
  {
    name: 'url-credentials',
    test: (值) => /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i.test(值),
    reason: 'URL 里带 user:pass@（DATABASE_URL / REDIS_URI 等连接串）',
  },
]

/** 显式放行清单（`DALUO_BASH_ENV_PASSTHROUGH=A,B`）：名字命中敏感模式但**确实需要**传给子进程时用。 */
export const ENV_PASSTHROUGH_VAR = 'DALUO_BASH_ENV_PASSTHROUGH'

/**
 * 给**任意子进程**用的 env：在父环境基础上摘掉敏感变量（名字命中 `SENSITIVE_ENV_PATTERNS`）。
 * `env` 可注入（判据直喂真形状）；`passthrough` 可注入（缺省读 `DALUO_BASH_ENV_PASSTHROUGH`）。
 */
/**
 * **授权源接缝**（S-01，`spec/authorization.md`）：装配方把「当前生效的授权视图」注进来，
 * `scrubbedParentEnv` 据此把**被显式放行**的敏感变量要回来。
 *
 * 为什么用模块级接缝而不是参数：`bashTool` 与 `backgroundRegistry` 都是**模块级单例**
 * （进程级共享，与 `setSandboxProbe`/`setRgProbe` 同款先例），调用点拿不到「这次运行是谁在跑」。
 * 而授权是**用户级决定**（读一次设置、进程内不变）⇒ 一个进程一份视图是正确粒度。
 *
 * **优先级**：显式传参（判据注入）> 授权源 > `DALUO_BASH_ENV_PASSTHROUGH` 环境变量。
 * 环境变量那条保留为**逃生门**（宿主没接授权面时仍可用，S-07 的既有口径不变）。
 */
let 授权放行源: (() => readonly string[]) | undefined

/** 装/卸授权源（卸 = `undefined`；测试之间必须还原，防串台）。 */
export function setEnvPassthroughSource(fn: (() => readonly string[]) | undefined): void {
  授权放行源 = fn
}

/**
 * 给**任意子进程**用的 env：在父环境基础上摘掉敏感变量（名字命中 `SENSITIVE_ENV_PATTERNS`）。
 * `env` 可注入（判据直喂真形状）；`passthrough` 可注入（缺省读**授权源** + `DALUO_BASH_ENV_PASSTHROUGH`）。
 */
export function scrubbedParentEnv(
  env: NodeJS.ProcessEnv = process.env,
  passthrough?: readonly string[],
): NodeJS.ProcessEnv {
  const 来源 = passthrough ?? [...(授权放行源?.() ?? []), ...(env[ENV_PASSTHROUGH_VAR] ?? '').split(',')]
  const 放行 = new Set(来源.map((s) => s.trim()).filter((s) => s !== ''))
  const out: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(env)) {
    if (放行.has(name)) {
      out[name] = value
      continue
    }
    if (SENSITIVE_ENV_PATTERNS.some((p) => p.test(name))) continue
    // 名字干净但值是「带凭据的 URL」也摘（issue #63；值可能 undefined，只对字符串判）
    if (typeof value === 'string' && SENSITIVE_VALUE_PATTERNS.some((p) => p.test(value))) continue
    out[name] = value
  }
  return out
}
