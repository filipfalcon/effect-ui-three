import type { Html } from "@effect/ui/html"
import type * as Mount from "@effect/ui/Mount"
import { Context, Effect, Schema } from "effect"
import { describe, expect, it } from "tstyche"
import { Spinners } from "../example/Spinners.ts"
import * as FrameLoop from "../src/FrameLoop.ts"
import * as Three from "../src/Three.ts"
import * as ThreeCanvas from "../src/ThreeCanvas.ts"

type RequirementsOf<F> = F extends Mount.Factory<any, any, any, infer R> ? R
  : never

class Telemetry extends Context.Service<Telemetry, { readonly n: number }>()(
  "Telemetry"
) {}

const Tick = FrameLoop.step(
  "Tick",
  { args: {} },
  () => Effect.map(Effect.service(Telemetry), () => () => {})
)

const Measured = Three.component({
  name: "Measured",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: (model) => model,
  view: (h) => h.group.onMount(Tick())
})

const SpinnersCanvas = ThreeCanvas.make("SpinnersCanvas", Spinners)
const MeasuredCanvas = ThreeCanvas.make("MeasuredCanvas", Measured)

declare const page: Html.Tags<"Msg">

describe("ThreeCanvas", () => {
  it("takes the scene's props as the mount's props", () => {
    expect(SpinnersCanvas).type.toBeCallableWith({
      props: { count: 3, speed: 1 },
      renderer: "webgl",
      settings: {}
    })
    expect(SpinnersCanvas).type.not.toBeCallableWith({
      props: { count: "3", speed: 1 },
      renderer: "webgl",
      settings: {}
    })
  })

  it("needs the services the scene needs, except the ones the canvas provides", () => {
    expect<RequirementsOf<typeof MeasuredCanvas>>().type.toBe<Telemetry>()
    // Spinners' steps need the frame loop, which the canvas provides.
    expect<RequirementsOf<typeof SpinnersCanvas>>().type.toBe<never>()
  })

  it("types the view's handlers by the scene's events", () => {
    expect(ThreeCanvas.view).type.toBeCallableWith(page, SpinnersCanvas, {
      props: { count: 3, speed: 1 },
      onEmit: (event: { readonly _tag: "Picked"; readonly id: number }) =>
        event.id > 0 ? "Msg" : undefined
    })
    expect(ThreeCanvas.view).type.not.toBeCallableWith(page, SpinnersCanvas, {
      props: { count: 3, speed: 1 },
      onEmit: (event: { readonly _tag: "Moved" }) =>
        event._tag === "Moved" ? "Msg" : undefined
    })
    expect(ThreeCanvas.view).type.not.toBeCallableWith(page, SpinnersCanvas, {
      props: { count: "3", speed: 1 }
    })
  })
})
