# 授权账本（S-01：授权成为可枚举、可逐项撤销的对象）

> 状态：**accepted（实现验证 2026-09-22）**。来源：`spec/compat-security.md` §1/§2.1/§2.3 与 §3「该吸收」第 1 条
> （横向实读 12 家后的结论：真正的分野不在「有没有闸」，而在**授权是不是一个可撤销、有作用域、有来源的对象**）。
> 台账 `TODO.md` 的 `S-01`。

## Problem Statement

`spec/compat-security.md` §2.3 的 D2 面逐条实读给出的缺口原话是：

> **缺口**：没有「授权对象」这一层——授权散在**档位**与**规则**里，**不可枚举、不可逐项撤销**。

拆开是四条具体病症：

1. **数不出来**：用户/宿主想问「这个项目现在被授了什么权」，没有任何一处能回答（记忆那一份有账本，档位/规则/环境放行没有）。
2. **撤不掉**：会话内档位提升（`ProfileEscalation`）只能等进程结束；`DALUO_BASH_ENV_PASSTHROUGH` 只能改环境重开。
3. **没有作用域**：全部只有「持久」一种形态。pi 的实读表明「**仅本会话**」是**一等选项**——连**拒绝**都有
   「仅本会话」那一档（`pi/core/trust-manager.ts:66-96`，共 5 个选项）。
4. **没有来源**：决定写下去了，但**谁写的**（CLI / 运行期批准 / 旧键迁移）在账本里看不出来。

## 参考语义（实读，非二手）

| 参考 | 形态 | 我们吸收什么 |
|---|---|---|
| 天枢（二手，`spec/compat-security.md` §1） | 「授权总览页」：已知项目的记忆与其它三类授权**并列**，逐项可撤销 | **聚合视图**：一张表数得出来（`listAuthorization`） |
| pi（✓ 亲读，`pi/core/trust-manager.ts:66-96`） | **三态** `decision = true / false / **null（清除）**` × **两作用域**（持久 / 仅本会话） | 决定的第三种取值 **`null` = 清除**（回落缺省）；`session` 作用域 |
| ZCode（✓ 亲读） | 协议只有 `addRules`（撤销只在 UI）⇒ **协议层无法审计「谁撤了哪条」** | **明确不抄**：撤销与清除都是账本里的一等动作，且**留痕 + 带来源** |

## Solution

### 1. 对象模型（`packages/core/src/authorization/ledger.ts`，纯函数、不碰 IO）

```ts
type AuthorizationTarget =
  | { kind: 'memory'; scope: 'project'; project: string }   // 项目记忆
  | { kind: 'memory'; scope: 'global' }                     // 全局记忆（与上面是**两个**对象）
  | { kind: 'env'; name: string }                           // 敏感环境变量放行（S-07 的逃生门）
  | { kind: 'profile'; to: 'workspace' | 'danger-full' }    // 会话内档位提升

interface AuthorizationEntry {
  decision: 'allow' | 'deny' | null   // 三态：null = **显式清除**（回落缺省）
  scope: 'persistent' | 'session'     // 两作用域：session **不落盘**
  at: string
  source: { kind: 'cli' | 'runtime' | 'legacy' | 'unknown'; detail?: string }  // **谁写的**
  reason?: string
  history: AuthorizationEntry[]       // 只追加、只记真变化
}
```

**对象身份**：`authorizationKey(target)` 是唯一键（`memory:project:/w` / `memory:global` / `env:FOO` / `profile:workspace`）。
**按绝对路径**做项目身份（同一项目换相对写法不该变成两个对象——沿用 `G4-04` 的判据）。

### 2. 三条语义（判据直接钉这三条）

1. **三态**：`allow` 放行 / `deny` 拒 / **`null` 清除**（本层不表态 ⇒ 继续往外层看；都没有 ⇒ 回落缺省）。
   `null` 仍**落一条条目**（审计上「谁清除了」可见），但评估上与「没记过」等价。
2. **两作用域**：`session` 层**覆盖** `persistent` 层（更近的决定胜）；`persistedLedger()` 是
   「仅本会话**不落盘**」的**机械保证**——写设置前一律过它（不是靠调用方自觉）。
3. **来源**：每条决定带 `source`（`cli` = 用户命令 / `runtime` = 运行期批准 / `legacy` = 旧键迁移）。

### 3. 缺省按**对象类别**定（不是全局一个值）

| 类别 | 缺省 | 为什么 |
|---|---|---|
| `memory` | **放行** | 零回归：既有用户不会因为升级突然不能记（G4-04 的既有判据，不改） |
| `env` | **拒** | 敏感变量默认**不**进子进程（S-07 的口径）；放行是一条**显式**决定 |
| `profile` | **拒** | 档位提升缺省不生效（escalation 要用户批准） |

### 4. 存量迁移（`G4-04` 的账本是本模型的**前身**）

`memory/authorization.ts` 从「自己的账本」变成**通用账本上的记忆视图**：

- 新键 `authorizations`（`AUTHORIZATION_SETTING_KEY`）；旧键 `memoryGrants`（`MEMORY_GRANTS_SETTING_KEY`）
  作为 **legacy 只读源**并入（`source: { kind: 'legacy' }`），**新账本同键决定优先**。
