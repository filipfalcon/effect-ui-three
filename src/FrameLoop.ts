/**
 * The frame loop: per-frame work beside the Elm loop, not inside it.
 *
 * A step mutates nodes directly and sends no message, so a spinning mesh
 * costs one function call per frame rather than an `update`, a view and a
 * diff. The Model holds intent, such as a speed or a target; steps apply the
 * motion. This is the analogue of Threlte's `useTask` and React Three Fiber's
 * `useFrame`.
 *
 * **Stages.** Steps run in stages, ordered by their `before` and `after`
 * constraints, and by `order` within a stage. `Update` runs first and
 * `Render` last; `Render` runs only on frames that should draw. A stage's
 * `run` callback decides how often its steps run in a frame, which is how a
 * fixed-timestep physics stage runs them several times or not at all.
 *
 * **Frames** come from `HtmlSubscription.AnimationFrames`, which the browser
 * host provides and `TestAnimationFrames` fires in tests. The loop listens
 * only while it needs frames, so an idle on-demand scene schedules nothing.
 *
 * **Render modes.**
 * - `"on-demand"`: draws when something invalidated the frame, or while a
 *   step that invalidates runs.
 * - `"always"`: draws every frame.
 * - `"manual"`: listens for no frames; each `advance` runs and draws one.
 *
 * Registering is cheap: added steps are sorted in once, at the start of the
 * next frame, and removed ones are dropped after it. The frame itself walks
 * flat arrays and allocates nothing.
 */
import type * as Command from "@effect/ui/Command"
import * as Component from "@effect/ui/Component"
import * as HtmlSubscription from "@effect/ui/html/HtmlSubscription"
import * as Mount from "@effect/ui/Mount"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"

// ---------------------------------------------------------------------------
// models
// ---------------------------------------------------------------------------

/** What a step gets each frame. The loop reuses one object; don't keep it. */
export interface Frame {
  /** Seconds since the last frame, or the stage's fixed step. */
  readonly delta: number
  /** Seconds since the loop started. */
  readonly elapsed: number
  /** Draws this frame even if nothing else asked for it. */
  readonly invalidate: () => void
}

export type Step = (frame: Frame) => void

export type RenderMode = "on-demand" | "always" | "manual"

export interface Stage {
  readonly name: string
  readonly before: ReadonlyArray<Stage>
  readonly after: ReadonlyArray<Stage>
  /**
   * Runs the stage's steps for a frame: once, several times with a fixed
   * delta, or not at all. Without it they run once.
   */
  readonly run:
    | ((frame: Frame, runSteps: (delta?: number) => void) => void)
    | undefined
}

/** Defines a stage. Stages are values, so two libraries' stages never collide. */
export const stage = (
  name: string,
  options?: {
    readonly before?: ReadonlyArray<Stage> | undefined
    readonly after?: ReadonlyArray<Stage> | undefined
    readonly run?: Stage["run"] | undefined
  }
): Stage => ({
  name,
  before: options?.before ?? [],
  after: options?.after ?? [],
  run: options?.run
})

/** Where steps run by default, before rendering. */
export const Update: Stage = stage("update")

/** Where input is read, before `Update`: coalesced pointer moves, for one. */
export const Input: Stage = stage("input", { before: [Update] })

/** Where the canvas draws the scene. It runs only on frames that should draw. */
export const Render: Stage = stage("render", { after: [Update] })

export interface StepOptions {
  readonly stage?: Stage | undefined
  /** Lower runs first within a stage. */
  readonly order?: number | undefined
  /**
   * `"always"`, the default, draws every frame while the step runs. A step
   * that settles takes `"never"` and calls `frame.invalidate()` while it
   * still moves something.
   */
  readonly invalidate?: "always" | "never" | undefined
  /** Called with what the step threw. The step is removed first. */
  readonly onError?: ((error: unknown) => void) | undefined
}

export interface Stats {
  readonly frames: number
  readonly drawn: number
  readonly steps: number
  readonly listening: boolean
}

export interface FrameLoopShape {
  readonly mode: () => RenderMode
  readonly setMode: (mode: RenderMode) => void
  /** Adds a step and returns its removal. */
  readonly add: (step: Step, options?: StepOptions) => () => void
  /** Asks for the next frame to be drawn. */
  readonly invalidate: () => void
  /**
   * Asks for one more frame without drawing it, so steps run: a coalesced
   * pointer move waiting in `Input`, for one.
   */
  readonly request: () => void
  /**
   * Runs one frame with `delta` in seconds and returns whether it drew. The
   * frame source calls it; tests and manual mode call it directly.
   */
  readonly advance: (delta: number) => boolean
  readonly stats: () => Stats
  /** Stops listening for frames. */
  readonly close: () => void
}

