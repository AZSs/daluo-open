# authorization.md 的演进记录（2026-11 从 `spec/authorization.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-09-22（S-01 第一片）**：账本 + 三条语义 + 存量迁移 + `daluo auth`。
- **2026-09-22（S-01 第二片，同日落）**：**会话内档位提升成为账本对象**——`ProfileEscalation` 的每次提升
  落一条 `profile:<档>` 的 `session` 授权（`source.kind = 'runtime'`，带批准来源与时刻），并新增
  **`revoke`**：撤销即回落（此前只能等进程结束）。判据见 `core/test/agent/escalation-ledger.test.ts`。

## 演进：对象 selector 互斥与严格解析（GitHub #117）

**问题**：`auth` 与兼容入口 `memory grant/revoke` 都先看 `--global`，同时给 `--global --project` 时静默选全局；
未识别的 `--globale` / `--project=...` 也被忽略后回落到 cwd，可能写错账本。

**修法**：共享 `parseAuthorizationTarget` 顺序扫描；`--global | --project | --env` 至多一个，
`--flag=value` 与分离写法都支持；冲突/重复/缺值/未知选项/位置参数都 usage error，调用方 exit 42。
project 值 trim；memory 兼容入口拒绝 `--env`。auth / memory grant/revoke / memory show / memory maintain
四处都走同一解析器，先解析再写，错误路径不碰账本；show 按所选项目重开对应 MemoryLog。

**判据**：auth/memory 冲突、重复、缺值、未知 flag、位置参数均 42 且账本不变；`--project=value`、
`--env=value`、trim、`--reason=...` 正向；`auth` 与 `memory` 各有一条真 CLI 冲突用例；
show 项目作用域数据与 maintain 副作用均有判据。CLI 1946/1946。
复盘见 `postmortem/0061`。

## 演进：ls 接受作用域 selector（GitHub #115）

**问题**：帮助文本声明 `auth ls` / `memory ls` 支持 `--global/--project/--env`，实现却对任何额外参数直接 42。

**修法**：两条 ls 都走 `parseAuthorizationTarget`；显式 selector 时只渲染所选对象（auth 按 row key 严格过滤，
memory 只渲染目标 memory 键），缺省仍保留原聚合总览。冲突/重复/缺值/未知参数同一套 42。
`auth ls` 不接受 `--reason`。CLI 全量 1948/1948；复盘见 `postmortem/0062`。
