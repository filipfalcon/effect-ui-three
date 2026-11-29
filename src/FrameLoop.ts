/**
 * A per-frame loop that sits beside the Elm loop instead of inside it.
 *
 * Steps mutate host nodes directly and never send messages, so a spinning
 * mesh costs one function call per frame rather than an `update`, a view
 * re-run and a diff. This is the analogue of Threlte's `useTask` and React
 * Three Fiber's `useFrame`. Threlte's DAG scheduler (stages with before and
 * after constraints) is the natural next step in place of `order`.
 */
import type * as Command from "@effect/ui/Command"
import * as Component from "@effect/ui/Component"
import * as Mount from "@effect/ui/Mount"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"

export type Step = (delta: number, elapsed: number) => void

export type RenderMode = "on-demand" | "always"

export interface FrameLoopShape {
  readonly mode: RenderMode
  /** Adds a step and returns its removal. Lower `order` runs first. */
  readonly add: (
    step: Step,
    options?: { readonly order?: number }
  ) => () => void
  /** Asks for the next frame to be drawn. */
  readonly invalidate: () => void
  /**
   * Runs one frame's steps with `delta` in seconds and returns whether the
   * frame should be drawn: always in `"always"` mode, otherwise when it was
   * invalidated or any step ran.
   */
  readonly advance: (delta: number) => boolean
  readonly stats: () => {
    readonly frames: number
    readonly drawn: number
    readonly steps: number
  }
}

export class FrameLoop extends Context.Service<FrameLoop, FrameLoopShape>()(
  "effect-ui-three/FrameLoop"
) {}

interface Entry {
  readonly step: Step
  readonly order: number
}

export const make = (mode: RenderMode = "on-demand"): FrameLoopShape => {
  let entries: Array<Entry> = []
  let invalidated = true
  let elapsed = 0
  let frames = 0
  let drawn = 0
  return {
    mode,
    add(step, options) {
      const entry: Entry = { step, order: options?.order ?? 0 }
      entries = [...entries, entry].sort((a, b) => a.order - b.order)
      invalidated = true
      return () => {
        entries = entries.filter((e) => e !== entry)
        invalidated = true
      }
    },
    invalidate() {
      invalidated = true
    },
    advance(delta) {
      frames++
      elapsed += delta
      // The array is replaced, never mutated, so a step may remove itself.
      const current = entries
      for (const entry of current) entry.step(delta, elapsed)
      const draw = mode === "always" || invalidated || current.length > 0
      invalidated = false
      if (draw) drawn++
      return draw
    },
    stats: () => ({ frames, drawn, steps: entries.length })
  }
}

/** Provides `loop` as the `FrameLoop` service. */
export const layer = (loop: FrameLoopShape): Layer.Layer<FrameLoop> =>
  Layer.succeed(FrameLoop, loop)

/**
 * Defines a mount that runs `step` on its node every frame for as long as
 * the element lives, reading the latest args without a re-render.
 *
 * `h.mesh.onMount(Spin({ speed: model.speed }))`
 */
export const frame = <
  const Name extends string,
  const In extends Command.ArgsInput,
  Node
>(
  name: Name,
  options: { readonly args: In; readonly order?: number },
  step: (
    node: Node,
    args: Command.ArgsOf<In>,
    delta: number,
    elapsed: number
  ) => void
) =>
  Mount.make(
    name,
    { args: options.args },
    (node: Node, args, changes) => {
      let current = args
      return Effect.acquireUseRelease(
        Effect.map(
          Effect.service(FrameLoop),
          (loop) =>
            loop.add(
              (delta, elapsed) => step(node, current, delta, elapsed),
              { order: options.order ?? 0 }
            )
        ),
        () =>
          Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              current = next
            })).pipe(Effect.andThen(Effect.never)),
        (remove) => Effect.sync(remove)
      ).pipe(Effect.as(Component.noop))
    }
  )
