# 首次体验（onboarding）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考实读：claudecode（`interactiveHelpers.tsx` / `Onboarding.tsx` / `services/api/errors.ts`）、codex（`tui/src/onboarding/` / `cli.rs` login）、dsh（`credentials-local` / `ui-settings-models`）、sirius（`cli/cmd/setup.ts` / `provider.ts` env 自动点亮）。

## Problem Statement

daluo 此前**没有首次体验设计**：用户拿到产品后唯一路径是「自己创建项目根 `.env`、手写三个变量名」。实况：

| 场景 | 修复前 |
|---|---|
| 没配 key 跑 `daluo run "..."` | 输出 **27 行**，其中 25 行是 zod 内部 JSON（`"code":"invalid_type"`、`"received undefined"`），有用的 hint 被淹在最后 |
| 用户级配置 | **不存在**——每换一个项目都要重配 |
| 引导 | 无 |
| 目录信任 | 无 |

对照四家（实读结论）：codex 装完跑 `codex` 即自动进引导（选登录 + 信任目录）；dsh 跑 `npx dsh web` 后 UI 弹引导；sirius 的 `sirius setup` 存在但**无任何代码路径自动调用**（用户裸跑撞 `no providers found`）。**daluo 比三家都差，且差得最远的不是"缺引导"，是"用户根本走不通"**。

## 用户故事

- 作为第一次在这台机器上用大罗的开发者，我要在引导里一次把 LLM 凭证填对，以便 `daluo serve` / `daluo run` 直接能跑，而不是「填完之后起服务才被告知某个字段非法」。

（这条来自 2026-11-28 的真实现场：用户在 `daluo config` 里把 **API Key 粘进了「API 地址」那一栏**，
引导照单全收并保存，直到 `daluo serve` 才炸「配置有误：非法值 DALUO_LLM_BASE_URL」。）

## 验收场景

- AC-1：假设用户在「API 地址」栏粘了 API Key（`sk-` 开头），则**当场**提示「这看起来是 API Key，Key 填在下一行」并**重问**，最终存的是改对的值；连续三次不合格则取消且**不写配置**。
- AC-2：假设地址缺协议、是 `https://`（无主机）或不是 URL，则拒并给出可照做的说法；假设在「API Key」栏粘了 `http(s)://` 地址，则反过来说明「地址填在上一行」。

## 关键决策

### 1. 错误提示人话化（批次1）

zod 报错对用户无意义。`classifyCliError` 增 `message` 字段（覆盖 `error.message`），用 `zodIssuesToUserMessage()` **只认 zod 的 `issues` 结构**（不 parse 字符串）：

- 区分「**没配**」（`invalid_type` + `received undefined`）与「**配了但非法**」
- 列出**具体项名**——可操作，而非"配置有误"一句

实测：**27 行 → 2 行**，且能直接照做。

### 2. 用户级配置 + 优先级链（批次2）

`<configHome>/config.json`（`XDG_CONFIG_HOME` 或 `~/.config` + `daluo`，mode `0600`），存 LLM 三键。

**优先级链**（对齐 sirius 的 env 自动点亮 + dsh 的 credentials 分层）：

```
process.env  >  用户配置  >  项目 .env
```

- **env 最高**：CI / 临时覆盖 / 已用 env 配好的用户不被顶掉。
- **用户配置 > 项目 .env**：用户级意图更强（"我配一次，到处能用"）。
- 三者混合来源正确合并（如 env 给 key、用户配置给 base_url）。

**容错**：配置文件不存在/损坏 → 空对象（**不抛**）——手改坏一份配置不该让 CLI 完全不可用（对齐 claudecode 的 `wouldLoseAuthState` 思路：配置读取的鲁棒性直接影响可用性）。

**保存凭证 = 读-合并-写**：引导 / `daluo config` 保存三键（及窗口）时必须全量合并既有配置
（`{ ...existing, ... }`），保留 `trustedDirs` 等其余字段——否则 `daluo run --trust "..."` 在无凭证时
先把目录记入 config.json，随后的引导保存只写三键就把信任记录抹掉，同一目录下次又要重新弹信任确认。

### 3. 引导：自动触发 + 已配则跳过（批次2）

`ensureCredentials()` 的触发条件（对齐 codex `should_show_onboarding` 自动触发 + sirius env 自动点亮）：

| 条件 | 行为 |
|---|---|
| 三键**已配齐**（env / 用户配置 / .env 任一来源） | **完全不打扰**（连输入都不读） |
| 三键不全 + **TTY** | 引导：问三项，写用户配置 |
| 三键不全 + **非 TTY**（管道/CI） | **不引导、不挂起** → 交给原 fail-loud |

