/**
 * The example scene end to end on the runtime: the scene graph, frame steps,
 * pointer input through a real raycast, new props and teardown.
 */
import { TestAnimationFrames } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import * as THREE from "three"
import { Spinners, type SpinnersProps } from "../example/Spinners.ts"
import * as ThreePlay from "../src/testing/ThreePlay.ts"
import * as Three from "../src/Three.ts"
import * as ThreeRoot from "../src/ThreeRoot.ts"
import * as ThreeRuntime from "../src/ThreeRuntime.ts"
import * as Viewport from "../src/Viewport.ts"

// Lets the runtime flush its microtask-scheduled renders and start mounts.
const settle = Effect.promise(() =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))
)

/** Interaction's own step in `FrameLoop.Input`, beside the scene's. */
const inputSteps = 1

const setup = Effect.fnUntraced(function*(props: SpinnersProps) {
  const emitted: Array<unknown> = []
  const { root, runtime } = yield* ThreeRuntime.mount(
    ThreeRoot.make(Spinners),
    props,
    {
      catalogue: Three.core,
      viewport: Viewport.make({ width: 800, height: 800 }),
      emit: (event) => emitted.push(event)
    }
  )
  yield* settle
  const { loop, scene, threeHost } = runtime
  const group = scene.children[0] as THREE.Group
  const cubes = () =>
    group.children.filter((child): child is THREE.Mesh =>
      child instanceof THREE.Mesh
    )
  const play = ThreePlay.make(runtime)
  return { scene, loop, threeHost, root, emitted, group, cubes, play }
})

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestAnimationFrames.layer))

const colorHex = (mesh: THREE.Mesh) =>
  (mesh.material as THREE.MeshStandardMaterial).color.getHexString()

const hex = (name: string) => new THREE.Color(name).getHexString()

describe("example scene", () => {
  it.effect("builds the scene graph from the view", () =>
    run(Effect.gen(function*() {
      const { cubes, group, scene } = yield* setup({ count: 3, speed: 1 })
      assert.strictEqual(scene.children.length, 1)
      assert.instanceOf(group.children[0], THREE.AmbientLight)
      assert.instanceOf(group.children[1], THREE.DirectionalLight)
      assert.deepStrictEqual(group.children[1]!.position.toArray(), [5, 5, 5])
      assert.deepStrictEqual(cubes().map((cube) => cube.name), [
        "cube-0",
        "cube-1",
        "cube-2"
      ])
      assert.deepStrictEqual(cubes().map((cube) => cube.position.x), [
        -1.6,
        0,
        1.6
      ])
      const first = cubes()[0]!
      assert.instanceOf(first.geometry, THREE.BoxGeometry)
      assert.instanceOf(first.material, THREE.MeshStandardMaterial)
      assert.strictEqual(colorHex(first), hex("royalblue"))
    })))

  it.effect("runs a frame step per mounted Spin without any message", () =>
    run(Effect.gen(function*() {
      const { cubes, loop } = yield* setup({ count: 3, speed: 2 })
      assert.strictEqual(loop.stats().steps, 3 + inputSteps)
      loop.advance(0.5)
      assert.closeTo(cubes()[0]!.rotation.y, 1, 1e-9)
      assert.closeTo(cubes()[0]!.rotation.x, 0.5, 1e-9)
    })))

  it.effect("raycasts a click to the cube's handler and emits out of the tree", () =>
    run(Effect.gen(function*() {
      const { cubes, emitted, play } = yield* setup({ count: 3, speed: 0 })
      play.click("cube-2")
      yield* settle
      assert.strictEqual(colorHex(cubes()[2]!), hex("hotpink"))
      assert.deepStrictEqual(emitted, [{ _tag: "Picked", id: 2 }])
      assert.isFalse(play.pointer({ type: "click", ndc: { x: 0.99, y: 0.99 } }))
    })))

  it.effect("sends enter and leave as the pointer moves between cubes", () =>
    run(Effect.gen(function*() {
      const { cubes, play } = yield* setup({ count: 3, speed: 0 })
      play.hover("cube-0")
      yield* settle
      assert.strictEqual(colorHex(cubes()[0]!), hex("orange"))
      play.hover("cube-1")
      yield* settle
      assert.strictEqual(colorHex(cubes()[0]!), hex("royalblue"))
      assert.strictEqual(colorHex(cubes()[1]!), hex("orange"))
      play.leave()
      yield* settle
      assert.strictEqual(colorHex(cubes()[1]!), hex("royalblue"))
    })))

  it.effect("follows new props, removes cubes, stops their steps and disposes them", () =>
    run(Effect.gen(function*() {
      const { cubes, loop, root, threeHost } = yield* setup({
        count: 3,
        speed: 1
      })
      const removed = cubes()[2]!
      const geometry = removed.geometry
      let disposed = false
      geometry.addEventListener("dispose", () => {
        disposed = true
      })
      root.send(
        ThreeRoot.RootMessage.ReceivedProps({ props: { count: 2, speed: 1 } })
      )
      yield* settle
      assert.deepStrictEqual(cubes().map((cube) => cube.name), [
        "cube-0",
        "cube-1"
      ])
      assert.deepStrictEqual(cubes().map((cube) => cube.position.x), [
        -0.8,
        0.8
      ])
      assert.isNull(removed.parent)
      assert.isTrue(disposed)
      assert.strictEqual(loop.stats().steps, 2 + inputSteps)
      assert.isAbove(threeHost.stats().disposed, 0)
    })))

  it.effect("keeps nodes across a re-render and skips unchanged array props", () =>
    run(Effect.gen(function*() {
      const { cubes, play, threeHost } = yield* setup({ count: 3, speed: 0 })
      const before = cubes()
      const stats = threeHost.stats()
      // Hovering re-renders the whole view; every position prop is a fresh array.
      play.hover("cube-1")
      yield* settle
      const after = threeHost.stats()
      assert.deepStrictEqual(cubes(), before)
      assert.strictEqual(after.created, stats.created)
      // Only the hovered cube's colour reaches three.js.
      assert.strictEqual(after.applied - stats.applied, 1)
      assert.isAbove(after.setProp - stats.setProp, 1)
    })))

  it.effect("tears the scene down when the Scope closes", () =>
    Effect.gen(function*() {
      const { loop, scene } = yield* Effect.scoped(
        Effect.map(
          setup({ count: 2, speed: 1 }),
          ({ loop, scene }) => ({ loop, scene })
        )
      )
      yield* settle
      assert.strictEqual(scene.children.length, 0)
      assert.isFalse(loop.stats().listening)
    }).pipe(Effect.provide(TestAnimationFrames.layer)))
})
