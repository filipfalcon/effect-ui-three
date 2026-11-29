import type * as Renderer from "@effect/ui/Renderer"
import * as THREE from "three"
import { describe, expect, it } from "tstyche"
import { All } from "../src/All.ts"
import * as Three from "../src/Three.ts"

declare const h: Three.H<"Msg">

class Spinner extends THREE.Group {
  speed = 1
}

const Scene = Three.make({ ...Three.core, spinner: Spinner })
declare const s: Three.HOf<typeof Scene.catalogue, "Msg">

describe("core vocabulary", () => {
  it("types refs by the class each tag constructs", () => {
    expect(Three.ref("Box", "mesh")).type.toBe<Renderer.Ref<THREE.Mesh>>()
    expect(Three.ref("Camera", "perspectiveCamera")).type.toBe<
      Renderer.Ref<THREE.PerspectiveCamera>
    >()
    expect(Three.ref).type.not.toBeCallableWith("Nope", "vector3")
  })

  it("accepts props in the forms the setters take", () => {
    expect(h.mesh.set).type.toBeCallableWith({
      position: [1, 2, 3],
      scale: 2,
      rotation: [0, Math.PI, 0],
      visible: false,
      name: "box"
    })
    expect(h.meshStandardMaterial.set).type.toBeCallableWith({
      color: "hotpink",
      roughness: 0.5
    })
    expect(h.mesh.set).type.toBeCallableWith({
      position: new THREE.Vector3()
    })
  })

  it("rejects props of the wrong type and fields that aren't props", () => {
    expect(h.mesh.set).type.not.toBeCallableWith({ position: ["1", 2, 3] })
    expect(h.meshStandardMaterial.set).type.not.toBeCallableWith({
      roughness: "high"
    })
    expect(h.mesh.set).type.not.toBeCallableWith({ uuid: "x" })
    expect(h.mesh.set).type.not.toBeCallableWith({ parent: null })
    expect(h.mesh.set).type.not.toBeCallableWith({
      matrixWorld: new THREE.Matrix4()
    })
  })

  it("takes the constructor parameters of each tag's class as args", () => {
    expect(h.boxGeometry.args).type.toBeCallableWith(1, 2, 3)
    expect(h.boxGeometry.args).type.not.toBeCallableWith("1")
    expect(h.fog.args).type.toBeCallableWith("white", 1, 10)
  })

  it("gives pointer events to scene-graph objects only", () => {
    expect(h.mesh.on).type.toBeCallableWith(
      "click",
      (payload: Three.PointerPayload) =>
        payload.hit.instanceId === null ? "Msg" : undefined
    )
    for (
      const name of [
        "dblclick",
        "contextmenu",
        "pointerdown",
        "pointerenter",
        "wheel"
      ] as const
    ) {
      expect(h.mesh.on).type.toBeCallableWith(name, "Msg")
    }
    expect(h.boxGeometry.on).type.not.toBeCallableWith("click", "Msg")
    expect(h.meshBasicMaterial.on).type.not.toBeCallableWith("click", "Msg")
  })

  it("types each event's payload, with a hit only where one is certain", () => {
    expect(h.mesh.on).type.toBeCallableWith(
      "pointerdown",
      (payload: { readonly hit: Three.Hit }) =>
        payload.hit.object === "" ? undefined : "Msg"
    )
    expect(h.mesh.on).type.not.toBeCallableWith(
      "pointermove",
      (payload: { readonly hit: Three.Hit }) =>
        payload.hit.object === "" ? undefined : "Msg"
    )
    expect(h.mesh.on).type.toBeCallableWith(
      "pointermove",
      (payload: Three.PointerMovePayload) =>
        payload.hit === null ? undefined : "Msg"
    )
    expect(h.mesh.on).type.toBeCallableWith(
      "wheel",
      (payload: Three.WheelPayload) => payload.deltaY > 0 ? "Msg" : undefined
    )
  })

  it("lets only cameras be the default camera", () => {
    expect(h.perspectiveCamera.makeDefault).type.toBeCallableWith()
    expect(h.mesh.makeDefault).type.not.toBeCallableWith()
  })

  it("completes common attach paths and accepts any other", () => {
    expect(h.meshStandardMaterial.attach).type.toBeCallableWith("material")
    expect(h.fog.attach).type.toBeCallableWith("fog")
    expect(h.mesh.attach).type.toBeCallableWith("userData.preview")
  })
})

describe("made vocabularies", () => {
  it("adds tags typed by the classes added to the catalogue", () => {
    expect(s.spinner.set).type.toBeCallableWith({ speed: 2, name: "s" })
    expect(s.spinner.set).type.not.toBeCallableWith({ speed: "fast" })
    expect(Scene.ref("Spinner", "spinner")).type.toBe<Renderer.Ref<Spinner>>()
    expect(s.mesh.set).type.toBeCallableWith({ position: [0, 1, 0] })
  })

  it("refuses a tag that would shadow a name on h", () => {
    expect(Three.make).type.not.toBeCallableWith({ text: THREE.Mesh })
    expect(Three.make).type.not.toBeCallableWith({ keepAlive: THREE.Group })
  })

  it("keeps the names on h beside the tags", () => {
    expect(h.text).type.toBeCallableWith("label")
    expect(h.el).type.toBeCallableWith("group")
  })

  it("types the tags of the All vocabulary", () => {
    expect(All.ref("Knot", "torusKnotGeometry")).type.toBe<
      Renderer.Ref<THREE.TorusKnotGeometry>
    >()
    expect(All.ref).type.not.toBeCallableWith("Nope", "vector3")
  })
})
