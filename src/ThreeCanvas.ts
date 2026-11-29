/**
 * Embeds a three.js scene in an HTML view: a mount on `<canvas>` that mounts
 * the scene component as a second root on the three host, the analogue of
 * Threlte's `<Canvas>`.
 *
 * ```ts
 * const SpinnersCanvas = ThreeCanvas.make("SpinnersCanvas", Spinners)
 *
 * // in an HTML view
 * ThreeCanvas.view(h, SpinnersCanvas, {
 *   props: { count: model.count, speed: model.speed },
 *   renderer: "webgl",
 *   onEmit: (event) => Message.PickedCube({ id: event.id })
 * })
 * ```
 *
 * - **Typed across the boundary.** `make` takes the scene component, so the
 *   mount's args carry its props, its result carries its events, and the
 *   services it needs join the requirements of the HTML component that
 *   renders the canvas. A missing service is a compile error there.
 * - **Props in, events out.** New props reach the scene through the root's
 *   `setProps`; its events come out through the root's `onEmit`.
 * - **Failures.** A scene that crashes fails the mount, which fails the HTML
 *   component that rendered the canvas, as any failed mount does. A renderer
 *   that can't start, such as WebGPU in a browser without it, is reported as
 *   `RendererUnavailable`, so the page can offer another.
 * - **The DOM part only.** The canvas acquires the renderer, keeps the
 *   `Viewport` in step with the canvas, adds a step in `FrameLoop.Render`
 *   that draws, and feeds `Interaction` the canvas's pointer events.
 *   Everything else is `ThreeRuntime.layer`.
 *
 * The scene is its own root: it inherits the page's services, but has its
 * own query cache and log session, and no DevTools time travel. Share state
 * with the page through `UiAtom.share` and one `AtomRegistry` above both.
 * On the server, and in `HtmlScene`, mounts don't run: the canvas renders
 * empty.
 */
import * as Component from "@effect/ui/Component"
import type * as Canvas from "@effect/ui/html/Canvas"
import * as Mount from "@effect/ui/Mount"
import * as Renderer from "@effect/ui/Renderer"
import type * as View from "@effect/ui/View"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as THREE from "three"
import * as FrameLoop from "./FrameLoop.ts"
import type * as Interaction from "./Interaction.ts"
import * as Three from "./Three.ts"
import * as ThreeRenderer from "./ThreeRenderer.ts"
import * as ThreeRuntime from "./ThreeRuntime.ts"
import * as Viewport from "./Viewport.ts"

export const RendererKind = ThreeRenderer.RendererKind
export type RendererKind = ThreeRenderer.RendererKind
export type Backend = ThreeRenderer.Backend

// ---------------------------------------------------------------------------
// what the mount reports
// ---------------------------------------------------------------------------

/** The scene emitted `event`. */
export interface Emitted<Events> {
  readonly _tag: "Emitted"
  readonly event: Events
}

/** The renderer started, drawing with `backend`. */
export interface RendererReady {
  readonly _tag: "RendererReady"
  readonly backend: Backend
}

/** The renderer couldn't start; the scene isn't mounted. */
export interface RendererUnavailable {
  readonly _tag: "RendererUnavailable"
  readonly renderer: RendererKind
  readonly reason: string
}

export type Report<Events> =
  | Emitted<Events>
  | RendererReady
  | RendererUnavailable

/** The mount's args. */
export interface Args<Props> {
  readonly props: Props
  readonly renderer: RendererKind
  readonly settings: ThreeRenderer.Settings
}

// ---------------------------------------------------------------------------
// renderers
// ---------------------------------------------------------------------------

