/**
 * How the host follows what the renderer asks of it: the tree, props, attach,
 * ownership and the end of a flush. Each test drives a `Stage` component
 * through views given as steps, and checks the three.js objects.
 */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as THREE from "three"
import * as Three from "../src/Three.ts"
import * as ThreeHost from "../src/ThreeHost.ts"

type Step = (h: any) => any

// Lets the runtime flush its microtask-scheduled renders.
const settle = Effect.promise(() =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))
)

/** A component whose Model is the index of the step its view renders. */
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

const setup = Effect.fnUntraced(function*(steps: ReadonlyArray<Step>) {
  const scene = new THREE.Scene()
  let invalidations = 0
  const threeHost = ThreeHost.make({
    scene,
    catalogue: Three.core,
    invalidate: () => {
      invalidations++
    }
  })
  const root = yield* ThreeHost.mount(stage(steps), {}, threeHost)
  yield* settle
  const go = (step: number) =>
    Effect.andThen(Effect.sync(() => root.send(step)), settle)
  const top = () => scene.children[0]!
  const names = (object: THREE.Object3D) =>
    object.children.map((child) => child.name)
  return {
    scene,
    threeHost,
    go,
    top,
    names,
    invalidations: () => invalidations
  }
})

const onDispose = (object: { addEventListener: (...args: any) => void }) => {
  const seen = { disposed: false }
  object.addEventListener("dispose", () => {
    seen.disposed = true
  })
  return seen
}

const group = (h: any, name: string) => h.group.key(name).set({ name })

