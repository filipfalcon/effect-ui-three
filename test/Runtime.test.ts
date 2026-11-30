/**
 * The runtime `ThreeHost.layer` builds: the camera fitted to the viewport,
 * frames and steps, the viewport as messages, and renderer settings.
 */
import { UiSchema } from "@effect/ui"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as THREE from "three"
import * as FrameLoop from "../src/FrameLoop.ts"
import * as ThreeTest from "../src/testing/ThreeTest.ts"
import * as Three from "../src/Three.ts"
import * as ThreeRenderer from "../src/ThreeRenderer.ts"
import * as ThreeSubscription from "../src/ThreeSubscription.ts"

type Step = (h: Three.H<number>) => any

/** Interaction's own step in `FrameLoop.Input`, beside the scene's. */
const inputSteps = 1

const stage = (steps: ReadonlyArray<Step>) =>
  Three.component({
    name: "Stage",
    model: Schema.Number,
    message: Schema.Number
  }).make({
    init: () => 0,
    update: (_, step) => step,
    view: (h, step) => steps[step]!(h)
  })

const wide = { size: { width: 800, height: 400 } }

describe("runtime", () => {
  describe("camera", () => {
    it.effect("fits the default camera to the viewport and keeps it fitted", () =>
      Effect.gen(function*() {
        const { runtime } = yield* ThreeTest.mount(
          stage([(h) => h.group()]),
          {},
          wide
        )
        const camera = () =>
          runtime.threeHost.service.camera() as THREE.PerspectiveCamera
        assert.strictEqual(camera().aspect, 2)
        runtime.viewport.set({ width: 300, height: 300 })
        assert.strictEqual(camera().aspect, 1)
      }).pipe(Effect.scoped))

    it.effect("fits a camera made default after the last resize", () =>
      Effect.gen(function*() {
        const { root, runtime, settle } = yield* ThreeTest.mount(
          stage([
            (h) => h.group(),
            (h) =>
              h.group(h.perspectiveCamera.set({ name: "close" }).makeDefault())
          ]),
          {},
          wide
        )
        root.send(1)
        yield* settle
        const camera = runtime.threeHost.service.camera()
        assert.instanceOf(camera, THREE.PerspectiveCamera)
        assert.strictEqual(camera!.name, "close")
        assert.strictEqual((camera as THREE.PerspectiveCamera).aspect, 2)
      }).pipe(Effect.scoped))
  })

  describe("frames", () => {
    it.effect("draws when the scene changes and stops asking for frames when idle", () =>
      Effect.gen(function*() {
        const { frame, root, runtime, settle } = yield* ThreeTest.mount(
          stage([
            (h) => h.group(h.mesh.set({ position: [0, 0, 0] })),
            (h) => h.group(h.mesh.set({ position: [1, 0, 0] }))
          ]),
          {}
        )
        let draws = 0
        runtime.loop.add(() => draws++, {
          stage: FrameLoop.Render,
          invalidate: "never"
        })
        yield* frame()
        assert.strictEqual(draws, 1)
        assert.isFalse(runtime.loop.stats().listening)
        yield* frame()
        assert.strictEqual(draws, 1)
        root.send(1)
        yield* settle
        assert.isTrue(runtime.loop.stats().listening)
        yield* frame()
        assert.strictEqual(draws, 2)
      }).pipe(Effect.scoped))

    it.effect("runs a step every frame, reading the latest args without a re-render", () =>
      Effect.gen(function*() {
        const Spin = FrameLoop.step(
          "Spin",
          { args: { speed: Schema.Number } },
          (node: THREE.Object3D, args) =>
            Effect.succeed((frame) => {
              node.rotation.y += args().speed * frame.delta
            })
        )
        const { frame, root, runtime, settle } = yield* ThreeTest.mount(
          stage([
            (h) => h.group(h.mesh.onMount(Spin({ speed: 1 }))),
            (h) => h.group(h.mesh.onMount(Spin({ speed: 3 })))
          ]),
          {}
        )
        const mesh = runtime.scene.children[0]!.children[0]!
        yield* frame(500)
        assert.closeTo(mesh.rotation.y, 0.5, 1e-9)
        root.send(1)
        yield* settle
        yield* frame(500)
        assert.closeTo(mesh.rotation.y, 2, 1e-9)
        assert.strictEqual(runtime.loop.stats().steps, 1 + inputSteps)
      }).pipe(Effect.scoped))

    it.effect("fails the component whose step throws", () =>
      Effect.gen(function*() {
        const Boom = FrameLoop.step(
          "Boom",
          { args: {} },
          () =>
            Effect.succeed(() => {
              throw new Error("boom")
            })
        )
        const { frame, root, runtime } = yield* ThreeTest.mount(
          stage([(h) => h.group(h.mesh.onMount(Boom()))]),
          {}
        )
        assert.strictEqual(root.model(), 0)
        yield* frame()
        assert.isUndefined(root.model())
        assert.strictEqual(runtime.loop.stats().steps, inputSteps)
      }).pipe(Effect.scoped))
  })

  describe("viewport", () => {
    it.effect("sends the size into the Model through onResize", () =>
      Effect.gen(function*() {
        const Message = UiSchema.TaggedEnum({
          Resized: { width: Schema.Number, height: Schema.Number }
        })
        const Sized = Three.component({
          name: "Sized",
          model: Schema.NullOr(
            Schema.Struct({ width: Schema.Number, height: Schema.Number })
          ),
          message: Message
        }).make({
          init: () => null,
          update: {
            Resized: (_, { height, width }) => ({ width, height })
          },
          subscriptions: () => [
            ThreeSubscription.onResize(({ height, width }) =>
              Message.Resized({ width, height })
            )
          ],
          view: (h) => h.group()
        })
        const { root, runtime, settle } = yield* ThreeTest.mount(
          Sized,
          {},
          wide
        )
        assert.deepStrictEqual(root.model(), { width: 800, height: 400 })
        runtime.viewport.set({ width: 640, height: 480 })
        yield* settle
        assert.deepStrictEqual(root.model(), { width: 640, height: 480 })
      }).pipe(Effect.scoped))
  })
})

describe("renderer settings", () => {
  it("maps settings onto the renderer and resets absent ones", () => {
    const renderer = {
      toneMapping: THREE.NoToneMapping,
      toneMappingExposure: 1,
      shadowMap: { enabled: false }
    } as unknown as ThreeRenderer.AnyRenderer
    ThreeRenderer.applySettings(renderer, {
      toneMapping: "aces",
      exposure: 1.5,
      shadows: true
    })
    assert.strictEqual(renderer.toneMapping, THREE.ACESFilmicToneMapping)
    assert.strictEqual(renderer.toneMappingExposure, 1.5)
    assert.isTrue(renderer.shadowMap.enabled)
    ThreeRenderer.applySettings(renderer, {})
    assert.strictEqual(renderer.toneMapping, THREE.NoToneMapping)
    assert.strictEqual(renderer.toneMappingExposure, 1)
    assert.isFalse(renderer.shadowMap.enabled)
  })
})
