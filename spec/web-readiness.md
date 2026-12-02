# 就绪探针 `/ready`：存活之外，再说一句「能不能干活」（不打模型）

> 状态：**accepted（2026-12-02）**。来源：下游审查清单 #7——编排侧想判「能不能干活」，daluo 只有恒返 `{ok:true}` 的
> `/health`。同日修订 `spec/b3-server-history.md` 的 `P1-77` 裁定（「就绪探针不做」）：它的前提「本仓没有部署工件」
> 已不成立——下游把 daluo 跑在 K8s 里。机检闸：`scripts/check-spec-scenarios.ts`。

## 要解决什么

K8s 的两种探针回答两个不同的问题：存活（liveness）决定**要不要重启**，就绪（readiness）决定**要不要给流量**。
把依赖检查塞进存活探针是常见错法——依赖一抖，编排器就把好好的容器重启一遍。daluo 今天只有存活：
`/health` 恒返 `{ok:true}`，实例「起来了但干不了活」（工作区没了、只读挂载、凭据不全）时只有业务调用 500 才知道。

参考分层取 LiteLLM 的做法（`docs/proxy/health`）：存活端点**不查任何依赖**；就绪端点免认证、**只回低细节**；
「模型能不能连通」是另一个要认证、会真打请求的端点。daluo 的对应物：`/health`（存活）、`/ready`（本片）、
`POST /provider/test`（真打一次模型，早已存在）。

## 决策

**`GET /ready`，免认证，查四件便宜的本地事实，不打模型：**

| 检查 | 查什么 | 失败时写的词 |
|---|---|---|
| `workspace` | 活动根存在且可读 | `missing` / `unreadable` |
| `sessions` | `<根>/.daluo/sessions` 建得出来且可写（`mkdir -p` 幂等，与首次 `/chat` 做的是同一件事） | `read-only` |
| `config` | 配置目录建得出来且可写（设置页要落盘） | `read-only` |
| `llm` | 模型凭据齐全：`loadLlmConfig(配置面 env)` 能解析，**或**用户配置里有可用的当前提供方（带 key） | `not-configured` |

- 全过 ⇒ `200 { status: 'ready', checks: { …每项 'ok' } }`；任一失败 ⇒ `503 { status: 'not_ready', checks: { …失败的写原因 } }`。
- **低细节**：响应不带绝对路径、不带 token、不带缺了哪个键——它免认证，谁都看得到。
- **不打模型**：`/ready` 没有任何网络调用。要判「模型通不通」用 `POST /provider/test`（要认证、真打一次、有成本）。
- **围栏**：与 `/health` 同款——路由上声明 `fence: 'readiness'`，对外模式下不判 Host 允许集（kubelet 直连 Pod IP），
  本机模式照旧；在 API 面上照常带 CORS 头。
- **`/health` 一个字不动**：恒 `{ok:true}`、无副作用（不建目录、不读配置）。存活与就绪是两个端点。
- 判定是**纯函数**（`readiness.ts` `evaluateReadiness`，输入三个路径/环境事实），路由只是它的壳——判据能直接喂输入。
  注意区分：**判定**不落盘；但两项**检查**会 `mkdir -p` 以验证可写（与首次 `/chat` 做的是同一件事），所以「探针不建丢失的根」要单独钉住。

## 用户故事

- 作为**把 daluo 部署进容器/K8s 的平台**，我要**一个不依赖模型调用的就绪探针**，以便**编排器把「起来了但干不了活」的实例摘出流量，而不是等业务调用 500**。（优先级：P1）
- **为什么是这个优先级**：没有它，readiness probe 只能打 `/health`，等于没有；实例坏了要等到第一条 `/chat` 才暴露。

**独立测试**：`packages/server/test/readiness.test.ts`（纯函数直喂 + seam/真 HTTP）——它独立证明
「四项检查各自能红、响应低细节、不打模型、探针豁免、/health 无副作用、public 与 fence 的条数」。

## 验收场景

- AC-1：假设服务已起且活动根存在可读、`.daluo/sessions` 可写、配置目录可写、模型凭据齐全，当 `GET /ready`，则 200 且 `status` 为 `ready`、四项检查都是 `ok`、响应带 `cache-control: no-store`；假设任一项不满足，则 503 且体里有 `error`（列出失败的检查名）与 `code: service-unavailable`（`spec/web-errors.md` 对 4xx/5xx 的要求）。
- AC-2：假设活动根不存在，当求值就绪，则 `workspace` 与 `sessions` 都报 `missing`（不是 `read-only`——那是「挂载只读」，处置不同）；假设活动根存在但不可读，则 `workspace` 报 `unreadable`；两种情况下整体都是未就绪，其余检查照常报告。**探针不许把丢失的根建出来**：配置目录若落在根下而根已不在，`config` 报 `missing` 且不 `mkdir`。
- AC-3：假设活动根只读（`.daluo/sessions` 建不出来），当求值就绪，则 `sessions` 报 `read-only` 且整体未就绪。
- AC-4：假设模型三键不全且用户配置里也没有带 key 的提供方，当求值就绪，则 `llm` 报 `not-configured`；求值过程**没有任何网络调用**。
- AC-5：假设对外模式且 kubelet 直连 Pod IP（Host 不带域），当 `GET /ready`，则与 `/health` 一样放行；假设本机模式，则 Host 判据照旧（伪造 Host 仍 403）。
- AC-6：假设请求来自受信浏览器源（API 面），当 `GET /ready`，则照常回 200/503 且带 CORS 头。
- AC-7：假设未认证的探针，当它读 `/ready` 的响应，则不含绝对路径、token 或凭据——只含检查名与短原因。
- AC-8：假设任何形态，当 `GET /health`，则恒 `{ok:true}` 且无副作用：不建目录，且配置目录的**文件清单**在请求前后一字不变（只比「目录在不在」会让装配时已存在的目录恒真）——存活端点不查依赖。
- AC-9：假设编排器要判「模型能不能连通」，当它带 Bearer 调 `POST /provider/test`，则由那个端点真打一次模型；`/ready` 不承担这件事（两条端点各管一层）。
- AC-10：假设装配完一张内建路由表，当读表，则 `public` 路由恰好三条（`/health`、`/ready`、`/auth`），带 `fence` 的恰好两条（`/health` 的 `liveness`、`/ready` 的 `readiness`）——多一条就是多一条免认证端点。

## 边界情况

- **就绪 ≠ 能跑通工具**：LSP/MCP/技能装配是惰性且重的，不在探针里触发（每次探活都起一遍子进程是反模式）。
- **`sessions` 检查会建目录**：`mkdir -p` 幂等，与首次 `/chat` 落会话时做的是同一件事；只读挂载时它如实报 `read-only`。
- **凭据检查只看「配没配」**：配了但 key 是错的，`/ready` 照样 ready——那要真打才知道，归 `POST /provider/test`。
- **优雅停机**：`stopServeServer` 关掉监听后探针连接被拒，不需要额外的 503 态。

## 非目标（明确排除）

- **探模型连通 / 试跑一轮**：成本与非确定性都不属于探针；用 `/provider/test`。
- **`/health` 加 `ready` 字段**：那是把依赖检查塞进存活探针（见上），`P1-77` 当时不做的理由里只有「没有消费者」变了，这条没变。
