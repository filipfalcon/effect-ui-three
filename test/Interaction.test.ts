/**
 * Pointer input through a real raycast: who gets an event, clicks, capture,
 * coalesced moves, hover and payloads.
 */
import { UiSchema } from "@effect/ui"
import { TestAnimationFrames } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as ThreePlay from "../src/testing/ThreePlay.ts"
import * as Three from "../src/Three.ts"
import * as ThreeRuntime from "../src/ThreeRuntime.ts"
import * as ThreeSubscription from "../src/ThreeSubscription.ts"
import * as Viewport from "../src/Viewport.ts"

const settle = Effect.promise(() =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))
)

const Message = UiSchema.TaggedEnum({
  Go: { step: Schema.Number },
  Saw: { what: Schema.String }
})

type Saw = (what: string) => typeof Message.Type
type Step = (h: any, saw: Saw) => any

/** Renders the step its Model names and logs what its handlers saw. */
const probe = (steps: ReadonlyArray<Step>) =>
  Three.component({
    name: "Probe",
    model: Schema.Struct({
      step: Schema.Number,
      log: Schema.Array(Schema.String)
    }),
    message: Message
  }).make({
    init: () => ({ step: 0, log: [] }),
    update: {
      Go: ($, { step }) => $.evolve({ step }),
      Saw: ($, { what }) => $.evolve({ log: (log) => [...log, what] })
    },
    subscriptions: () => [
      ThreeSubscription.onPointerMissed(Message.Saw({ what: "missed" }))
    ],
    view: (h, model) => steps[model.step]!(h, (what) => Message.Saw({ what }))
  })

const setup = Effect.fnUntraced(function*(steps: ReadonlyArray<Step>) {
  const { root, runtime } = yield* ThreeRuntime.mount(probe(steps), {}, {
    catalogue: Three.core,
    viewport: Viewport.make({ width: 800, height: 800 })
  })
  yield* settle
  const play = ThreePlay.make(runtime)
  const log = () => root.model()!.log
  const go = (step: number) =>
    Effect.andThen(Effect.sync(() => root.send(Message.Go({ step }))), settle)
  return { root, runtime, play, log, go }
})

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestAnimationFrames.layer))

/** A unit box named `name` at `x`, `z`, with its geometry. */
const box = (h: any, name: string, x = 0, z = 0, scale = 1) =>
  h.mesh.set({ name, position: [x, 0, z], scale })

