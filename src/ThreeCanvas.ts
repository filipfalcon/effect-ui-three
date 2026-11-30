/**
 * Embeds a three.js scene in an HTML view: a mount on `<canvas>` that mounts
 * the scene component as a second root on the three host, the analogue of
 * Threlte's `<Canvas>`. For a three.js app with no HTML around it, use
 * `ThreeHost.mount` instead.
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
 *   that can't start is reported as `RendererUnavailable`, so the page can
 *   offer another.
 * - **The canvas is `ThreeHost.layerFromCanvas`**, which wires the renderer,
 *   the viewport and pointer input to it.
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
import * as Stream from "effect/Stream"
import type * as THREE from "three"
import type * as FrameLoop from "./FrameLoop.ts"
import type * as Interaction from "./Interaction.ts"
import type * as Three from "./Three.ts"
import * as ThreeHost from "./ThreeHost.ts"
import * as ThreeRenderer from "./ThreeRenderer.ts"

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
export type Provided = ThreeHost.Services | ThreeRenderer.ThreeRenderer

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
          const context = yield* Layer.build(
            ThreeHost.layerFromCanvas(canvas, {
              vocabulary: options?.vocabulary,
              renderer: args.renderer,
              settings: args.settings,
              camera: options?.camera?.(),
              mode: options?.mode,
              interaction: options?.interaction
            })
          ).pipe(
            Effect.map((context) => context as typeof context | undefined),
            Effect.catchTag("RendererUnavailable", (error) =>
              Effect.sync(() => {
                const unavailable: RendererUnavailable = {
                  _tag: "RendererUnavailable",
                  renderer: error.renderer,
                  reason: error.reason
                }
                Queue.offerUnsafe(queue, unavailable)
                return undefined
              }))
          )
          if (context === undefined) return
          const rendering = Context.get(context, ThreeRenderer.ThreeRenderer)
          const runtime = Context.get(context, ThreeHost.Runtime)
          const ready: RendererReady = {
            _tag: "RendererReady",
            backend: rendering.backend
          }
          Queue.offerUnsafe(queue, ready)

          const root = yield* Effect.provideContext(
            Renderer.mount(scene, args.props, runtime.scene, {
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
            context
          )

          // New props and settings, as the page renders them.
          yield* Effect.forkScoped(
            Stream.runForEach(changes, (raw) =>
              Effect.sync(() => {
                const next = raw as unknown as Args<Props>
                ThreeRenderer.applySettings(rendering.renderer, next.settings)
                runtime.loop.invalidate()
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
