import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App, SpinnersCanvas } from "./App.ts"

describe("App", () => {
  it.effect("drives the 3D canvas with props and handles what it emits", () =>
    Effect.gen(function*() {
      const scene = yield* HtmlScene.make(App, {})
      scene
        .expectMount(
          SpinnersCanvas({ props: { count: 3, speed: 1 }, renderer: "webgl" })
        )
        .expect(Locator.text("Starting renderer…")).toExist()
        .mounted(SpinnersCanvas, { _tag: "RendererReady", backend: "WebGL" })
        .expect(Locator.text("Drawing with WebGL")).toExist()
        .expect(Locator.text("Click a cube.")).toExist()
        .click(HtmlLocator.role("button", { name: "+ cube" }))
        .expectMount(
          SpinnersCanvas({ props: { count: 4, speed: 1 }, renderer: "webgl" })
        )
        .click(HtmlLocator.role("button", { name: "faster" }))
        .expectMount(
          SpinnersCanvas({ props: { count: 4, speed: 1.5 }, renderer: "webgl" })
        )
        .mounted(SpinnersCanvas, { _tag: "Picked", id: 2 })
        .expect(Locator.text("Picked cube 2.")).toExist()
    }))

  it.effect("switches to a fresh WebGPU canvas and shows the backend it reports", () =>
    Effect.gen(function*() {
      const scene = yield* HtmlScene.make(App, {})
      scene
        .expectMount(
          SpinnersCanvas({ props: { count: 3, speed: 1 }, renderer: "webgl" })
        )
        .mounted(SpinnersCanvas, { _tag: "RendererReady", backend: "WebGL" })
        .click(HtmlLocator.role("button", { name: "WebGPU" }))
        .expectMount(
          SpinnersCanvas({ props: { count: 3, speed: 1 }, renderer: "webgpu" })
        )
        .expect(Locator.text("Starting renderer…")).toExist()
        .mounted(SpinnersCanvas, { _tag: "RendererReady", backend: "WebGPU" })
        .expect(Locator.text("Drawing with WebGPU")).toExist()
    }))
})