> 非 TTY 不引导是对齐 claudecode「非交互路径显式 throw」的做法——CI 里挂在交互 prompt 上比报错更糟。

引导细节：
- `base_url` / `model` 给**默认值**（回车即用），只有 API Key 必填——降低首次门槛（对齐 sirius setup 的 provider 默认）。
- 没填 Key → 不保存、不报错，提示可稍后 `daluo config`（对齐 sirius setup 的「Setup cancelled. Run 'sirius setup' anytime」）。
- 提示走 **stderr**，不污染 stdout 的结果输出。
- 放在 `chat`/`tui`/`run` **之前**，但 `ls`/`config` **先放行**——`ls` 不需要 LLM 凭证，不该被引导拦。

### 4. `daluo config`（显式重配）

已有值时回车保留；提示中含「已设置，回车保留」（API Key 不回显）。

## 与上游的取舍

| 上游做法 | daluo | 理由 |
|---|---|---|
| codex/cld 的 OAuth 登录 | **不做** | daluo 面向 API key 型 provider（OpenAI 兼容），无 OAuth 服务端 |
| sirius 的 75+ provider 选择 | **不做** | daluo 单 provider（OpenAI 兼容），问 base_url 即可 |
| claudecode 的主题选择 / 终端配置 / preflight | **不做** | 产品壳层，当前排低优先级 |
| sirius 的 env 自动点亮 | **做** | 零配置路径，收益最大 |
| codex 的自动触发引导 | **做** | 核心 |

### 5. 目录信任（批次3）

`ensureTrust()`：首次在陌生目录运行时确认。**防的是真实攻击面**（不是形式主义）：

- 项目级 `.daluo/skills/<name>/SKILL.md` 会**自动列进模型视野**（listing），模型可能加载并照做；
- 项目 `.daluo/memory.jsonl` 会被**自动 recall 注入**上下文；
- 项目 `.env` 可设 `DALUO_PROFILE` 等配置。

即 `git clone <陌生仓库> && daluo run ...` 等于让仓库内容进入 agent 决策链。

**与 policy profile 的关系**（对齐 claudecode 的区分）：

| | 管什么 |
|---|---|
| `policy profile`（已有） | **工具执行权限**——放行能不能自动 |
| `trust`（本批次） | **安全边界**——这个目录的东西能不能被读进来 |

两者正交：profile 是 `danger-full` 也不代表该信任目录（claudecode 同样明确 `bypassPermissions` 不能绕过 trust）。

**设计要点**：
- **信任粒度 = git 仓库根**（子目录共享，对齐上游）——非 git 目录用自身。
- **父目录信任对子目录生效**（`isTrusted` 前缀匹配）。
- **状态存用户级配置**（`~/.config/daluo/config.json` 的 `trustedDirs`），**绝不放项目内**——放项目里等于让陌生仓库自己签发信任状，防线归零（claudecode 也存 `~/.claude.json`）。
- **非 TTY 不弹**（对齐上游非交互不挂起）；`--trust` flag 供 CI 显式声明。
- **拒绝 → 干净退出**（exit 0，同上游 trust 的拒绝语义）。
- 问答 EOF/中断 → **fail-safe 拒绝**。

### 6. README（批次3）

覆盖安装、快速开始、配置（三种方式与优先级）、命令、能力概览、开发命令。

## Out of Scope

- OAuth / 多 provider 选择 / 主题与终端配置
- 遥测埋点（claudecode 的 `tengu_onboarding_step` 等）
- 项目级 checklist（claudecode 的 `/init` 提示 + 「最多烦 4 次」自动消隐）

## Testing 判据

`test/user-config.test.ts`（14 例）+ `test/onboarding.test.ts`（10 例）+ `test/errors.test.ts`（+5 例）：

- **优先级链**：三者皆无 / 仅用户配置 / 仅 .env / env 覆盖两者 / 用户配置覆盖 .env / 混合来源合并
- **配置读写**：不存在 / 损坏 / 往返 / 自动建父目录 / 空字段不落盘
- **引导**：已配齐不打扰（env 与用户配置两来源）/ TTY 引导并写入 / 回车用默认 / 无 Key 不保存 / 非 TTY 不挂起 / EOF 不炸 / 部分配置仍引导
- **错误文案**：不含 zod 内部 JSON / 缺哪列哪 / 非法值指出 / 非 config 类不改动（回归）