export class FrameLoop extends Context.Service<FrameLoop, FrameLoopShape>()(
  "@effect/ui-three/FrameLoop"
) {}

// ---------------------------------------------------------------------------
// loop
// ---------------------------------------------------------------------------

interface Entry {
  readonly step: Step
  readonly stage: Stage
  readonly order: number
  readonly seq: number
  readonly auto: boolean
  readonly onError: ((error: unknown) => void) | undefined
  removed: boolean
}

/** Orders stages by their constraints, keeping first-seen order otherwise. */
const sortStages = (seeds: Iterable<Stage>): Array<Stage> => {
  const all: Array<Stage> = []
  const seen = new Set<Stage>()
  const visit = (s: Stage) => {
    if (seen.has(s)) return
    seen.add(s)
    all.push(s)
    for (const other of s.before) visit(other)
    for (const other of s.after) visit(other)
  }
  for (const s of seeds) visit(s)
  const edges = new Map<Stage, Set<Stage>>(all.map((s) => [s, new Set()]))
  for (const s of all) {
    for (const later of s.before) edges.get(s)!.add(later)
    for (const earlier of s.after) edges.get(earlier)!.add(s)
  }
  const incoming = new Map<Stage, number>(all.map((s) => [s, 0]))
  for (const targets of edges.values()) {
    for (const t of targets) incoming.set(t, incoming.get(t)! + 1)
  }
  const ready = all.filter((s) => incoming.get(s) === 0)
  const sorted: Array<Stage> = []
  while (ready.length > 0) {
    const s = ready.shift()!
    sorted.push(s)
    for (const t of edges.get(s)!) {
      const n = incoming.get(t)! - 1
      incoming.set(t, n)
      if (n === 0) ready.push(t)
    }
  }
  if (sorted.length !== all.length) {
    throw new Error("frame loop: stage constraints form a cycle")
  }
  return sorted
}

const reportError = (error: unknown) => {
  console.error("frame loop: a step threw and was removed", error)
}

export interface MakeOptions {
  readonly mode?: RenderMode | undefined
  /** Where frames come from. Without one, only `advance` runs frames. */
  readonly frames?: HtmlSubscription.AnimationFrames | undefined
}

export const make = (options?: MakeOptions): FrameLoopShape => {
  let mode: RenderMode = options?.mode ?? "on-demand"
  const frames = options?.frames

  let stages: Array<Stage> = sortStages([Input, Update, Render])
  let byStage: Array<Array<Entry>> = stages.map(() => [])
  let pending: Array<Entry> = []
  let removedSome = false
  let active = 0
  let autoCount = 0
  let seq = 0

  let invalidated = true
  let requested = false
  let elapsed = 0
  let frameCount = 0
  let drawn = 0

  const frame = {
    delta: 0,
    elapsed: 0,
    invalidate: () => {
      invalidated = true
    }
  }

  // frame source ------------------------------------------------------------

  let unlisten: (() => void) | undefined
  let last = 0

  const needsFrames = () =>
    frames !== undefined && mode !== "manual" &&
    (mode === "always" || invalidated || requested || autoCount > 0 ||
      pending.length > 0)

  const stop = () => {
    if (unlisten === undefined) return
    const f = unlisten
    unlisten = undefined
    f()
  }

  const wake = () => {
    if (unlisten !== undefined || !needsFrames()) return
    // Measured from now, so a resumed loop doesn't see the idle time as delta.
    last = frames!.now()
    unlisten = frames!.listen((time) => {
      const delta = Math.max(0, time - last) / 1000
      last = time
      advance(delta)
      if (!needsFrames()) stop()
    })
  }

  // registration -------------------------------------------------------------

  const settle = () => {
    if (pending.length > 0) {
      if (pending.some((e) => !stages.includes(e.stage))) {
        const old = new Map(stages.map((s, i) => [s, byStage[i]!]))
        stages = sortStages([...stages, ...pending.map((e) => e.stage)])
        byStage = stages.map((s) => old.get(s) ?? [])
      }
      const touched = new Set<number>()
      for (const entry of pending) {
        if (entry.removed) continue
        const index = stages.indexOf(entry.stage)
        byStage[index]!.push(entry)
        touched.add(index)
      }
      pending = []
      for (const index of touched) {
        byStage[index]!.sort((a, b) => a.order - b.order || a.seq - b.seq)
      }
    }
  }

  const compact = () => {
    if (!removedSome) return
    removedSome = false
    byStage = byStage.map((entries) => entries.filter((e) => !e.removed))
  }

  const remove = (entry: Entry) => {
    if (entry.removed) return
    entry.removed = true
    removedSome = true
    active--
    if (entry.auto) autoCount--
  }

  const add: FrameLoopShape["add"] = (step, stepOptions) => {
    const entry: Entry = {
      step,
      stage: stepOptions?.stage ?? Update,
      order: stepOptions?.order ?? 0,
      seq: seq++,
      auto: (stepOptions?.invalidate ?? "always") === "always",
      onError: stepOptions?.onError,
      removed: false
    }
    pending.push(entry)
    active++
    if (entry.auto) autoCount++
    wake()
    return () => remove(entry)
  }

  // frames -------------------------------------------------------------------

  const runEntries = (entries: Array<Entry>) => {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!
      if (entry.removed) continue
      try {
        entry.step(frame)
      } catch (error) {
        remove(entry)
        ;(entry.onError ?? reportError)(error)
      }
    }
  }

  const advance = (delta: number): boolean => {
    requested = false
    settle()
    elapsed += delta
    frame.elapsed = elapsed
    let draw = false
    for (let s = 0; s < stages.length; s++) {
      const current = stages[s]!
      if (current === Render) {
        draw = mode === "always" || mode === "manual" || invalidated ||
          autoCount > 0
        invalidated = false
        if (!draw) continue
      }
      const entries = byStage[s]!
      frame.delta = delta
      if (current.run === undefined) {
        runEntries(entries)
      } else {
        current.run(frame, (fixed) => {
          frame.delta = fixed ?? delta
          runEntries(entries)
        })
      }
    }
    compact()
    frameCount++
    if (draw) drawn++
    return draw
  }

  // The first frame draws.
  wake()

  return {
    mode: () => mode,
    setMode(next) {
      mode = next
      if (mode === "manual") stop()
      else wake()
    },
    add,
    invalidate() {
      invalidated = true
      wake()
    },
    request() {
      requested = true
      wake()
    },
    advance,
    stats: () => ({
      frames: frameCount,
      drawn,
      steps: active,
      listening: unlisten !== undefined
    }),
    close: stop
  }
}

