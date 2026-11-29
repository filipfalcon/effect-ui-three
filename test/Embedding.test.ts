// @vitest-environment happy-dom
/**
 * The canvas mount's real body, in a DOM, with a stub renderer: props from
 * the page reach the scene, the scene's events reach the page's Model, and a
 * scene that crashes fails the page component that rendered the canvas.
 */
import { BrowserHost, Html } from "@effect/ui/html"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as THREE from "three"
import { App } from "../example/App.ts"
import * as ThreePlay from "../src/testing/ThreePlay.ts"
import * as Three from "../src/Three.ts"
import * as ThreeCanvas from "../src/ThreeCanvas.ts"
import type * as ThreeRenderer from "../src/ThreeRenderer.ts"
import type * as ThreeRuntime from "../src/ThreeRuntime.ts"

const settle = Effect.promise(() =>
  new Promise<void>((resolve) => setTimeout(resolve, 20))
)

/** A renderer that draws nothing, and the runtime of the last canvas started. */
const stub = () => {
  let draws = 0
  let runtime: ThreeRuntime.RuntimeShape | undefined
  const renderer: ThreeRenderer.AnyRenderer = {
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      draws++
    },
    dispose: () => {},
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    shadowMap: { enabled: false }
  }
  const factory: ThreeCanvas.RendererFactoryShape = {
    acquire: () => Effect.succeed({ renderer, backend: "WebGL" }),
    onStart: (started) => {
      runtime = started
    }
  }
  return {
    factory,
    draws: () => draws,
    runtime: () => {
      if (runtime === undefined) throw new Error("no canvas started")
      return runtime
    }
  }
}

const container = () => {
  const element = document.createElement("div")
  document.body.append(element)
  return element
}

const button = (root: Element, text: string) =>
  [...root.querySelectorAll("button")].find((b) =>
    b.textContent === text
  ) as HTMLButtonElement

describe("embedding", () => {
  it.effect("carries props into the scene and the scene's events back to the page", () =>
    Effect.gen(function*() {
      const renderers = stub()
      const element = container()
      yield* BrowserHost.mountEffect(App, {}, element).pipe(
        Effect.provideService(ThreeCanvas.RendererFactory, renderers.factory)
      )
      yield* settle
      assert.include(element.textContent, "Drawing with WebGL")
      const cubes = () =>
        renderers.runtime().scene.children[0]!.children.filter((child) =>
          child instanceof THREE.Mesh
        )
      assert.strictEqual(cubes().length, 3)

      button(element, "+ cube").click()
      yield* settle
      assert.strictEqual(cubes().length, 4)

      ThreePlay.make(renderers.runtime()).click("cube-1")
      yield* settle
      assert.include(element.textContent, "Picked cube 1.")
      assert.isAbove(renderers.draws(), 0)
    }).pipe(Effect.scoped))

  it.effect("fails the page component when the scene crashes", () =>
    Effect.gen(function*() {
      const renderers = stub()
      const Fragile = Three.component({
        name: "Fragile",
        props: Schema.Struct({ crash: Schema.Boolean }),
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: (model) => model,
        view: (h) => {
          if (h.props.crash) throw new Error("the scene broke")
          return h.group()
        }
      })
      const FragileCanvas = ThreeCanvas.make("FragileCanvas", Fragile)
      const Page = Html.component({
        name: "Page",
        model: Schema.Boolean,
        message: Schema.Boolean
      }).make({
        init: () => false,
        update: (_, crash) => crash,
        view: (h, crash) =>
          ThreeCanvas.view(h, FragileCanvas, { props: { crash } })
      })
      const root = yield* BrowserHost.mountEffect(Page, {}, container()).pipe(
        Effect.provideService(ThreeCanvas.RendererFactory, renderers.factory)
      )
      yield* settle
      assert.strictEqual(root.model(), false)
      renderers.runtime()
      root.send(true)
      yield* settle
      assert.isUndefined(root.model())
    }).pipe(Effect.scoped))
})
