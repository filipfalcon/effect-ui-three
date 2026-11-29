/**
 * Embeds a three.js tree in an HTML view: a mount on `<canvas>` that starts
 * a second root on the three host, the analogue of Threlte's `<Canvas>`.
 *
 * The canvas only does what needs the DOM. It acquires the renderer, keeps
 * the `Viewport` in step with the canvas through a `ResizeObserver`, adds a
 * step in `FrameLoop.Render` that draws, and turns pointer events into
 * raycasts. Everything else is `ThreeRuntime.layer`. Frames come from the
 * page's `HtmlSubscription.AnimationFrames`, so the loop runs only while the
 * scene needs frames.
 *
 * The second root is its own island. Its services are inherited from the
 * HTML tree, but it has its own query cache, no shared state with the page,
 * and no DevTools time travel. Props go in as mount args, which the bridge
 * root turns into `ReceivedProps`; events come out as the mount's stream.
 */
import * as Mount from "@effect/ui/Mount"
import * as Renderer from "@effect/ui/Renderer"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import type * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as THREE from "three"
import * as FrameLoop from "./FrameLoop.ts"
import type * as Interaction from "./Interaction.ts"
import * as Three from "./Three.ts"
import * as ThreeRenderer from "./ThreeRenderer.ts"
import * as ThreeRoot from "./ThreeRoot.ts"
import * as ThreeRuntime from "./ThreeRuntime.ts"
import * as Viewport from "./Viewport.ts"

export const RendererKind = ThreeRenderer.RendererKind
export type RendererKind = ThreeRenderer.RendererKind
export type Backend = ThreeRenderer.Backend

export interface RendererReady {
  readonly _tag: "RendererReady"
  readonly backend: Backend
}

