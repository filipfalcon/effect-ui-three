/**
 * What one animation frame costs when N meshes rotate:
 *
 * - `FrameLoop`: each mesh has a `Spin` mount whose step mutates the node.
 *   No message, no `update`, no view, no diff.
 * - `Elm`: the angle lives in the Model and a `Ticked` message per frame
 *   re-runs the view, which the renderer diffs and the host applies.
 *
 * Timings print with `FRAME_COST=1` (and `FRAME_COST_N` for the mesh count);
 * the assertions only pin the work that reaches three.js, which does not
 * depend on the machine.
 */
import { UiSchema } from "@effect/ui"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Spin } from "../example/Spinners.ts"
import * as ThreeTest from "../src/testing/ThreeTest.ts"
import * as Three from "../src/Three.ts"

const N = Number(process.env.FRAME_COST_N ?? 500)
const FRAMES = 60
const DELTA = 1 / 60

const tick = Effect.promise(() =>
  new Promise<void>((resolve) => setImmediate(resolve))
)

/** The time `FRAMES` bare ticks take, to subtract from each run. */
const idle = Effect.gen(function*() {
  const start = performance.now()
  for (let i = 0; i < FRAMES; i++) yield* tick
  return performance.now() - start
})

const StepSpinners = Three.component({
  name: "StepSpinners",
  props: Schema.Struct({ count: Schema.Number }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: (model) => model,
  view: (h) =>
    h.group(
      ...Array.from({ length: h.props.count }, (_, id) =>
        h.mesh.key(String(id)).set({ position: [id, 0, 0] }).onMount(
          Spin({ speed: 1 })
        ))
    )
})

const ElmMessage = UiSchema.TaggedEnum({ Ticked: { delta: Schema.Number } })

const ElmSpinners = Three.component({
  name: "ElmSpinners",
  props: Schema.Struct({ count: Schema.Number }),
  model: Schema.Struct({ angle: Schema.Number }),
  message: ElmMessage
}).make({
  init: () => ({ angle: 0 }),
  update: { Ticked: ($, { delta }) => $.evolve({ angle: (a) => a + delta }) },
  view: (h, { angle }) =>
    h.group(
      ...Array.from({ length: h.props.count }, (_, id) =>
        h.mesh.key(String(id)).set({
          position: [id, 0, 0],
          rotation: [angle * 0.5, angle, 0]
        }))
    )
})

const report = (label: string, ms: number) => {
  if (process.env.FRAME_COST !== undefined) {
    console.log(
      `${label}: ${(ms / FRAMES).toFixed(3)} ms/frame for ${N} meshes`
    )
  }
}

describe("frame cost", () => {
  it.effect("a FrameLoop step reaches three.js without touching the renderer", () =>
    Effect.gen(function*() {
      const { runtime } = yield* ThreeTest.mount(StepSpinners, { count: N })
      const { loop, threeHost } = runtime
      yield* tick
      // The steps, and Interaction's own step in `FrameLoop.Input`.
      assert.strictEqual(loop.stats().steps, N + 1)
      const before = threeHost.stats()
      const start = performance.now()
      for (let i = 0; i < FRAMES; i++) {
        loop.advance(DELTA)
        yield* tick
      }
      const elapsed = performance.now() - start
      const baseline = yield* idle
      report("FrameLoop", elapsed - baseline)
      assert.strictEqual(threeHost.stats().setProp, before.setProp)
      const mesh = threeHost.service.scene.children[0]!.children[0]!
      assert.closeTo(mesh.rotation.y, FRAMES * DELTA, 1e-9)
    }).pipe(Effect.scoped))

  it.effect("an Elm message per frame re-runs the view and applies every rotation", () =>
    Effect.gen(function*() {
      const { root, runtime } = yield* ThreeTest.mount(ElmSpinners, {
        count: N
      })
      const { threeHost } = runtime
      yield* tick
      const before = threeHost.stats()
      const start = performance.now()
      for (let i = 0; i < FRAMES; i++) {
        root.send(ElmMessage.Ticked({ delta: DELTA }))
        yield* tick
      }
      const elapsed = performance.now() - start
      const baseline = yield* idle
      report("Elm", elapsed - baseline)
      const after = threeHost.stats()
      // Every frame visits both props of every mesh; only the rotation changes.
      assert.strictEqual(after.setProp - before.setProp, FRAMES * N * 2)
      assert.strictEqual(after.applied - before.applied, FRAMES * N)
      const mesh = threeHost.service.scene.children[0]!.children[0]!
      assert.closeTo(mesh.rotation.y, FRAMES * DELTA, 1e-9)
    }).pipe(Effect.scoped))
})
