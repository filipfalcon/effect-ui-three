/**
 * A test harness, as `OpenTuiTest` is for a terminal: mounts a three.js
 * component on `ThreeHost.layer`, with no renderer and no DOM, and its own
 * animation frames to fire.
 *
 * ```ts
 * const app = yield* ThreeTest.mount(Spinners, { count: 3, speed: 1 })
 * app.play.click("cube-2")
 * yield* app.frame(16)
 * ```
 *
 * @since 0.1.0
 */
import type * as Component from "@effect/ui/Component"
import * as HtmlSubscription from "@effect/ui/html/HtmlSubscription"
import * as TestAnimationFrames from "@effect/ui/html/testing/TestAnimationFrames"
import * as Renderer from "@effect/ui/Renderer"
import type * as View from "@effect/ui/View"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Scope from "effect/Scope"
import * as Three from "../Three.ts"
import * as ThreeHost from "../ThreeHost.ts"
import * as Viewport from "../Viewport.ts"
import * as ThreePlay from "./ThreePlay.ts"

/** Options for {@link mount}. */
export interface TestOptions<Events = unknown>
  extends Omit<ThreeHost.LayerOptions, "catalogue" | "viewport">
{
  /** The vocabulary the scene is written in. `Three.Core` by default. */
  readonly vocabulary?: Three.Vocabulary<any> | undefined
  /** The viewport's size in CSS pixels. 800 by 800 by default. */
  readonly size?: Viewport.Size | undefined
  readonly key?: string | undefined
  readonly onEmit?: ((event: Events) => void) | undefined
}

export interface MountedApp<out Model, in Msg, in Props = never> {
  readonly root: Renderer.Root<Model, Msg, Props>
  readonly runtime: ThreeHost.RuntimeShape
  /** Pointer steps against a real raycast. */
  readonly play: ThreePlay.ThreePlay
  /** Lets renders and mounts started by the last input run. */
  readonly settle: Effect.Effect<void>
  /** Fires one animation frame `ms` after the last, then settles. */
  readonly frame: (ms?: number) => Effect.Effect<void>
}

const drainMicrotasks: Effect.Effect<void> = Effect.promise(async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => queueMicrotask(resolve))
  }
})

const settle: Effect.Effect<void> = Effect.andThen(
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0))),
  drainMicrotasks
)

/**
 * Mounts `component` with `props` and settles. It lives until the caller's
 * Scope closes.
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
  options?: TestOptions<Events> | undefined
): Effect.Effect<
  MountedApp<Model, Msg, Props>,
  never,
  Exclude<R, ThreeHost.Services | Renderer.HostOf<V>> | Scope.Scope
> =>
  Effect.gen(function*() {
    const frames = TestAnimationFrames.make()
    const size = options?.size ?? { width: 800, height: 800 }
    const context = yield* Layer.build(
      ThreeHost.layer({
        catalogue: (options?.vocabulary ?? Three.Core).catalogue,
        scene: options?.scene,
        camera: options?.camera,
        mode: options?.mode,
        interaction: options?.interaction,
        viewport: Viewport.make(size)
      })
    ).pipe(Effect.provideService(HtmlSubscription.AnimationFrames, frames))
    const runtime = Context.get(context, ThreeHost.Runtime)
    const root = yield* Effect.provideContext(
      Renderer.mount(component, props, runtime.scene, {
        key: options?.key,
        onEmit: options?.onEmit,
        head: false
      }),
      context
    )
    yield* settle
    return {
      root,
      runtime,
      play: ThreePlay.make(runtime),
      settle,
      frame: (ms = 16) =>
        Effect.andThen(Effect.sync(() => frames.fire(ms)), settle)
    }
  }) as any
