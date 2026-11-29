/**
 * Embeds a three.js tree in an HTML view: a mount on `<canvas>` that starts
 * a second root on the three host, the analogue of Threlte's `<Canvas>`.
 *
 * The second root is its own island. Its services are inherited from the
 * HTML tree, but it has its own query cache, no shared state with the page,
 * and no DevTools time travel. Props go in as mount args, which the bridge
 * root turns into `ReceivedProps`; events come out as the mount's stream.
 */
import * as Mount from "@effect/ui/Mount"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as THREE from "three"
import * as FrameLoop from "./FrameLoop.ts"
import * as Three from "./Three.ts"
import * as ThreeHost from "./ThreeHost.ts"
import * as ThreeRoot from "./ThreeRoot.ts"

/**
 * Which renderer draws the canvas. `"webgpu"` uses three's `WebGPURenderer`,
 * which falls back to a WebGL 2 backend where the browser has no WebGPU. The
 * scene graph and the host are the same for both: three's WebGPU and WebGL
 * builds share one core (`three.core.js`), so nodes made from `three` render
 * with either.
 */
export const RendererKind = Schema.Literals(["webgl", "webgpu"])
export type RendererKind = typeof RendererKind.Type

/** The backend that actually draws, reported once the renderer is ready. */
export type Backend = "WebGL" | "WebGPU" | "WebGL 2 (WebGPU fallback)"

export interface RendererReady {
  readonly _tag: "RendererReady"
  readonly backend: Backend
}

/** What both renderers offer that the canvas uses. */
interface AnyRenderer {
  setPixelRatio(value: number): void
  setSize(width: number, height: number, updateStyle?: boolean): void
  render(scene: THREE.Object3D, camera: THREE.Camera): void
  dispose(): void
}

const acquireRenderer = (
  kind: RendererKind,
  canvas: HTMLCanvasElement
): Effect.Effect<
  { readonly renderer: AnyRenderer; readonly backend: Backend },
  never,
  Scope.Scope
> =>
  kind === "webgl"
    ? Effect.acquireRelease(
      Effect.sync(() => ({
        renderer: new THREE.WebGLRenderer({
          canvas,
          antialias: true
        }) as AnyRenderer,
        backend: "WebGL" as const
      })),
      ({ renderer }) => Effect.sync(() => renderer.dispose())
    )
    : Effect.acquireRelease(
      Effect.promise(async () => {
        // Loaded on demand, so a WebGL page never downloads the WebGPU build.
        const { WebGPURenderer } = await import("three/webgpu")
        const renderer = new WebGPURenderer({ canvas, antialias: true })
        // WebGPU needs its device before the first `render`.
        await renderer.init()
        const backend: Backend =
          (renderer.backend as { isWebGPUBackend?: boolean })
              .isWebGPUBackend === true
            ? "WebGPU"
            : "WebGL 2 (WebGPU fallback)"
        return { renderer: renderer as AnyRenderer, backend }
      }),
      ({ renderer }) => Effect.sync(() => renderer.dispose())
    )

export interface Options<P extends Schema.Top> {
  /** The Schema of the scene's props, which the mount's args carry. */
  readonly props: P
  readonly scene: ThreeRoot.SceneChild
  /**
   * The vocabulary the scene is written in, whose catalogue the host
   * constructs from. `Three.Core` by default.
   */
  readonly vocabulary?: Three.Vocabulary<any> | undefined
  readonly mode?: FrameLoop.RenderMode | undefined
  /** The camera used until the scene marks one with `makeDefault`. */
  readonly camera?: (() => THREE.Camera) | undefined
}

const defaultCamera = (): THREE.Camera => {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100)
  camera.position.set(0, 0, 8)
  camera.lookAt(0, 0, 0)
  return camera
}

const pointerTypes = [
  "click",
  "pointerdown",
  "pointerup",
  "pointermove",
  "pointerleave"
] as const

