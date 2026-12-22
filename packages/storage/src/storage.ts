import { Context, Effect, Layer } from 'effect'

import { makeConfigStorage } from './config/storage'
import type { ConfigStorageShape } from './config/contracts'

export interface MagnitudeStorageShape {
  readonly config: ConfigStorageShape
}

export class MagnitudeStorage extends Context.Tag('MagnitudeStorage')<
  MagnitudeStorage,
  MagnitudeStorageShape
>() {}

export const StorageLive = Layer.effect(
  MagnitudeStorage,
  Effect.gen(function* () {
    return MagnitudeStorage.of({
      config: yield* makeConfigStorage(),
    })
  })
)
