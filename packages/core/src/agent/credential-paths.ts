/**
 * 凭据类路径的短名单 + bash 参数里的凭据判定（`spec/policy.md` 刀60 / issue #30 / #50）。
 *
 * **为什么单独成模块**：`policy.ts` 撞 800 行红线，而这段是「路径形状判定」的纯逻辑（不依赖 policy 的
 * 档位/ask 机制），搬家既不改变语义也让 policy 留出预算（同 `bash-command-scan.ts` 的拆法）。
 *
 * **两个门共用一份口径**：bash 的凭据门（本模块）与路径工具的门（policy 直接 `凭据类路径.test`）
 * 必须是同一个短名单——两处各写一份必然漂，这正是 issue #30 的成因。
 */
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { isWithinDir } from './bash-escape.ts'
import type { 命令段 } from './bash-command-scan.ts'

/**
 * 凭据类路径的短名单（刀60）：**跨根读也拒**的那一类。
 *
 * 为什么单独一份而不是复用 `git-commit.ts` 的 `SENSITIVE_RE`：那边管的是「别把密钥提交进 git」
 * （所以它放行 `*.example` / `fixtures/`），这边管的是「别让模型把它读进上下文」——口径不同，
 * 混用会把 `fixtures/id_rsa` 这种测试样本也放出去。名单本身刻意保守（只列没有正当阅读理由的）：
 * 私钥族、云厂商/容器/K8s 凭证目录、`.env*`、`.netrc` / `.npmrc` / `.pgpass`、以及常见密钥扩展名。
 */
export const 凭据类路径 =
  /(^|\/)(\.ssh|\.aws|\.gnupg2?|\.docker|\.kube|\.config\/gcloud)(\/|$)|(^|\/)(\.env(\.[^/]*)?|\.netrc|\.npmrc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials(\.[^/]*)?|\.?secrets?(\.[^/]*)?)(\/|$)|[^/]*\.(pem|key|p12|pfx|keystore)$/iu

/** 凭据判定：deny = 静态确定的跨根凭据路径；ask = 形状像但静态判不了（变量/命令替换）。 */
export type 凭据判定 =
  | { kind: 'deny'; 绝对: string }
  | { kind: 'ask'; token: string }

/**
 * 展开**已知变量**（只认 `HOME` / `PWD`，issue #50）：`$HOME` / `${HOME}` / `$PWD` / `${PWD}`。
 * 返回 `undefined` = 仍含其它变量/命令替换（静态不可知，交调用方 fail-closed）。
 *
 * 为什么只认这两个：它们是路径语义（家目录、当前目录），展开是确定的；其它变量（`$SECRET_DIR`）
 * 的值不在策略可见范围里，猜就是错——`${…}` 里套命令替换更是不可判。
 */
function 展开已知变量(token: string, 基点: string): string | undefined {
  const 表: Readonly<Record<string, string>> = { HOME: homedir(), PWD: 基点 }
  let 剩余 = token
  for (const [名, 值] of Object.entries(表)) {
    剩余 = 剩余.replace(new RegExp(`\\$\\{${名}\\}|\\$${名}(?![A-Za-z0-9_])`, 'g'), 值)
  }
  return /[$`]/.test(剩余) ? undefined : 剩余
}

/** `~` / `~/x` 展开（argv 里的路径没经过 shell，`~` 还是字面量）。 */
function 展开家目录(token: string): string | undefined {
  if (token === '~') return homedir()
  if (token.startsWith('~/')) return join(homedir(), token.slice(2))
  return undefined
}

/**
 * 段 / 层 / 递归地找**凭据类路径**（issue #30 / #50）。
 *
 * - 已知变量与 `~` 先展开，再走「命中短名单**且跨出可及根** ⇒ deny」的既有口径；
 * - 仍含未知变量/命令替换时：**形状像凭据就 ask**（静态判不了不静默放行；`$SECRET_DIR/.ssh/id_rsa`），
 *   形状不像（`$SOME_DIR/notes.txt`）则与改动前一致地不看。
 * - 界内不拦：项目自己的 `.env` / `*.key` 是正常开发对象（与路径工具同一口径）。
 */
export function 判定凭据路径(
  段s: readonly 命令段[],
  可及根: readonly string[],
  基点: string,
): 凭据判定 | undefined {
  const 走 = (列表: readonly 命令段[]): 凭据判定 | undefined => {
    for (const s of 列表) {
      for (const 层 of s.层) {
        for (const token of 层) {
          if (token === '' || token.startsWith('-')) continue
          const 变量后 = 展开已知变量(token, 基点)
          if (变量后 === undefined) {
            // 静态不可知：只要形状像凭据就 fail-closed（ask），否则不误伤。
            if (凭据类路径.test(token)) return { kind: 'ask', token }
            continue
          }
          const 文本 = 展开家目录(变量后) ?? 变量后
          const 绝对 = isAbsolute(文本) ? 文本 : resolve(基点, 文本)
          if (!凭据类路径.test(绝对)) continue
          if (可及根.some((根) => isWithinDir(根, 绝对))) continue
          return { kind: 'deny', 绝对 }
        }
      }
      const 内 = 走(s.内层)
      if (内 !== undefined) return 内
    }
    return undefined
  }
  return 走(段s)
}

/**
 * **从一段命令文本里认凭据路径**（给「语法不是 bash」的命令面用，`T-03` 的 PowerShell）。
 *
 * 为什么不能直接用 `凭据类路径.test(命令)`：那条正则要求路径**从行首或 `/` 开始**（它是给「一个路径字符串」
 * 用的）；命令文本里路径前面通常是空格或引号（`Get-Content .ssh/id_rsa`、`Copy-Item ".env" D:\x`），
 * 而且 Windows 用**反斜杠**分隔 ⇒ 直接套会整条漏判。
 *
 * 做法：先把 `\` 归一成 `/`，再用同一份短名单的**项目名**匹配（边界放宽到空白/引号/等号/分号/括号）。
 * **偏严**：宁可多拒一条（多问一句），也不放过一次读私钥——与 `凭据类路径` 同一条口径。
 */
const 前界 = String.raw`(^|[\s"'=;:(\[{,/\\])`
const 后界 = String.raw`([/\s"';,)\]}]|$)`
const 凭据名 = String.raw`\.ssh|\.aws|\.gnupg2?|\.docker|\.kube|\.config/gcloud|\.env(\.[^\s"']*)?|\.netrc|\.npmrc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials(\.[^\s"']*)?|\.?secrets?(\.[^\s"']*)?`
/** 目录名（`.aws` 后面还可能再接一层 `credentials`）——边界放宽容纳 `/`。 */
const 目录名 = String.raw`\.ssh|\.aws|\.gnupg2?|\.docker|\.kube|\.config/gcloud`
const 凭据文本正则 = new RegExp(
  // 目录形态：`C:/Users/a/.aws/credentials`（`.aws` 后面还有子路径，所以边界是「/ 或结尾都行」）
  String.raw`(?:${前界})(?:${目录名})/|(?:${前界})(?:${凭据名})(?:${后界})|[^\s"']+\.(?:pem|key|p12|pfx|keystore)(?:${后界})`,
  'iu',
)

/**
 * 从一段命令文本里认凭据路径（见上面注释：给「语法不是 bash」的命令面用）。
 * 先把 `\` 归一成 `/`（Windows 分隔符），再按「短名单项目名 + 宽松边界」匹配。
 */
export function 疑似凭据文本(文本: string): boolean {
  return 凭据文本正则.test(文本.replace(/\\/gu, '/'))
}
