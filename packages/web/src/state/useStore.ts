/** `useSyncExternalStore` 的薄封装：整份 state 作快照（组件少、状态小，不做选择性订阅）。 */
import { useSyncExternalStore } from 'react'

import { store, type State } from './store.ts'

export function useStore(): State {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
