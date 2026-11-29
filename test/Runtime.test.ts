import { UiSchema } from "@effect/ui"
import { TestAnimationFrames } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as THREE from "three"
import * as FrameLoop from "../src/FrameLoop.ts"
import * as Three from "../src/Three.ts"
import * as ThreeRenderer from "../src/ThreeRenderer.ts"
import * as ThreeRuntime from "../src/ThreeRuntime.ts"
import * as ThreeSubscription from "../src/ThreeSubscription.ts"
import * as Viewport from "../src/Viewport.ts"

const settle = Effect.promise(() =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))
)

const fire = (ms = 16) => Effect.andThen(TestAnimationFrames.fire(ms), settle)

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

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestAnimationFrames.layer))

const options = (viewport = Viewport.make({ width: 800, height: 400 })) => ({
  catalogue: Three.core,
  viewport
})

describe("runtime", () => {
  describe("camera", () => {
    it.effect("fits the default camera to the viewport and keeps it fitted", () =>
      run(Effect.gen(function*() {
        const viewport = Viewport.make({ width: 800, height: 400 })
        const { runtime } = yield* ThreeRuntime.mount(
          stage([(h) => h.group()]),
          {},
          options(viewport)
        )
        const camera = () =>
          runtime.threeHost.service.camera() as THREE.PerspectiveCamera
        assert.strictEqual(camera().aspect, 2)
        viewport.set({ width: 300, height: 300 })
        assert.strictEqual(camera().aspect, 1)
      })))

    it.effect("fits a camera made default after the last resize", () =>
      run(Effect.gen(function*() {
        const { root, runtime } = yield* ThreeRuntime.mount(
          stage([
            (h) => h.group(),
            (h) =>
              h.group(h.perspectiveCamera.set({ name: "close" }).makeDefault())
          ]),
          {},
          options()
        )
        yield* settle
        root.send(1)
        yield* settle
        const camera = runtime.threeHost.service.camera()
        assert.instanceOf(camera, THREE.PerspectiveCamera)
        assert.strictEqual(camera!.name, "close")
        assert.strictEqual((camera as THREE.PerspectiveCamera).aspect, 2)
      })))
  })

  describe("frames", () => {
    it.effect("draws when the scene changes and stops asking for frames when idle", () =>
      run(Effect.gen(function*() {
        const { root, runtime } = yield* ThreeRuntime.mount(
          stage([
            (h) => h.group(h.mesh.set({ position: [0, 0, 0] })),
            (h) => h.group(h.mesh.set({ position: [1, 0, 0] }))
          ]),
          {},
          options()
        )
        let draws = 0
        runtime.loop.add(() => draws++, {
          stage: FrameLoop.Render,
          invalidate: "never"
        })
        yield* settle
        yield* fire()
        assert.strictEqual(draws, 1)
        assert.isFalse(runtime.loop.stats().listening)
        yield* fire()
        assert.strictEqual(draws, 1)
        root.send(1)
        yield* settle
        assert.isTrue(runtime.loop.stats().listening)
        yield* fire()
        assert.strictEqual(draws, 2)
      })))

    it.effect("runs a step every frame, reading the latest args without a re-render", () =>
      run(Effect.gen(function*() {
        const Spin = FrameLoop.step(
          "Spin",
          { args: { speed: Schema.Number } },
          (node: THREE.Object3D, args) =>
            Effect.succeed((frame) => {
              node.rotation.y += args().speed * frame.delta
            })
        )
        const { root, runtime } = yield* ThreeRuntime.mount(
          stage([
            (h) => h.group(h.mesh.onMount(Spin({ speed: 1 }))),
            (h) => h.group(h.mesh.onMount(Spin({ speed: 3 })))
          ]),
          {},
          options()
        )
        yield* settle
        const mesh = runtime.scene.children[0]!.children[0]!
        yield* fire(500)
        assert.closeTo(mesh.rotation.y, 0.5, 1e-9)
        root.send(1)
        yield* settle
        yield* fire(500)
        assert.closeTo(mesh.rotation.y, 2, 1e-9)
        assert.strictEqual(runtime.loop.stats().steps, 1 + inputSteps)
      })))

    it.effect("fails the component whose step throws", () =>
      run(Effect.gen(function*() {
        const Boom = FrameLoop.step(
          "Boom",
          { args: {} },
          () =>
            Effect.succeed(() => {
              throw new Error("boom")
            })
        )
        const { root, runtime } = yield* ThreeRuntime.mount(
          stage([(h) => h.group(h.mesh.onMount(Boom()))]),
          {},
          options()
        )
        yield* settle
        assert.strictEqual(root.model(), 0)
        yield* fire()
        assert.isUndefined(root.model())
        assert.strictEqual(runtime.loop.stats().steps, inputSteps)
      })))
  })

  describe("viewport", () => {
    it.effect("sends the size into the Model through onResize", () =>
      run(Effect.gen(function*() {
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
        const viewport = Viewport.make({ width: 800, height: 400 })
        const { root } = yield* ThreeRuntime.mount(
          Sized,
          {},
          options(viewport)
        )
        yield* settle
        assert.deepStrictEqual(root.model(), { width: 800, height: 400 })
        viewport.set({ width: 640, height: 480 })
        yield* settle
        assert.deepStrictEqual(root.model(), { width: 640, height: 480 })
      })))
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
