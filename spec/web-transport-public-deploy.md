# 对外模式的部署契约（一）：一份配置声明多个公开源

> 状态：**accepted（2026-12-02）**。来源：下游审查清单 #4——`DALUO_SERVE_PUBLIC_ORIGIN` 是单值，N 个不同域名的实例必须 N 份配置，
> 而 Host 侧早有 `DALUO_SERVE_TRUST_HOST_SUFFIX` 可以铺开一片。本篇是「对外模式的部署契约」系列的第一篇；
> 第二篇（对外模式下禁止运行中切根，清单 #9）在同文件续写。机检闸：`scripts/check-spec-scenarios.ts`。

## 要解决什么

`PublicTrustPolicy` 只有一个 `origin`（和由它推出的一个 `host`）。一个进程要同时以 `a.example.com` 与 `b.example.com`
对外（同一个部署挂两个域名、迁移期新旧域名并存、多 ingress 指向同一个服务），只能复制整份配置。

参考 dsh 的做法（`client/connection/src/api-request-trust.ts`）：它用一张**复数的 `trustedHosts`** 表，并要求 `Origin`
等于本次请求自己的 `Host`。本仓不能照搬「Origin ≡ Host」——2026-09-20 实测过反代会改写 `Host`（Host 变成平台内部端点名、
Origin 原样透传），那条规则在那个平台上会把所有请求拒掉。所以本仓的形状是：**Origin 集合与 Host 集合各自显式声明**——
公开源多值化之后，Host 允许集 = 各公开源的主机 ∪ 声明后缀，Origin 允许集 = 各公开源。

## 决策

- `DALUO_SERVE_PUBLIC_ORIGIN` 接受**逗号分隔的多个源**；每一项按原来的规矩校验（只接受 http/https、不带路径/查询/片段），
  归一成 `scheme//host[:port]`，去重；**第一项是主源**（`policy.origin` / `policy.host` 仍是它——启动行的链接、既有报错文案
  都用主源，读这两个字段的代码不必改）。
- `PublicTrustPolicy` 新增 `origins: readonly string[]`（全部公开源）与 `hosts: readonly string[]`（它们的主机名）。
- 围栏：`Origin` 在 `origins` 里即界面面放行（原来只认一个）；不在 ⇒ 403，文案列出全部公开源。
- Host 允许集：`hosts` 里任一命中即放行；后缀规则不变。
- `DALUO_SERVE_TRUSTED_ORIGINS` 里列了**任一**公开源 ⇒ 启动时抛（界面面先判，列了永远不成立）。
- 启动行：第一行 URL 用主源；声明了多个时**多一行**列出全部公开源（启动行不许说谎：操作员要知道这个进程以哪几个域名对外）。
- 只声明一个源时，所有行为与改动前**逐字相同**（含报错文案）。

## 用户故事

- 作为**给一个部署挂多个域名的平台**，我要**在一份配置里声明全部公开源**，以便**N 个域名不必 N 份配置、也不必为迁移期的新旧域名并存复制整个进程**。（优先级：P1）
- **为什么是这个优先级**：单值不是安全问题而是运维成本；排在就绪探针之后、禁切根之前。

**独立测试**：`packages/server/test/public-deploy.test.ts`（围栏与解析的纯函数 + seam）与 `packages/cli/test/serve.test.ts`
（启动行与命令层接线）——它们独立证明「任一声明源都放行、未声明源照旧 403、Host 集合随源集合、只声明一个时逐字不变」。

## 验收场景

- AC-1：假设 `DALUO_SERVE_PUBLIC_ORIGIN` 写了逗号分隔的两个源（含空白与大小写差异），当解析，则 `policy.origins` 是两个归一后的源、`policy.hosts` 是它们的主机名，`policy.origin` / `policy.host` 仍是第一个。
- AC-2：假设声明了 a、b 两个公开源，当浏览器带 `Origin: b`（Host 是 b 的主机）请求，则围栏放行（界面面）；当 `Origin` 是第三个未声明的源，则 403 且文案列出全部公开源。
- AC-3：假设声明了 a、b，当请求的 `Host` 是 b 的主机名，则 Host 判据放行；当 Host 落在声明的后缀下，则照旧放行（后缀规则不变）。
- AC-4：假设多值里有一项非法（带路径、非 http(s)、解析不了），当解析，则抛错并点名那个值；假设重复写了同一项，则只保留一项。
- AC-5：假设 `DALUO_SERVE_TRUSTED_ORIGINS` 里列了任一公开源，当解析，则抛错并说明那是界面面。
- AC-6：假设声明了多个公开源，当 `daluo web` 打印启动行，则第一行 URL 用主源、另有一行列出全部公开源；假设只声明一个，则启动行与改动前逐字相同。

