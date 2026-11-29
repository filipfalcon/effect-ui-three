/**
 * The runtime around a scene, as one Layer: the host, a frame loop fed by
 * `HtmlSubscription.AnimationFrames`, the viewport, and the default camera
 * fitted to it. It touches no DOM, so it runs the same in a canvas, a test
 * or a headless render.
 *
 * - The host invalidates the loop at the end of every flush that changed the
 *   scene.
 * - A perspective camera that becomes the default, through `makeDefault` or
 *   as the fallback, gets the viewport's aspect, and keeps it as the viewport
 *   changes.
 * - Closing the Layer stops the loop and disposes what the host still owns.
 *
 * Drawing is not part of it: whatever owns a renderer adds a step in
 * `FrameLoop.Render`, as `ThreeCanvas` does.
 */
import type * as Component from "@effect/ui/Component"
import * as HtmlSubscription from "@effect/ui/html/HtmlSubscription"
import * as Renderer from "@effect/ui/Renderer"
import type * as View from "@effect/ui/View"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as THREE from "three"
import * as FrameLoop from "./FrameLoop.ts"
import * as Interaction from "./Interaction.ts"
import * as Three from "./Three.ts"
import * as ThreeHost from "./ThreeHost.ts"
import * as Viewport from "./Viewport.ts"

export interface Options {
  /** The catalogue of the vocabulary the scene is written in. */
  readonly catalogue: Three.Catalogue
  readonly scene?: THREE.Scene | undefined
  /** The camera used until an element calls `makeDefault`. */
  readonly camera?: THREE.Camera | undefined
  readonly mode?: FrameLoop.RenderMode | undefined
  /** The viewport to follow. A fresh one at zero size by default. */
  readonly viewport?: Viewport.ViewportShape | undefined
  /** Options for pointer input, such as the click distance or a hit filter. */
  readonly interaction?: Interaction.Options | undefined
}

export interface RuntimeShape {
  readonly scene: THREE.Scene
  readonly threeHost: ThreeHost.ThreeHost
  readonly loop: FrameLoop.FrameLoopShape
  readonly viewport: Viewport.ViewportShape
  readonly interaction: Interaction.InteractionShape
}

/** The parts of a running runtime, for whatever drives it. */
export class Runtime extends Context.Service<Runtime, RuntimeShape>()(
  "effect-ui-three/Runtime"
) {}

/** A camera looking at the origin from 8 units away. */
export const defaultCamera = (): THREE.Camera => {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100)
  camera.position.set(0, 0, 8)
  camera.lookAt(0, 0, 0)
  return camera
}

/** Fits a perspective camera's aspect to `size`. Other cameras are left as they are. */
export const fitCamera = (
  camera: THREE.Camera | undefined,
  size: Viewport.Size
): void => {
  if (
    camera instanceof THREE.PerspectiveCamera && size.width > 0 &&
    size.height > 0
  ) {
    camera.aspect = size.width / size.height
    camera.updateProjectionMatrix()
  }
}

export type Services =
  | Renderer.Renderer
  | Three.Three
  | FrameLoop.FrameLoop
  | Viewport.Viewport
  | Interaction.Interaction
  | Runtime

export const layer = (options: Options): Layer.Layer<Services> =>
  Layer.effectContext(
    Effect.gen(function*() {
      const frames = yield* HtmlSubscription.AnimationFrames
      const loop = yield* Effect.acquireRelease(
        Effect.sync(() => FrameLoop.make({ mode: options.mode, frames })),
        (loop) => Effect.sync(loop.close)
      )
      const viewport = options.viewport ?? Viewport.make()
      const scene = options.scene ?? new THREE.Scene()
      const fit = (camera: THREE.Camera | undefined) => {
        fitCamera(camera, viewport.size())
        loop.invalidate()
      }
      const threeHost = ThreeHost.make({
        scene,
        catalogue: options.catalogue,
        camera: options.camera ?? defaultCamera(),
        invalidate: loop.invalidate,
        onCameraChange: fit
      })
      fit(threeHost.service.camera())
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          viewport.listen(() => fit(threeHost.service.camera()))
        ),
        (unlisten) => Effect.sync(unlisten)
      )
      yield* Effect.addFinalizer(() => Effect.sync(threeHost.disposeAll))
      const interaction = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Interaction.make({
            ...options.interaction,
            scene,
            camera: threeHost.service.camera,
            events: threeHost.events,
            loop,
            viewport
          })
        ),
        (interaction) => Effect.sync(interaction.close)
      )
      return Context.make(Renderer.Renderer, { host: threeHost.host }).pipe(
        Context.add(Three.Three, threeHost.service),
        Context.add(FrameLoop.FrameLoop, loop),
        Context.add(Viewport.Viewport, viewport),
        Context.add(Interaction.Interaction, interaction),
        Context.add(Runtime, { scene, threeHost, loop, viewport, interaction })
      )
    })
  )

/**
 * Builds the runtime in the caller's Scope and mounts `component` into its
 * scene. Returns the root and the runtime's parts.
 */
export const mount = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements
>(
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>,
  props: Props,
  options: Options,
  mountOptions?: {
    readonly key?: string | undefined
    readonly onEmit?: ((event: Events) => void) | undefined
  }
) =>
  Effect.gen(function*() {
    const context = yield* Layer.build(layer(options))
    const runtime = Context.get(context, Runtime)
    const root = yield* Effect.provideContext(
      Renderer.mount(component, props, runtime.scene, {
        ...mountOptions,
        head: false
      }),
      context
    )
    return { root, runtime }
  })