export interface RendererFactoryShape {
  /** Starts a renderer of `kind` on `canvas`, or fails with why it can't. */
  readonly acquire: (
    kind: RendererKind,
    canvas: HTMLCanvasElement
  ) => Effect.Effect<ThreeRenderer.ThreeRendererShape, string, Scope.Scope>
  /** Called with the runtime once the scene is mounted, for tests and tools. */
  readonly onStart?:
    | ((runtime: ThreeRuntime.RuntimeShape) => void)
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
          try: (): ThreeRenderer.ThreeRendererShape => ({
            renderer: new THREE.WebGLRenderer({
              canvas,
              antialias: true
            }) as unknown as ThreeRenderer.AnyRenderer,
            backend: "WebGL"
          }),
          catch: reasonOf
        })
        : Effect.tryPromise({
          try: async (): Promise<ThreeRenderer.ThreeRendererShape> => {
            // Loaded on demand, so a WebGL page never downloads the WebGPU build.
            const { WebGPURenderer } = await import("three/webgpu")
            const renderer = new WebGPURenderer({ canvas, antialias: true })
            // WebGPU needs its device before the first `render`.
            await renderer.init()
            return {
              renderer: renderer as unknown as ThreeRenderer.AnyRenderer,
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
  "effect-ui-three/ThreeCanvas/RendererFactory",
  { defaultValue: () => browserRenderers }
)

// ---------------------------------------------------------------------------
// pointer input
// ---------------------------------------------------------------------------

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

/** The canvas's size in CSS pixels and the device pixel ratio. */
const measure = (canvas: HTMLCanvasElement) => ({
  size: { width: canvas.clientWidth, height: canvas.clientHeight },
  dpr: globalThis.devicePixelRatio ?? 1
})

// ---------------------------------------------------------------------------
// the mount
// ---------------------------------------------------------------------------

export interface Options {
  /**
   * The vocabulary the scene is written in, whose catalogue the host
   * constructs from. `Three.Core` by default.
   */
  readonly vocabulary?: Three.Vocabulary<any> | undefined
  readonly mode?: FrameLoop.RenderMode | undefined
  /** The camera used until the scene marks one with `makeDefault`. */
  readonly camera?: (() => THREE.Camera) | undefined
  readonly interaction?: Interaction.Options | undefined
}

/** What the canvas provides to the scene, so it isn't required from the page. */
export type Provided = ThreeRuntime.Services | ThreeRenderer.ThreeRenderer

/**
 * Defines the mount that embeds `scene`. Issue it with `ThreeCanvas.view`, or
 * on a canvas with `h.canvas.onMount(Scene({ props, renderer, settings }))`.
 *
 * The renderer is read once: a canvas that had a WebGL context cannot get a
 * WebGPU one, so switching renderer needs a new canvas, which a `key` gives.
 * Props and settings apply as they change.
 */
export const make = <
  const Name extends string,
  SceneName extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements
>(
  name: Name,
  scene: Component.Members<SceneName, Props, Model, Msg, Events, R, V, any>,
  options?: Options
): Mount.Factory<
  Args<Props>,
  Report<Events>,
  HTMLCanvasElement,
  Exclude<R, Provided | Renderer.HostOf<V>>
> =>
  Mount.makeStream(
    name,
    {
      args: {
        props: scene.props,
        renderer: RendererKind,
        settings: ThreeRenderer.Settings
      }
    },
    (canvas: HTMLCanvasElement, rawArgs, changes) =>
      Stream.callback<Report<Events>, never, any>((queue) =>
        Effect.gen(function*() {
          const args = rawArgs as unknown as Args<Props>
          const factory = yield* RendererFactory
          const rendering = yield* factory.acquire(args.renderer, canvas).pipe(
            Effect.map((r): ThreeRenderer.ThreeRendererShape | undefined => r),
            Effect.catch((reason) =>
              Effect.sync(() => {
                const unavailable: RendererUnavailable = {
                  _tag: "RendererUnavailable",
                  renderer: args.renderer,
                  reason
                }
                Queue.offerUnsafe(queue, unavailable)
                return undefined
              })
            )
          )
          if (rendering === undefined) return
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
              catalogue: (options?.vocabulary ?? Three.Core).catalogue,
              camera: options?.camera?.(),
              mode: options?.mode,
              viewport,
              interaction: options?.interaction
            })
          )
          const runtime = Context.get(context, ThreeRuntime.Runtime)
          const { loop, scene: threeScene, threeHost } = runtime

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
          if (typeof ResizeObserver === "function") {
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
          }

          // Drawing is a step, so a post-processing pipeline can replace it.
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              loop.add(() => {
                const camera = threeHost.service.camera()
                if (camera !== undefined) renderer.render(threeScene, camera)
              }, { stage: FrameLoop.Render, invalidate: "never" })
            ),
            (remove) => Effect.sync(remove)
          )

          // Pointer input, for `Interaction` to raycast.
          for (const type of inputTypes) {
            const listener = (event: Event) => {
              const handled = runtime.interaction.input(
                inputOf(type, event as MouseEvent, viewport.size())
              )
              // A handled press captures the pointer, so a drag that leaves
              // the canvas still reaches the element.
              if (type === "pointerdown" && handled) {
                canvas.setPointerCapture?.((event as PointerEvent).pointerId)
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
            Renderer.mount(scene, args.props, threeScene, {
              key: name,
              // The page owns the document's head.
              head: false,
              onEmit: (event) => {
                const emitted: Emitted<Events> = { _tag: "Emitted", event }
                Queue.offerUnsafe(queue, emitted)
              },
              // The scene's root failed: fail the mount with it, so the HTML
              // component that rendered the canvas fails as with any mount.
              // Renderer.mount reports a root's failure only to `fallback`.
              fallback: (failure, h) => {
                Queue.failCauseUnsafe(
                  queue,
                  Cause.die(Cause.squash(failure.cause))
                )
                return h.el("group")
              }
            }),
            Context.add(context, ThreeRenderer.ThreeRenderer, rendering)
          )
          factory.onStart?.(runtime)

          // New props and settings, as the page renders them.
          yield* Effect.forkScoped(
            Stream.runForEach(changes, (raw) =>
              Effect.sync(() => {
                const next = raw as unknown as Args<Props>
                ThreeRenderer.applySettings(renderer, next.settings)
                loop.invalidate()
                root.setProps(next.props)
              }))
          )
        })
      )
  ) as any