- **不静默失效**：老用户此前撤销过的项目，升级后仍然被撤（迁移是读兼容，不是重写）。
- CLI `daluo memory ls|revoke|grant` 保留为**兼容入口**（写进新账本），总览指向 `daluo auth`。

### 5. 命令面（`daluo auth`）

```
daluo auth [ls] [--global|--project|--env]       # 缺省聚合；给 selector 只显示该对象
daluo auth grant|revoke|clear <对象> [--reason]   # 逐项：授权 / 撤销 / **清除**（回落缺省）
     --global | --project <路径>   → memory:global / memory:project:<路径>
     --env <名字>                  → env:<名字>（总览里顺带列出父环境里命中敏感模式的变量）
```

selector 至多一个；冲突/重复/缺值/未知参数 ⇒ exit 42（支持 `--flag=value`）。

退出码 0 成功 / 42 用法错误（与 `daluo memory`/`workspace`/`queue` 同款）。

## 与既有机制的边界（明确记）

- **不改 ask/deny 的判定顺序**：账本是「用户已表过态的决定」的存放处；policy 的 `deny` 硬规则（禁命令/逃逸）
  仍**优先于**任何账本决定——机器该拒的别推给账本。
- **不是安全边界**：账本管的是**授权**；真正的隔离仍是 OS 沙箱/容器（对齐 `S-05` 的定性）。
- **`profile` 的落盘形态**：档位提升是 `session` 作用域的典型用户，「持久化提升某档」**不做**（现状与上游都不做）。

## Testing Decisions

- `core/test/authorization/ledger.test.ts`：三态（含 `null` 清除）/ 两作用域覆盖 /
  `persistedLedger` 不落盘 / 来源 / 幂等留痕 / 脏值丢掉 / 按类别缺省 / 枚举（含缺省对象也叫得出名字）。
- `core/test/memory/authorization.test.ts`：既有 11 条**性质不变**迁到新模型（词面从 `granted: boolean`
  改为 `decision`），并新增**旧键兼容**一条（老用户撤销过 ⇒ 升级后仍被撤）。
- `cli/test/auth.test.ts`：`daluo auth ls/grant/revoke/clear` 真落设置（临时 `XDG_CONFIG_HOME` + 守卫）、
  旧 `daluo memory` 兼容、设置文件损坏 ⇒ fail-closed。
- **变异验证**：每条新判据都要有「塞违规样本 ⇒ 变红」的记录（见提交信息）。

## Out of Scope（本片不做，如实登记）

- **会话内写入方**：`session` 作用域在模型与评估链里成立，写入方 = 运行期 API 与 `profile` 提升
  （见「演进」节）；**chat/server 的「仅本会话放行 ask」选项**属 `S-02`（`options[]` 由请求方给出）。
- **档位/规则的规则化**（`G6-12` 命令策略语言化）：`bashRules`/`ask.commands` 仍是装配输入，未进账本。
  *2026-10-19 补记*：用户手写的规则表（`permission.rules`）已落地，但**有意不进账本**——账本记的是
  「对某个对象的决定」，规则是**模式**（`spec/permission-response.md` 的刀66 演进节取舍④）。
- **远端/多租户作用域**：只有「持久 / 仅本会话」两档（上游 pi 也只这两档）。

## 演进

> 这一节已迁出（2026-11）：正文见 `authorization-history.md`（同名小节）。

## 演进：授权条目的到期时刻（TTL，P1-10，2026-11-20）

P1-10 此前只落了「降档」（`revoke` 即回落），**TTL / 一次性授权 / 审计摘要**没做；且它自身的
「判不做」注里写明「至今没有真实调用信号」。本次先把**不需要猜产品决策的那半**落了：

- 账本条目加可选 `expiresAt`（ISO 字符串）：`evaluateAuthorization(view, target, now)` 遇到过期条目
  **当作本层没决定**，继续往外层看（回落类别缺省）⇒ 「临时提升」终于能**自动回落**，不需要重启进程。
  坏时间串按**已过期**处理（安全方向 fail-closed：不放行一条读不出到期时间的 allow）。
  续期（同决定 + 新到期）算**真变化**（落一条新留痕，审计看得见；否则 TTL 续不上而且 history 会撒谎）。
- `ProfileEscalation` 接 `ttlMs`（构造器可注入时钟，判据不靠 sleep）：`escalate(to,{ttlMs})` 写
  `expiresAt`；`profile` getter 用当前时钟评估 ⇒ 到期自动回落。`summary()` 给**审计摘要**
  （哪档、何时、谁批的、到期/已过期），并由 `escalate` 工具的 `action:'status'` 消费（模型/用户
  都能查「为什么权限回落了」）。
- 工具入口：`createEscalationTool(..., { ttlMs })`；CLI 从 env `DALUO_ESCALATION_TTL_MS`（正整数毫秒；
  坏值/空 = 不设 TTL，行为与改动前逐字相同）取。提升成功的回执会写明「N 秒后自动回落到 X」。
- **仍未做**：一次性授权（profile 是连续状态，「一次性」在工具级已由 `allow-once` 确认通道覆盖，
  profile 级没有自洽语义）；组织级审计出口（见 P1-71 的裁定）。
- 判据：`packages/core/test/authorization/ledger.test.ts`（过期/坏时间/续期/幂等）+
  `packages/core/test/agent/escalation.test.ts`（时钟注入到期回落、summary、tool 文案、env 旋钮、
  status 动作），共新增 5 例。