/** Provides `loop` as the `FrameLoop` service. */
export const layerFrom = (loop: FrameLoopShape): Layer.Layer<FrameLoop> =>
  Layer.succeed(FrameLoop, loop)

/**
 * A loop fed by `HtmlSubscription.AnimationFrames`, closed with the Layer. It
 * gets no frames where nothing provides the reference.
 */
export const layer = (
  options?: { readonly mode?: RenderMode | undefined }
): Layer.Layer<FrameLoop> =>
  Layer.effect(
    FrameLoop,
    Effect.gen(function*() {
      const frames = yield* HtmlSubscription.AnimationFrames
      return yield* Effect.acquireRelease(
        Effect.sync(() => make({ mode: options?.mode, frames })),
        (loop) => Effect.sync(loop.close)
      )
    })
  )

// ---------------------------------------------------------------------------
// author API
// ---------------------------------------------------------------------------

/**
 * Defines a mount that runs a step on its node every frame for as long as
 * the element lives.
 *
 * `setup` runs once, as an Effect that may use services, and returns the
 * step. It gets the node and `args()`, which reads the latest args without a
 * re-render. A step that throws is removed and fails the mount, which fails
 * the component that rendered it.
 *
 * ```ts
 * const Spin = FrameLoop.step("Spin", { args: { speed: Schema.Number } },
 *   (node: THREE.Object3D, args) =>
 *     Effect.succeed((frame) => { node.rotation.y += args().speed * frame.delta }))
 *
 * // in a view
 * h.mesh.onMount(Spin({ speed: model.speed }))
 * ```
 */
export const step = <
  const Name extends string,
  const In extends Command.ArgsInput,
  Node,
  R = never
>(
  name: Name,
  options: {
    readonly args: In
    readonly stage?: Stage | undefined
    readonly order?: number | undefined
    readonly invalidate?: "always" | "never" | undefined
  },
  setup: (
    node: Node,
    args: () => Command.ArgsOf<In>
  ) => Effect.Effect<Step, never, R>
) =>
  Mount.make(
    name,
    { args: options.args },
    (node: Node, initial, changes) =>
      Effect.gen(function*() {
        let current = initial
        const loop = yield* FrameLoop
        const run = yield* setup(node, () => current)
        const failed = yield* Deferred.make<never>()
        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            loop.add(run, {
              stage: options.stage,
              order: options.order,
              invalidate: options.invalidate,
              onError: (error) => {
                Deferred.doneUnsafe(failed, Effect.die(error))
              }
            })
          ),
          () =>
            Effect.raceFirst(
              Stream.runForEach(changes, (next) =>
                Effect.sync(() => {
                  current = next
                })).pipe(Effect.andThen(Effect.never)),
              Deferred.await(failed)
            ),
          (removeStep) => Effect.sync(removeStep)
        )
        return Component.noop
      })
  )
