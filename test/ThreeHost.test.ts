import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import * as THREE from "three"
import { Spinners, type SpinnersProps } from "../example/Spinners.ts"
import * as FrameLoop from "../src/FrameLoop.ts"
import type * as Three from "../src/Three.ts"
import * as ThreeHost from "../src/ThreeHost.ts"
import * as ThreeRoot from "../src/ThreeRoot.ts"

// Lets the runtime flush its microtask-scheduled renders and start mounts.
const settle = Effect.promise(() =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))
)

const setup = Effect.fnUntraced(function*(props: SpinnersProps) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100)
  camera.position.set(0, 0, 10)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  const loop = FrameLoop.make()
  const emitted: Array<unknown> = []
  const threeHost = ThreeHost.make({
    scene,
    camera,
    invalidate: loop.invalidate,
    emit: (event) => emitted.push(event)
  })
  const Root = ThreeRoot.make(Spinners)
  const root = yield* ThreeHost.mount(Root, props, threeHost, loop)
  yield* settle
  const group = scene.children[0] as THREE.Group
  const cubes = () =>
    group.children.filter((child): child is THREE.Mesh =>
      child instanceof THREE.Mesh
    )
  const ndcOf = (object: THREE.Object3D) => {
    scene.updateMatrixWorld()
    const p = object.getWorldPosition(new THREE.Vector3()).project(camera)
    return { x: p.x, y: p.y }
  }
  return { scene, camera, loop, threeHost, root, emitted, group, cubes, ndcOf }
})

const colorHex = (mesh: THREE.Mesh) =>
  (mesh.material as THREE.MeshStandardMaterial).color.getHexString()

const hex = (name: string) => new THREE.Color(name).getHexString()

describe("three host", () => {
  it.effect("builds the scene graph from the view", () =>
    Effect.gen(function*() {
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
    }).pipe(Effect.scoped))

  it.effect("runs a frame step per mounted Spin without any message", () =>
    Effect.gen(function*() {
      const { cubes, loop } = yield* setup({ count: 3, speed: 2 })
      assert.strictEqual(loop.stats().steps, 3)
      loop.advance(0.5)
      assert.closeTo(cubes()[0]!.rotation.y, 1, 1e-9)
      assert.closeTo(cubes()[0]!.rotation.x, 0.5, 1e-9)
    }).pipe(Effect.scoped))

  it.effect("raycasts a click to the cube's handler and emits out of the tree", () =>
    Effect.gen(function*() {
      const { cubes, emitted, ndcOf, threeHost } = yield* setup({
        count: 3,
        speed: 0
      })
      const handled = threeHost.service.pointer("click", ndcOf(cubes()[2]!))
      assert.isTrue(handled)
      yield* settle
      assert.strictEqual(colorHex(cubes()[2]!), hex("hotpink"))
      assert.deepStrictEqual(emitted, [{ _tag: "Picked", id: 2 }])
      assert.isFalse(threeHost.service.pointer("click", { x: 0.99, y: 0.99 }))
    }).pipe(Effect.scoped))

  it.effect("sends enter and leave as the pointer moves between cubes", () =>
    Effect.gen(function*() {
      const { cubes, ndcOf, threeHost } = yield* setup({ count: 3, speed: 0 })
      threeHost.service.pointer("pointermove", ndcOf(cubes()[0]!))
      yield* settle
      assert.strictEqual(colorHex(cubes()[0]!), hex("orange"))
      threeHost.service.pointer("pointermove", ndcOf(cubes()[1]!))
      yield* settle
      assert.strictEqual(colorHex(cubes()[0]!), hex("royalblue"))
      assert.strictEqual(colorHex(cubes()[1]!), hex("orange"))
      threeHost.service.pointer("pointerleave", { x: 0, y: 0 })
      yield* settle
      assert.strictEqual(colorHex(cubes()[1]!), hex("royalblue"))
    }).pipe(Effect.scoped))

  it.effect("follows new props, removes cubes, stops their steps and disposes them", () =>
    Effect.gen(function*() {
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
      assert.strictEqual(loop.stats().steps, 2)
      assert.isAbove(threeHost.stats().disposed, 0)
    }).pipe(Effect.scoped))

  it.effect("keeps nodes across a re-render and skips unchanged array props", () =>
    Effect.gen(function*() {
      const { cubes, ndcOf, threeHost } = yield* setup({ count: 3, speed: 0 })
      const before = cubes()
      const stats = threeHost.stats()
      // Hovering re-renders the whole view; every position prop is a fresh array.
      threeHost.service.pointer("pointermove", ndcOf(cubes()[1]!))
      yield* settle
      const after = threeHost.stats()
      assert.deepStrictEqual(cubes(), before)
      assert.strictEqual(after.created, stats.created)
      // Only the hovered cube's colour reaches three.js.
      assert.strictEqual(after.applied - stats.applied, 1)
      assert.isAbove(after.setProp - stats.setProp, 1)
    }).pipe(Effect.scoped))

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
      assert.strictEqual(loop.stats().steps, 0)
    }))
})

// Compile-time checks of the typed props.
export const typeChecks = (h: Three.H<never>) => [
  h.mesh.set({ position: [1, 2, 3], scale: 2, visible: false }),
  h.meshStandardMaterial.set({ color: "red", roughness: 0.5 }),
  h.boxGeometry.args(1, 2, 3),
  // @ts-expect-error position takes numbers
  h.mesh.set({ position: ["1", 2, 3] }),
  // @ts-expect-error roughness is a number
  h.meshStandardMaterial.set({ roughness: "high" }),
  // @ts-expect-error a geometry has no pointer events
  h.boxGeometry.on("click", undefined as never),
  // @ts-expect-error only cameras take makeDefault
  h.mesh.makeDefault()
]