## 边界情况

- **主源只有一个用途集合**：启动行链接、既有报错文案里的「声明的公开源」。它不比其它源更可信——围栏对它们一视同仁。
- **跨注册域的源**：可以声明（各自与 `Host` 的关系照旧），但浏览器从其中某个源访问时若与沙箱不同站，`Sec-Fetch-Site: cross-site`
  仍会被拒——那是跨源 API 面那条保留规则（`spec/web-transport-api-plane.md`），与本篇无关。
- **后缀仍可与多源并用**：Host 允许集 = 各源主机 ∪ 后缀；反代改写 Host 的部署照旧靠后缀。

## 非目标（明确排除）

- **通配/后缀形态的公开源**（`*.example.com`）：Origin 要精确比对，后缀匹配会让兄弟域互相冒充；要多个就列多条。
- **按源区分凭据或权限**：公开源只回答「这个 Origin 是不是本进程对外的名字」，不承载身份。

---

# 对外模式的部署契约（二）：运行中禁止切换工作区根

> 状态：**accepted（2026-12-02）**。来源：下游审查清单 #9——活动根是进程级的（`server.ts` 的 `activeRoot` 是装配闭包里的 `let`），
> 一次 `POST /workspace` 全进程换根；而工具装配（policy 白名单、检索索引、结构图）按根缓存，在跑的那一轮是长事务不会被打断
> ⇒ 同一个会话的前后半段跨了两个根。本篇把「宿主保证永不调 `POST /workspace`」这条**约定**变成**闸**。

## 要解决什么

下游按「一任务一进程」接入：一个进程只服务一个工单。但约定只能约束「自己别调」，约束不了任何拿到 Bearer 的调用方——
一次切根就让别的会话后续轮次换到新根。本机/桌面形态里切根是正常功能（用户在界面里选项目），不能一刀切地删。

## 决策

- **对外模式（声明了公开源）下，两条切根路由默认 403**：`POST /workspace` 与 `POST /workspace/select`。
  门在 handler 的**最前面**——登记、写设置都发生在它之后，拒绝时**一个字节都不动**。
- 显式开闸：`DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1`（只认 `1` / `0` / 空；其它值装配时 fail loud）。
- 本机模式（没声明公开源）不受影响，照常可切。
- 只禁「切」，不禁「看」：`GET /workspace` / `GET /workspaces` / 重命名 / 注销照常。
- 没有做「按会话的根」（请求级 `cwd`）：那是把工具装配从单槽缓存改成按根多槽的大重构，另立项。

## 用户故事

- 作为**按「一任务一进程」接入 daluo 的平台**，我要**对外模式下禁止运行中切换工作区根**，以便**一个进程里的任务不会因为任何一次 POST 就换掉根**。（优先级：P1）

**独立测试**：`packages/server/test/workspace-switch.test.ts`——它独立证明「对外模式默认拒且不留半截状态、显式开闸可切、本机照常、只禁切不禁看、非法值装配即抛」。

## 验收场景

- AC-7：假设对外模式且未设 `DALUO_SERVE_ALLOW_WORKSPACE_SWITCH`，当带 Bearer `POST /workspace {path}` 或 `POST /workspace/select {workspaceId}`，则 403（`code: forbidden`，文案说明根是进程级的与开闸方法），且设置文件与工作区注册表**一个字节不动**。
- AC-8：假设对外模式且 `DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1`，当 `POST /workspace {path}`（目标在可浏览域内），则 200 且 `GET /workspace` 报的根是新目录。
- AC-9：假设本机模式（没声明公开源），当 `POST /workspace {path}`，则照常 200 且根切换（本机形态逐字不变）。
- AC-10：假设对外模式且未开闸，当 `GET /workspace` 与 `GET /workspaces`，则 200（只禁切、不禁看）。
- AC-11：假设 `DALUO_SERVE_ALLOW_WORKSPACE_SWITCH` 写了 `yes`，当装配服务，则抛错并点名该旋钮与合法取值。

## 边界情况

- **开闸是部署方的明确决定**：开了就回到改动前的语义（含「有会话在跑则 409」那条既有防线）。
- **本机模式读到了非法值同样抛**：旋钮写错了不该因为「当前用不上」而被吞掉——与其它旋钮同规矩。