describe("interaction", () => {
  describe("who gets an event", () => {
    it.effect("gives it to the innermost element with a handler, and only that one", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) =>
            h.group.set({ name: "outer" }).on("click", saw("outer")).children(
              box(h, "inner", -2).on("click", saw("inner")).children(
                h.boxGeometry
              ),
              box(h, "plain", 2).children(h.boxGeometry)
            )
        ])
        play.click("inner")
        play.click("plain")
        yield* settle
        assert.deepStrictEqual(log(), ["inner", "outer"])
      })))

    it.effect("lets a handler that returns undefined take the event anyway", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) =>
            h.group.on("click", saw("outer")).children(
              box(h, "quiet").on("click", () => undefined).children(
                h.boxGeometry
              )
            )
        ])
        play.click("quiet")
        yield* settle
        assert.deepStrictEqual(log(), [])
      })))

    it.effect("lets the nearest hit decide, even when it has no handler for the event", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) =>
            h.group(
              box(h, "front", 0, 2).on("pointerenter", saw("enter")).children(
                h.boxGeometry
              ),
              box(h, "back").on("click", saw("back")).children(h.boxGeometry)
            )
        ])
        assert.throws(() => play.click("back"), /covered by "front"/)
        assert.isFalse(play.pointer({ type: "click", ndc: { x: 0, y: 0 } }))
        yield* settle
        assert.notInclude(log(), "back")
      })))
  })

  describe("clicks", () => {
    it.effect("clicks only when the pointer stayed within a few pixels of the press", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) =>
            box(h, "big", 0, 0, 3).on("click", saw("click")).children(
              h.boxGeometry
            )
        ])
        const at = play.ndcOf("big")
        const press = (dx: number) => {
          // `dx` CSS pixels to the right, on an 800 pixel wide viewport.
          const to = { x: at.x + dx / 400, y: at.y }
          play.pointer({ type: "pointerdown", ndc: at })
          play.pointer({ type: "pointerup", ndc: to })
          return play.pointer({ type: "click", ndc: to })
        }
        assert.isFalse(press(20), "a drag doesn't click")
        assert.isTrue(press(5))
        yield* settle
        assert.deepStrictEqual(log(), ["click"])
      })))

    it.effect("sends a click no element gets to onPointerMissed", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) => box(h, "b").on("click", saw("b")).children(h.boxGeometry)
        ])
        play.pointer({ type: "click", ndc: { x: 0.9, y: 0.9 } })
        play.click("b")
        yield* settle
        assert.deepStrictEqual(log(), ["missed", "b"])
      })))
  })

  describe("capture", () => {
    it.effect("keeps a pointer's moves and release with the element that took the press", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) =>
            box(h, "handle")
              .on("pointerdown", saw("down"))
              .on(
                "pointermove",
                (p: Three.PointerMovePayload) =>
                  saw(p.hit === null ? "move off" : "move on")
              )
              .on(
                "pointerup",
                (p: Three.PointerMovePayload) =>
                  saw(p.hit === null ? "up off" : "up on")
              )
              .children(h.boxGeometry)
        ])
        const away = { x: 0.9, y: 0.9 }
        play.drag("handle", away)
        // Released: a move away reaches no one.
        play.pointer({ type: "pointermove", ndc: away })
        yield* settle
        assert.deepStrictEqual(log(), ["down", "move off", "up off"])
      })))
  })

  describe("preventDefault", () => {
    it.effect("cancels the default as the element's options say", () =>
      run(Effect.gen(function*() {
        const { play } = yield* setup([
          (h, saw) =>
            h.group(
              box(h, "message", -2)
                .on("contextmenu", saw("menu"), { preventDefault: true })
                .children(h.boxGeometry),
              box(h, "silent", 0)
                .on("contextmenu", () => undefined, { preventDefault: true })
                .children(h.boxGeometry),
              box(h, "always", 2)
                .on("contextmenu", () => undefined, {
                  preventDefault: "always"
                })
                .children(h.boxGeometry)
            )
        ])
        const prevented = (name: string) => {
          let cancelled = false
          play.pointer({
            type: "contextmenu",
            ndc: play.ndcOf(name),
            button: 2,
            prevent: () => {
              cancelled = true
            }
          })
          return cancelled
        }
        assert.isTrue(prevented("message"))
        assert.isFalse(prevented("silent"))
        assert.isTrue(prevented("always"))
      })))
  })

  describe("moves", () => {
    it.effect("raycasts the first move of a frame at once and the latest of the rest in Input", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) =>
            box(h, "pad", 0, 0, 3)
              .on(
                "pointermove",
                (p: Three.PointerMovePayload) => saw(`move ${p.ndc.x}`)
              )
              .children(h.boxGeometry)
        ])
        for (const x of [0, 0.01, 0.02]) {
          play.pointer({ type: "pointermove", ndc: { x, y: 0 } })
        }
        yield* settle
        assert.deepStrictEqual(log(), ["move 0"])
        yield* TestAnimationFrames.fire(16)
        yield* settle
        assert.deepStrictEqual(log(), ["move 0", "move 0.02"])
      })))

    it.effect("checks hover again when an object moves away under a still pointer", () =>
      run(Effect.gen(function*() {
        const { go, log, play } = yield* setup([
          (h, saw) =>
            box(h, "b")
              .on("pointerenter", saw("enter"))
              .on("pointerleave", saw("leave"))
              .children(h.boxGeometry),
          (h, saw) =>
            box(h, "b", 3)
              .on("pointerenter", saw("enter"))
              .on("pointerleave", saw("leave"))
              .children(h.boxGeometry)
        ])
        play.hover("b")
        yield* settle
        yield* go(1)
        yield* TestAnimationFrames.fire(16)
        yield* settle
        assert.deepStrictEqual(log(), ["enter", "leave"])
      })))
  })

  describe("payloads", () => {
    it.effect("reports where the ray hit and the pointer's state", () =>
      run(Effect.gen(function*() {
        const payloads: Array<Three.PointerPayload> = []
        const wheels: Array<Three.WheelPayload> = []
        const { play } = yield* setup([
          (h, saw) =>
            box(h, "b")
              .on("click", (p: Three.PointerPayload) => {
                payloads.push(p)
                return saw("click")
              })
              .on("wheel", (p: Three.WheelPayload) => {
                wheels.push(p)
                return saw("wheel")
              })
              .children(h.boxGeometry)
        ])
        play.click("b", { shift: true, pointerId: 7 })
        play.pointer({ type: "wheel", ndc: play.ndcOf("b"), deltaY: 100 })
        const [click] = payloads
        assert.closeTo(click!.hit.distance, 7.5, 1e-9)
        assert.deepStrictEqual(click!.hit.normal, { x: 0, y: 0, z: 1 })
        assert.isNotNull(click!.hit.uv)
        assert.isNotNull(click!.hit.faceIndex)
        assert.isNull(click!.hit.instanceId)
        assert.strictEqual(click!.hit.object, "b")
        assert.isTrue(click!.shift)
        assert.strictEqual(click!.pointerId, 7)
        assert.strictEqual(click!.pointerType, "mouse")
        assert.closeTo(click!.ray.origin.z, 8, 1e-9)
        assert.closeTo(click!.ray.direction.z, -1, 1e-9)
        assert.strictEqual(wheels[0]!.deltaY, 100)
      })))

    it.effect("takes a ray instead of a screen position", () =>
      run(Effect.gen(function*() {
        const { log, play } = yield* setup([
          (h, saw) =>
            box(h, "b").on("click", saw("click")).children(h.boxGeometry)
        ])
        assert.isTrue(play.pointer({
          type: "click",
          ray: {
            origin: { x: 0, y: 0, z: 20 },
            direction: { x: 0, y: 0, z: -1 }
          }
        }))
        yield* settle
        assert.deepStrictEqual(log(), ["click"])
      })))
  })
})
