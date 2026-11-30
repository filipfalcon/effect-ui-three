/**
 * Ref Commands on the objects elements render to, run from `update` with
 * their results back as messages.
 */
import { UiSchema } from "@effect/ui"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import * as THREE from "three"
import * as ThreeTest from "../src/testing/ThreeTest.ts"
import * as Three from "../src/Three.ts"
import * as ThreeCommand from "../src/ThreeCommand.ts"

const Vec3 = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  z: Schema.Number
})

const Cube = Three.ref("Cube", "mesh")
const Missing = Three.ref("Missing", "mesh")

const Message = UiSchema.TaggedEnum({
  Measure: { missing: Schema.Boolean },
  Measured: { center: Schema.NullOr(Vec3), size: Schema.NullOr(Vec3) },
  Project: {},
  Projected: {
    x: Schema.Number,
    y: Schema.Number,
    visible: Schema.Boolean
  },
  Turn: {},
  Turned: { found: Schema.Boolean },
  Redraw: {}
})

const Model = Schema.Struct({ log: Schema.Array(Schema.Unknown) })

const Probe = Three.component({
  name: "Probe",
  model: Model,
  message: Message
}).make({
  init: () => ({ log: [] }),
  update: {
    Measure: ($, { missing }) =>
      $.run(
        ThreeCommand.measure(missing ? Missing : Cube, (bounds) =>
          Message.Measured({
            center: Option.getOrNull(Option.map(bounds, (b) =>
              b.center)),
            size: Option.getOrNull(Option.map(bounds, (b) => b.size))
          }))
      ),
    Project: ($) =>
      $.run(
        ThreeCommand.project(Cube, (projection) =>
          Option.match(projection, {
            onNone: () => Message.Projected({ x: -1, y: -1, visible: false }),
            onSome: ({ visible, x, y }) => Message.Projected({ x, y, visible })
          }))
      ),
    Turn: ($) =>
      $.run(
        ThreeCommand.lookAt(Cube, { x: 0, y: 0, z: 8 }, ({ found }) =>
          Message.Turned({ found }))
      ),
    Redraw: ($) => $.run(ThreeCommand.invalidate()),
    Measured: ($, message) => $.evolve({ log: (log) => [...log, message] }),
    Projected: ($, message) => $.evolve({ log: (log) => [...log, message] }),
    Turned: ($, message) => $.evolve({ log: (log) => [...log, message] })
  },
  view: (h) =>
    h.mesh.ref(Cube).set({ name: "cube", position: [2, 0, 0] }).children(
      h.boxGeometry
    )
})

const last = (root: { readonly model: () => typeof Model.Type | undefined }) =>
  root.model()!.log.at(-1) as Record<string, unknown>

describe("ThreeCommand", () => {
  it.effect("measures an object's bounds, or reports a ref that isn't rendered", () =>
    Effect.gen(function*() {
      const { root, settle } = yield* ThreeTest.mount(Probe, {})
      root.send(Message.Measure({ missing: false }))
      yield* settle
      assert.deepStrictEqual(last(root), {
        _tag: "Measured",
        center: { x: 2, y: 0, z: 0 },
        size: { x: 1, y: 1, z: 1 }
      })
      root.send(Message.Measure({ missing: true }))
      yield* settle
      assert.deepStrictEqual(last(root), {
        _tag: "Measured",
        center: null,
        size: null
      })
    }).pipe(Effect.scoped))

  it.effect("projects an object's center onto the screen, in CSS pixels", () =>
    Effect.gen(function*() {
      const { root, settle } = yield* ThreeTest.mount(Probe, {})
      root.send(Message.Project())
      yield* settle
      const projected = last(root) as {
        readonly x: number
        readonly y: number
        readonly visible: boolean
      }
      // The default camera sits at z = 8 with a 50° view on an 800 × 800 viewport.
      const half = 8 * Math.tan(THREE.MathUtils.degToRad(25))
      assert.closeTo(projected.x, (2 / half + 1) / 2 * 800, 1e-6)
      assert.closeTo(projected.y, 400, 1e-6)
      assert.isTrue(projected.visible)
    }).pipe(Effect.scoped))

  it.effect("turns an object to face a point, and asks for a frame", () =>
    Effect.gen(function*() {
      const { root, runtime, settle } = yield* ThreeTest.mount(Probe, {})
      const mesh = runtime.scene.children[0]!
      assert.isTrue(mesh.quaternion.equals(new THREE.Quaternion()))
      root.send(Message.Turn())
      yield* settle
      assert.deepStrictEqual(last(root), { _tag: "Turned", found: true })
      assert.isFalse(mesh.quaternion.equals(new THREE.Quaternion()))
      assert.isTrue(runtime.loop.stats().listening)
    }).pipe(Effect.scoped))

  it.effect("asks for a frame without a message", () =>
    Effect.gen(function*() {
      const { frame, root, runtime, settle } = yield* ThreeTest.mount(Probe, {})
      yield* frame()
      assert.isFalse(runtime.loop.stats().listening)
      root.send(Message.Redraw())
      yield* settle
      assert.isTrue(runtime.loop.stats().listening)
      assert.deepStrictEqual(root.model()!.log, [])
    }).pipe(Effect.scoped))
})
