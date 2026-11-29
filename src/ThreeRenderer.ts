/**
 * The renderer that draws a scene, as a service, and the settings of it that
 * may change while it runs.
 *
 * Whatever owns the surface acquires the renderer, since its kind (WebGL or
 * WebGPU) can't change once a canvas has a context. Steps and mounts reach it
 * through `ThreeRenderer`, for post-processing or render targets.
 */
import * as Context from "effect/Context"
import * as Schema from "effect/Schema"
import * as THREE from "three"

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
>()("effect-ui-three/ThreeRenderer") {}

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
