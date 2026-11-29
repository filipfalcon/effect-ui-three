import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as THREE from "three"
import { All, catalogue as all } from "../src/All.ts"
import * as Three from "../src/Three.ts"
import * as ThreeHost from "../src/ThreeHost.ts"

const settle = Effect.promise(() =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))
)

class Spinner extends THREE.Group {
  speed = 1
}

const Scene = Three.make({ ...Three.core, spinner: Spinner })

describe("vocabulary", () => {
  it.effect("renders a class added to the catalogue, with its own props", () =>
    Effect.gen(function*() {
      const App = Scene.component({
        name: "App",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: (model) => model,
        view: (h) =>
          h.spinner.set({ speed: 3, name: "s" }).children(h.mesh(h.boxGeometry))
      })
      const scene = new THREE.Scene()
      const threeHost = ThreeHost.make({ scene, catalogue: Scene.catalogue })
      yield* ThreeHost.mount(App, {}, threeHost)
      yield* settle
      const spinner = scene.children[0]
      assert.instanceOf(spinner, Spinner)
      assert.strictEqual((spinner as Spinner).speed, 3)
      assert.instanceOf(spinner!.children[0], THREE.Mesh)
    }).pipe(Effect.scoped))

  it("refuses a tag that would shadow a name on h", () => {
    assert.throws(
      () => Three.make({ text: THREE.Mesh } as any),
      /would shadow h\.text/
    )
  })

  it("finds every class three exports that can be a tag", () => {
    assert.strictEqual(all.mesh, THREE.Mesh)
    assert.strictEqual(all.torusKnotGeometry, THREE.TorusKnotGeometry)
    assert.strictEqual(all.meshPhysicalMaterial, THREE.MeshPhysicalMaterial)
    assert.strictEqual(all.canvasTexture, THREE.CanvasTexture)
    assert.strictEqual(all.fogExp2, THREE.FogExp2)
    assert.notProperty(all, "vector3")
    assert.notProperty(all, "webGLRenderer")
    assert.strictEqual(All.catalogue, all)
  })
})