// ---------------------------------------------------------------------------
// the view helper
// ---------------------------------------------------------------------------

type ArgsOf<F> = F extends Mount.Factory<infer A, any, any, any> ? A : never
type EventsOf<F> = F extends Mount.Factory<any, Report<infer E>, any, any> ? E
  : never
type RequirementsOf<F> = F extends Mount.Factory<any, any, any, infer R> ? R
  : never

export interface ViewOptions<Msg, Props, Events> {
  readonly props: Props
  readonly renderer?: RendererKind | undefined
  readonly settings?: ThreeRenderer.Settings | undefined
  /** Maps what the scene emits to a message, or `undefined` for none. */
  readonly onEmit?: ((event: Events) => Msg | undefined) | undefined
  readonly onReady?: ((ready: RendererReady) => Msg | undefined) | undefined
  readonly onUnavailable?:
    | ((unavailable: RendererUnavailable) => Msg | undefined)
    | undefined
}

/**
 * The canvas element with `canvas` mounted, reporting through the options'
 * handlers, as `Canvas.view` does for 2D. Chain `key`, attributes and styles
 * on what it returns.
 *
 * ```ts
 * ThreeCanvas.view(h, SpinnersCanvas, {
 *   props: { count: model.count },
 *   renderer: model.renderer,
 *   onEmit: (event) => Message.PickedCube({ id: event.id })
 * }).key(model.renderer)
 * ```
 */
export const view = <
  Msg,
  F extends Mount.Factory<any, any, HTMLCanvasElement, any>
>(
  h: { readonly canvas: Canvas.CanvasElement<Msg> },
  canvas: F,
  options: ViewOptions<
    NoInfer<Msg>,
    ArgsOf<F>["props"],
    EventsOf<F>
  >
): Canvas.CanvasElement<Msg, RequirementsOf<F>> => {
  const args: Args<unknown> = {
    props: options.props,
    renderer: options.renderer ?? "webgl",
    settings: options.settings ?? {}
  }
  return h.canvas.onMount(
    (canvas as any)(args).pipe(
      Mount.map((report: Report<unknown>) => {
        const message = report._tag === "Emitted"
          ? options.onEmit?.(report.event as EventsOf<F>)
          : report._tag === "RendererReady"
          ? options.onReady?.(report)
          : options.onUnavailable?.(report)
        return message ?? Component.noop
      })
    )
  ) as any
}