const acquireRenderer = (
  kind: RendererKind,
  canvas: HTMLCanvasElement
): Effect.Effect<ThreeRenderer.ThreeRendererShape, never, Scope.Scope> =>
  Effect.acquireRelease(
    kind === "webgl"
      ? Effect.sync((): ThreeRenderer.ThreeRendererShape => ({
        renderer: new THREE.WebGLRenderer({
          canvas,
          antialias: true
        }) as unknown as ThreeRenderer.AnyRenderer,
        backend: "WebGL"
      }))
      : Effect.promise(async () => {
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
        return {
          renderer: renderer as unknown as ThreeRenderer.AnyRenderer,
          backend
        }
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

const inputTypes: ReadonlyArray<Interaction.InputType> = [
  "pointerdown",
  "pointerup",
  "pointercancel",
  "pointermove",
  "pointerleave",
  "click",
  "dblclick",
  "contextmenu",
  "wheel"
]

const pointerTypeOf = (type: string): Three.PointerType =>
  type === "mouse" || type === "touch" || type === "pen" ? type : ""

/** A DOM pointer, mouse or wheel event as `PointerInput`, positioned over `size`. */
const inputOf = (
  type: Interaction.InputType,
  event: MouseEvent,
  size: Viewport.Size
): Interaction.PointerInput => {
  const pointer = event as Partial<PointerEvent>
  const wheel = event as Partial<WheelEvent>
  return {
    type,
    ndc: {
      x: (event.offsetX / size.width) * 2 - 1,
      y: -(event.offsetY / size.height) * 2 + 1
    },
    pointerId: pointer.pointerId ?? 1,
    pointerType: pointerTypeOf(pointer.pointerType ?? "mouse"),
    button: event.button,
    buttons: event.buttons,
    shift: event.shiftKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    meta: event.metaKey,
    deltaX: wheel.deltaX,
    deltaY: wheel.deltaY,
    deltaZ: wheel.deltaZ,
    prevent: () => event.preventDefault()
  }
}

interface Args<P extends Schema.Top> {
  readonly props: P["Type"]
  readonly renderer: RendererKind
  readonly settings: ThreeRenderer.Settings
}

/** The canvas's size in CSS pixels and the device pixel ratio. */
const measure = (canvas: HTMLCanvasElement) => ({
  size: { width: canvas.clientWidth, height: canvas.clientHeight },
  dpr: globalThis.devicePixelRatio ?? 1
})

/**
 * Defines the mount. Issue it on a canvas with the scene's props, the
 * renderer and its settings, and map what the scene emits, plus
 * `RendererReady`:
 * `h.canvas.key(renderer).onMount(Scene3D({ props, renderer, settings }).pipe(Mount.map(toMessage)))`.
 *
 * The renderer is read once: a canvas that had a WebGL context cannot get a
 * WebGPU one, so switching renderer needs a new canvas, which a `key` gives.
 * Settings apply as they change.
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
    {
      args: {
        props: options.props,
        renderer: RendererKind,
        settings: ThreeRenderer.Settings
      }
    },
    (canvas: HTMLCanvasElement, rawArgs, changes) =>
      Stream.callback<Emitted | RendererReady>((queue) =>
        Effect.gen(function*() {
          const args = rawArgs as Args<P>
          const rendering = yield* acquireRenderer(args.renderer, canvas)
          const { renderer } = rendering
          ThreeRenderer.applySettings(renderer, args.settings)
          const ready: RendererReady = {
            _tag: "RendererReady",
            backend: rendering.backend
          }
          Queue.offerUnsafe(queue, ready)

          const first = measure(canvas)
          const viewport = Viewport.make(first.size, first.dpr)
          const context = yield* Layer.build(
            ThreeRuntime.layer({
              catalogue: (options.vocabulary ?? Three.Core).catalogue,
              camera: options.camera?.(),
              mode: options.mode,
              viewport,
              emit: (event) => {
                Queue.offerUnsafe(queue, event as Emitted)
              }
            })
          )
          const runtime = Context.get(context, ThreeRuntime.Runtime)
          const { loop, scene, threeHost } = runtime

          // The renderer follows the viewport.
          const resizeRenderer = (size: Viewport.Size, dpr: number) => {
            renderer.setPixelRatio(dpr)
            if (size.width > 0 && size.height > 0) {
              renderer.setSize(size.width, size.height, false)
            }
          }
          resizeRenderer(first.size, first.dpr)
          yield* Effect.acquireRelease(
            Effect.sync(() => viewport.listen(resizeRenderer)),
            (unlisten) => Effect.sync(unlisten)
          )
          // The viewport follows the canvas.
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const observer = new ResizeObserver(() => {
                const next = measure(canvas)
                viewport.set(next.size, next.dpr)
              })
              observer.observe(canvas)
              return observer
            }),
            (observer) => Effect.sync(() => observer.disconnect())
          )

          // Drawing is a step, so a post-processing pipeline can replace it.
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              loop.add(() => {
                const camera = threeHost.service.camera()
                if (camera !== undefined) renderer.render(scene, camera)
              }, { stage: FrameLoop.Render, invalidate: "never" })
            ),
            (remove) => Effect.sync(remove)
          )

          // Pointer input, for `Interaction` to raycast.
          for (const type of inputTypes) {
            const listener = (event: Event) => {
              const mouse = event as MouseEvent
              const handled = runtime.interaction.input(
                inputOf(type, mouse, viewport.size())
              )
              // A handled press captures the pointer, so a drag that leaves
              // the canvas still reaches the element.
              if (type === "pointerdown" && handled) {
                canvas.setPointerCapture((event as PointerEvent).pointerId)
              }
            }
            // Not passive, so a wheel handler with `preventDefault` can stop scrolling.
            const listenerOptions = { passive: false }
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                canvas.addEventListener(type, listener, listenerOptions)
              ),
              () =>
                Effect.sync(() => canvas.removeEventListener(type, listener))
            )
          }

          const root = yield* Effect.provideContext(
            Renderer.mount(Root, args.props, scene),
            Context.add(context, ThreeRenderer.ThreeRenderer, rendering)
          )

          // HTML props in, as messages to the bridge root; settings applied.
          yield* Effect.forkScoped(
            Stream.runForEach(changes, (raw) =>
              Effect.sync(() => {
                const next = raw as Args<P>
                ThreeRenderer.applySettings(renderer, next.settings)
                loop.invalidate()
                root.send(
                  ThreeRoot.RootMessage.ReceivedProps({ props: next.props })
                )
              }))
          )
        })
      )
  )
}
