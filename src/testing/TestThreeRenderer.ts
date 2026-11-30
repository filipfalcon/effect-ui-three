/**
 * A renderer that draws nothing, for tests that run a canvas's real mount in
 * a DOM without WebGL, as `TestOpenTuiEvents` fakes a terminal's events.
 *
 * ```ts
 * const renderer = TestThreeRenderer.make()
 * yield* BrowserHost.mountEffect(App, {}, container).pipe(
 *   Effect.provide(TestThreeRenderer.layer(renderer))
 * )
 * const play = ThreePlay.make(renderer.runtime())
 * ```
 *
 * @since 0.1.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as THREE from "three"
import type * as ThreeHost from "../ThreeHost.ts"
import * as ThreeRenderer from "../ThreeRenderer.ts"

export interface TestThreeRenderer {
  /** The factory to provide as `ThreeRenderer.RendererFactory`. */
  readonly factory: ThreeRenderer.RendererFactoryShape
  /** How many frames were drawn. */
  readonly draws: () => number
  /** The runtime of the last canvas that started. */
  readonly runtime: () => ThreeHost.RuntimeShape
}

export const make = (
  options?: {
    readonly backend?: ThreeRenderer.Backend | undefined
    /** Fail every renderer with this reason, as a browser without WebGL would. */
    readonly unavailable?: string | undefined
  }
): TestThreeRenderer => {
  let draws = 0
  let started: ThreeHost.RuntimeShape | undefined
  const renderer: ThreeRenderer.AnyRenderer = {
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      draws++
    },
    dispose: () => {},
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    shadowMap: { enabled: false }
  }
  return {
    factory: {
      acquire: () =>
        options?.unavailable === undefined
          ? Effect.succeed({ renderer, backend: options?.backend ?? "WebGL" })
          : Effect.fail(options.unavailable),
      onStart: (runtime) => {
        started = runtime
      }
    },
    draws: () => draws,
    runtime: () => {
      if (started === undefined) {
        throw new Error("TestThreeRenderer: no canvas has started")
      }
      return started
    }
  }
}

/** Provides `test`'s factory as `ThreeRenderer.RendererFactory`. */
export const layer = (test: TestThreeRenderer): Layer.Layer<never> =>
  Layer.succeed(ThreeRenderer.RendererFactory, test.factory) as Layer.Layer<
    never
  >
