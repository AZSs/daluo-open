/**
 * 设置面板判据的共享素材（不参与运行：只被 `test/settings/*.test.ts` import）。
 *
 * 字段逐字对服务端响应（`GET /provider` → `server.ts:2582-2616` 的 `masked()`；
 * `GET /models` → `server.ts:1890-1920` 的 `groups`；`GET /plugin-ui` → `plugin.ts` 的 row view）。
 */
import type { ModelGroup, PluginUiRow } from '../../src/lib/types.ts'
import type { ProviderCatalog } from '../../src/settings/provider.ts'

/** 一条 provider（有凭证，尾四位 ab12）。 */
export function fakeCatalog(): ProviderCatalog {
  return {
    providers: [
      {
        id: 'pv-a',
        name: '本地网关',
        baseUrl: 'http://127.0.0.1:18999/v1',
        model: 'deepseek-v4-flash',
        contextWindowTokens: '128000',
        models: [
          { name: 'deepseek-v4-flash', contextWindowTokens: '128000', enabled: true },
          { name: 'deepseek-v4-pro', contextWindowTokens: '', enabled: false },
        ],
        enabled: true,
        apiKeySet: true,
        apiKeyHint: 'ab12',
      },
      {
        id: 'pv-b',
        name: '备用',
        baseUrl: 'https://api.example.com/v1',
        model: '',
        contextWindowTokens: '',
        models: [],
        enabled: false,
        apiKeySet: false,
        apiKeyHint: '',
      },
    ],
    activeProviderId: 'pv-a',
    configFile: '/tmp/daluo/config.json',
    runningBaseUrl: 'http://127.0.0.1:18999/v1',
    runningModel: 'deepseek-v4-flash',
    envOverride: [],
    userConfigEmpty: false,
    projectDotenv: false,
  }
}

/** `GET /models` 的分组目录：一组正常、一组失败（失败互相隔离）。 */
export function fakeModelGroups(): ModelGroup[] {
  return [
    {
      id: 'pv-a',
      name: '本地网关',
      baseUrl: 'http://127.0.0.1:18999/v1',
      active: true,
      models: [
        { name: 'deepseek-v4-flash', contextWindowTokens: '128000' },
        { name: 'deepseek-v4-pro', contextWindowTokens: '1000000' },
      ],
      declaredCount: 2,
      probedCount: 2,
    },
    {
      id: 'pv-b',
      name: '备用',
      baseUrl: 'https://api.example.com/v1',
      active: false,
      models: [],
      declaredCount: 0,
      probedCount: 0,
      failure: '连不上：ECONNREFUSED',
    },
  ]
}

/** 插件行：toggle / select / text 三种各一行。 */
export function fakePluginRows(): PluginUiRow[] {
  return [
    { id: 'row-toggle', label: '拒绝 bash（插件提供）', kind: 'toggle', value: true, note: '这个开关连着决策点' },
    {
      id: 'row-select',
      label: '日志级别',
      kind: 'select',
      value: 'info',
      options: [
        { value: 'debug', label: '调试' },
        { value: 'info', label: '普通' },
      ],
    },
    { id: 'row-text', label: '备注', kind: 'text', value: '现有备注' },
  ]
}