describe("host conformance", () => {
  describe("tree", () => {
    it.effect("follows keyed inserts, moves and removals, keeping each object", () =>
      Effect.gen(function*() {
        const { go, names, top } = yield* setup([
          (h) => h.group(group(h, "a"), group(h, "b"), group(h, "c")),
          (h) => h.group(group(h, "c"), group(h, "a"), group(h, "b")),
          (h) => h.group(group(h, "a"), group(h, "x"), group(h, "b")),
          (h) => h.group(group(h, "b"))
        ])
        assert.deepStrictEqual(names(top()), ["a", "b", "c"])
        const [a, b, c] = top().children
        yield* go(1)
        assert.deepStrictEqual(names(top()), ["c", "a", "b"])
        assert.deepStrictEqual(top().children, [c, a, b])
        yield* go(2)
        assert.deepStrictEqual(names(top()), ["a", "x", "b"])
        assert.strictEqual(top().children[0], a)
        assert.strictEqual(top().children[2], b)
        assert.isNull(c!.parent)
        yield* go(3)
        assert.deepStrictEqual(top().children, [b])
      }).pipe(Effect.scoped))

    it.effect("keeps a node moved within one flush, and its owned children", () =>
      Effect.gen(function*() {
        const mesh = (h: any, name: string) =>
          h.mesh.key(name).set({ name }).children(h.meshBasicMaterial)
        const { go, names, top } = yield* setup([
          (h) => h.group(mesh(h, "a"), mesh(h, "b")),
          (h) => h.group(mesh(h, "b"), mesh(h, "a"))
        ])
        const a = top().children[0] as THREE.Mesh
        const material = onDispose(a.material as THREE.Material)
        yield* go(1)
        assert.deepStrictEqual(names(top()), ["b", "a"])
        assert.strictEqual(top().children[1], a)
        assert.isFalse(material.disposed)
      }).pipe(Effect.scoped))

    it.effect("parks a kept-alive subtree out of the scene and brings it back", () =>
      Effect.gen(function*() {
        const Child = Three.component({
          name: "Child",
          model: Schema.Null,
          message: Schema.Never
        }).make({
          init: () => null,
          update: (model) => model,
          view: (h) =>
            h.mesh.set({ name: "kept" }).children(h.meshBasicMaterial)
        })
        const { go, top } = yield* setup([
          (h) => h.group(h.keepAlive((s: any) => Child(s, { key: "c" }))),
          (h) => h.group(h.keepAlive(() => null))
        ])
        const kept = top().children[0] as THREE.Mesh
        assert.strictEqual(kept.name, "kept")
        const material = onDispose(kept.material as THREE.Material)
        yield* go(1)
        assert.deepStrictEqual(top().children, [])
        assert.isFalse(material.disposed)
        yield* go(0)
        assert.deepStrictEqual(top().children, [kept])
        assert.isFalse(material.disposed)
      }).pipe(Effect.scoped))
  })

  describe("props", () => {
    it.effect("restores what a prop's target held once the prop goes away", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh.set({ position: [1, 2, 3], scale: 2, visible: false })
                .children(h.meshStandardMaterial.set({ color: "red" }))
            ),
          (h) => h.group(h.mesh.children(h.meshStandardMaterial))
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.deepStrictEqual(mesh.position.toArray(), [1, 2, 3])
        assert.deepStrictEqual(mesh.scale.toArray(), [2, 2, 2])
        assert.isFalse(mesh.visible)
        yield* go(1)
        assert.strictEqual(top().children[0], mesh)
        assert.deepStrictEqual(mesh.position.toArray(), [0, 0, 0])
        assert.deepStrictEqual(mesh.scale.toArray(), [1, 1, 1])
        assert.isTrue(mesh.visible)
        const material = mesh.material as THREE.MeshStandardMaterial
        assert.strictEqual(material.color.getHexString(), "ffffff")
      }).pipe(Effect.scoped))

    it.effect("skips values identical to the last ones, fresh arrays included", () =>
      Effect.gen(function*() {
        const view: Step = (h) =>
          h.group(h.mesh.set({ position: [1, 2, 3], visible: true }))
        const { go, threeHost } = yield* setup([view, view])
        const before = threeHost.stats()
        yield* go(1)
        const after = threeHost.stats()
        assert.isAbove(after.setProp, before.setProp)
        assert.strictEqual(after.applied, before.applied)
      }).pipe(Effect.scoped))
  })

  describe("constructor arguments", () => {
    it.effect("constructs with the args the renderer passes at creation", () =>
      Effect.gen(function*() {
        const { threeHost, top } = yield* setup([
          (h) =>
            h.group(
              h.instancedMesh.set({ name: "many" }).args(
                undefined,
                undefined,
                5
              )
                .children(h.boxGeometry.args(2, 3, 4), h.meshBasicMaterial)
            )
        ])
        // An InstancedMesh sizes its instance buffer only in its constructor.
        const mesh = top().children[0] as THREE.InstancedMesh
        assert.strictEqual(mesh.count, 5)
        assert.strictEqual(mesh.instanceMatrix.count, 5)
        assert.deepStrictEqual(
          (mesh.geometry as THREE.BoxGeometry).parameters,
          {
            width: 2,
            height: 3,
            depth: 4,
            widthSegments: 1,
            heightSegments: 1,
            depthSegments: 1
          }
        )
        // The args reach `setProp` again after creation and are skipped; only
        // the mesh's name is applied.
        assert.strictEqual(threeHost.stats().applied, 1)
      }).pipe(Effect.scoped))

    it.effect("copies new args into a geometry, keeping the object", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.boxGeometry.args(1, 1, 1))),
          (h) => h.group(h.mesh(h.boxGeometry.args(2, 3, 4)))
        ])
        const mesh = top().children[0] as THREE.Mesh
        const geometry = mesh.geometry as THREE.BoxGeometry
        assert.strictEqual(geometry.parameters.width, 1)
        yield* go(1)
        assert.strictEqual(mesh.geometry, geometry)
        assert.strictEqual(geometry.parameters.width, 2)
        geometry.computeBoundingBox()
        assert.deepStrictEqual(geometry.boundingBox!.max.toArray(), [1, 1.5, 2])
      }).pipe(Effect.scoped))
  })

  describe("attach", () => {
    it.effect("assigns material and geometry children and restores the defaults", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh(
                h.sphereGeometry,
                h.meshStandardMaterial.set({ color: "red" })
              )
            ),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.instanceOf(mesh.geometry, THREE.SphereGeometry)
        assert.instanceOf(mesh.material, THREE.MeshStandardMaterial)
        const geometry = onDispose(mesh.geometry)
        const material = onDispose(mesh.material as THREE.Material)
        yield* go(1)
        assert.strictEqual(top().children[0], mesh)
        assert.notInstanceOf(mesh.geometry, THREE.SphereGeometry)
        assert.instanceOf(mesh.material, THREE.MeshBasicMaterial)
        assert.isTrue(geometry.disposed)
        assert.isTrue(material.disposed)
      }).pipe(Effect.scoped))

    it.effect("assigns a child to the path given with attach instead of adding it", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.perspectiveCamera.attach("userData.camera"))),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.deepStrictEqual(mesh.children, [])
        assert.instanceOf(mesh.userData.camera, THREE.PerspectiveCamera)
        yield* go(1)
        assert.isUndefined(mesh.userData.camera)
      }).pipe(Effect.scoped))

    it.effect("lets an attached child win over the parent's prop of the same name", () =>
      Effect.gen(function*() {
        const shared = new THREE.MeshBasicMaterial({ color: "blue" })
        const sharedDisposed = onDispose(shared)
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh.set({ material: shared }).children(h.meshStandardMaterial)
            ),
          (h) => h.group(h.mesh.set({ material: shared })),
          (h) => h.group()
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.instanceOf(mesh.material, THREE.MeshStandardMaterial)
        yield* go(1)
        assert.strictEqual(mesh.material as THREE.Material, shared)
        yield* go(2)
        assert.isFalse(sharedDisposed.disposed)
      }).pipe(Effect.scoped))
  })

  describe("ownership", () => {
    it.effect("disposes what it constructed, never what came in as a prop", () =>
      Effect.gen(function*() {
        const external = new THREE.BoxGeometry()
        const externalDisposed = onDispose(external)
        const { go, threeHost, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh.set({ geometry: external }).children(h.meshBasicMaterial)
            ),
          (h) => h.group()
        ])
        const mesh = top().children[0] as THREE.Mesh
        const material = onDispose(mesh.material as THREE.Material)
        yield* go(1)
        assert.isTrue(material.disposed)
        assert.isFalse(externalDisposed.disposed)
        assert.isAbove(threeHost.stats().disposed, 0)
      }).pipe(Effect.scoped))

    it.effect("disposes everything it still owns when its Layer closes", () =>
      Effect.gen(function*() {
        const seen = yield* Effect.scoped(
          Effect.map(
            setup([(h) => h.group(h.mesh(h.boxGeometry, h.meshBasicMaterial))]),
            ({ top }) => {
              const mesh = top().children[0] as THREE.Mesh
              return {
                geometry: onDispose(mesh.geometry),
                material: onDispose(mesh.material as THREE.Material)
              }
            }
          )
        )
        assert.isTrue(seen.geometry.disposed)
        assert.isTrue(seen.material.disposed)
      }))
  })

  describe("commit", () => {
    it.effect("invalidates once per flush that changed the scene, and not otherwise", () =>
      Effect.gen(function*() {
        const still: Step = (h) => h.group(h.mesh.set({ position: [1, 0, 0] }))
        const { go, invalidations } = yield* setup([
          still,
          still,
          (h) =>
            h.group(
              h.mesh.set({ position: [2, 0, 0], scale: 3, visible: false })
            )
        ])
        const start = invalidations()
        assert.isAbove(start, 0)
        yield* go(1)
        assert.strictEqual(invalidations(), start)
        yield* go(2)
        assert.strictEqual(invalidations(), start + 1)
      }).pipe(Effect.scoped))
  })
})
