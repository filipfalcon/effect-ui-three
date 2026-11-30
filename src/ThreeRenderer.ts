/**
 * The renderer that draws a scene: the `ThreeRenderer` service, where
 * renderers come from, and the settings of one that may change while it runs.
 *
 * Whatever owns the surface acquires the renderer, since its kind (WebGL or
 * WebGPU) can't change once a canvas has a context. Steps and mounts reach it
 * through `ThreeRenderer`, for post-processing or render targets.
 */
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as THREE from "three"
import type * as ThreeHost from "./ThreeHost.ts"

/** Which renderer draws. `"webgpu"` falls back to WebGL 2 without WebGPU. */
export const RendererKind = Schema.Literals(["webgl", "webgpu"])
export type RendererKind = typeof RendererKind.Type

/** The backend that actually draws. */
export type Backend = "WebGL" | "WebGPU" | "WebGL 2 (WebGPU fallback)"

/** What both three.js renderers offer that the runtime uses. */
export interface AnyRenderer {
  setPixelRatio(value: number): void
  setSize(width: number, height: number, updateStyle?: boolean): void
  render(scene: THREE.Object3D, camera: THREE.Camera): void
  dispose(): void
  toneMapping: THREE.ToneMapping
  toneMappingExposure: number
  shadowMap: { enabled: boolean }
}

export interface ThreeRendererShape {
  readonly renderer: AnyRenderer
  readonly backend: Backend
}

export class ThreeRenderer extends Context.Service<
  ThreeRenderer,
  ThreeRendererShape
>()("@effect/ui-three/ThreeRenderer") {}

// ---------------------------------------------------------------------------
// where renderers come from
// ---------------------------------------------------------------------------

/** A renderer of `renderer`'s kind couldn't start, for `reason`. */
export class RendererUnavailable extends Data.TaggedError(
  "RendererUnavailable"
)<{
  readonly renderer: RendererKind
  readonly reason: string
}> {}

export interface RendererFactoryShape {
  /** Starts a renderer of `kind` on `canvas`, or fails with why it can't. */
  readonly acquire: (
    kind: RendererKind,
    canvas: HTMLCanvasElement
  ) => Effect.Effect<ThreeRendererShape, string, Scope.Scope>
  /** Called with the runtime once a canvas runs, for tests and tools. */
  readonly onStart?:
    | ((runtime: ThreeHost.RuntimeShape) => void)
    | undefined
}

const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** three.js's WebGL and WebGPU renderers. */
export const browserRenderers: RendererFactoryShape = {
  acquire: (kind, canvas) =>
    Effect.acquireRelease(
      kind === "webgl"
        ? Effect.try({
          try: (): ThreeRendererShape => ({
            renderer: new THREE.WebGLRenderer({
              canvas,
              antialias: true
            }) as unknown as AnyRenderer,
            backend: "WebGL"
          }),
          catch: reasonOf
        })
        : Effect.tryPromise({
          try: async (): Promise<ThreeRendererShape> => {
            // Loaded on demand, so a WebGL page never downloads the WebGPU build.
            const { WebGPURenderer } = await import("three/webgpu")
            const renderer = new WebGPURenderer({ canvas, antialias: true })
            // WebGPU needs its device before the first `render`.
            await renderer.init()
            return {
              renderer: renderer as unknown as AnyRenderer,
              backend: (renderer.backend as { isWebGPUBackend?: boolean })
                  .isWebGPUBackend === true
                ? "WebGPU"
                : "WebGL 2 (WebGPU fallback)"
            }
          },
          catch: reasonOf
        }),
      ({ renderer }) => Effect.sync(() => renderer.dispose())
    )
}

/** Where canvases get their renderers: three.js's by default, a stub in tests. */
export const RendererFactory = Context.Reference<RendererFactoryShape>(
  "@effect/ui-three/ThreeRenderer/RendererFactory",
  { defaultValue: () => browserRenderers }
)

export const ToneMapping = Schema.Literals([
  "none",
  "linear",
  "reinhard",
  "cineon",
  "aces",
  "agx",
  "neutral"
])
export type ToneMapping = typeof ToneMapping.Type

/** Renderer settings that may change while it runs. Absent ones keep the default. */
export const Settings = Schema.Struct({
  shadows: Schema.optional(Schema.Boolean),
  toneMapping: Schema.optional(ToneMapping),
  exposure: Schema.optional(Schema.Number)
})
export type Settings = typeof Settings.Type

const toneMappings: Record<ToneMapping, THREE.ToneMapping> = {
  none: THREE.NoToneMapping,
  linear: THREE.LinearToneMapping,
  reinhard: THREE.ReinhardToneMapping,
  cineon: THREE.CineonToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping
}

/** Applies `settings` to `renderer`, resetting absent ones to three's defaults. */
export const applySettings = (
  renderer: AnyRenderer,
  settings: Settings
): void => {
  renderer.shadowMap.enabled = settings.shadows ?? false
  renderer.toneMapping = toneMappings[settings.toneMapping ?? "none"]
  renderer.toneMappingExposure = settings.exposure ?? 1
}