interface Args<P extends Schema.Top> {
  readonly props: P["Type"]
  readonly renderer: RendererKind
}

/**
 * Defines the mount. Issue it on a canvas with the scene's props and the
 * renderer, and map what the scene emits, plus `RendererReady`:
 * `h.canvas.key(renderer).onMount(Scene3D({ props, renderer }).pipe(Mount.map(toMessage)))`.
 *
 * The renderer is read once: a canvas that had a WebGL context cannot get a
 * WebGPU one, so switching renderer needs a new canvas, which a `key` gives.
 */
export const make = <
  const Name extends string,
  P extends Schema.Top,
  Emitted = unknown
>(
  name: Name,
  options: Options<P>
) => {
  const Root = ThreeRoot.make(options.scene, `${name}Root`)
  return Mount.makeStream(
    name,
    { args: { props: options.props, renderer: RendererKind } },
    (canvas: HTMLCanvasElement, args, changes) =>
      Stream.callback<Emitted | RendererReady>((queue) =>
        Effect.gen(function*() {
          const { backend, renderer } = yield* acquireRenderer(
            (args as Args<P>).renderer,
            canvas
          )
          renderer.setPixelRatio(globalThis.devicePixelRatio ?? 1)
          const ready: RendererReady = { _tag: "RendererReady", backend }
          Queue.offerUnsafe(queue, ready)
          const scene = new THREE.Scene()
          const loop = FrameLoop.make(options.mode ?? "on-demand")
          const threeHost = ThreeHost.make({
            scene,
            catalogue: (options.vocabulary ?? Three.Core).catalogue,
            camera: (options.camera ?? defaultCamera)(),
            invalidate: loop.invalidate,
            emit: (event) => {
              Queue.offerUnsafe(queue, event as Emitted)
            }
          })
          const root = yield* ThreeHost.mount(
            Root,
            (args as Args<P>).props,
            threeHost,
            loop
          )

          // HTML props in, as messages to the bridge root.
          yield* Effect.forkScoped(
            Stream.runForEach(changes, (next) =>
              Effect.sync(() =>
                root.send(
                  ThreeRoot.RootMessage.ReceivedProps({
                    props: (next as Args<P>).props
                  })
                )
              ))
          )

          const resize = () => {
            const width = canvas.clientWidth
            const height = canvas.clientHeight
            if (width === 0 || height === 0) {
              return
            }
            renderer.setSize(width, height, false)
            const camera = threeHost.service.camera()
            if (camera instanceof THREE.PerspectiveCamera) {
              camera.aspect = width / height
              camera.updateProjectionMatrix()
            }
            loop.invalidate()
          }
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const observer = new ResizeObserver(resize)
              observer.observe(canvas)
              resize()
              return observer
            }),
            (observer) => Effect.sync(() => observer.disconnect())
          )

          const ndc = (event: PointerEvent | MouseEvent) => {
            const rect = canvas.getBoundingClientRect()
            return {
              x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
              y: -((event.clientY - rect.top) / rect.height) * 2 + 1
            }
          }
          for (const type of pointerTypes) {
            const listener = (event: Event) => {
              threeHost.service.pointer(type, ndc(event as PointerEvent))
            }
            yield* Effect.acquireRelease(
              Effect.sync(() => canvas.addEventListener(type, listener)),
              () =>
                Effect.sync(() => canvas.removeEventListener(type, listener))
            )
          }

          let last = performance.now()
          let handle = 0
          const tick = (now: number) => {
            const delta = Math.min((now - last) / 1000, 0.1)
            last = now
            if (loop.advance(delta)) {
              const camera = threeHost.service.camera()
              if (camera !== undefined) renderer.render(scene, camera)
            }
            handle = requestAnimationFrame(tick)
          }
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              handle = requestAnimationFrame(tick)
            }),
            () => Effect.sync(() => cancelAnimationFrame(handle))
          )
        })
      )
  )
}
