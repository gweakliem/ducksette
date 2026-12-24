import type { Engine } from '~/lib/engine/types'
import { WasmEngine } from '~/lib/engine/wasm'

let enginePromise: Promise<WasmEngine> | null = null

export function useDuckDB(): { engine: () => Promise<WasmEngine>; engineType: () => Engine['kind'] } {
  const engine = (): Promise<WasmEngine> => {
    if (!enginePromise) {
      const e = new WasmEngine()
      enginePromise = e.init().then(() => e).catch((err) => {
        enginePromise = null
        throw err
      })
    }
    return enginePromise
  }
  const engineType = (): Engine['kind'] => 'duckdb-wasm'
  return { engine, engineType }
}
