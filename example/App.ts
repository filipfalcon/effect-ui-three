import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import * as ThreeCanvas from "../src/ThreeCanvas.ts"
import { Spinners } from "./Spinners.ts"

export const SpinnersCanvas = ThreeCanvas.make("SpinnersCanvas", Spinners)

export const AppModel = Schema.Struct({
  count: Schema.Number,
  speed: Schema.Number,
  picked: Schema.NullOr(Schema.Number),
  renderer: ThreeCanvas.RendererKind,
  /** The backend the canvas reported, once its renderer is ready. */
  backend: Schema.NullOr(Schema.String)
})

export const AppMessage = UiSchema.TaggedEnum({
  ClickedAdd: {},
  ClickedRemove: {},
  ClickedFaster: {},
  ClickedSlower: {},
  ClickedWebGL: {},
  ClickedWebGPU: {},
  PickedCube: { id: Schema.Number },
  StartedRenderer: { backend: Schema.String },
  FailedRenderer: { reason: Schema.String }
})

export const App = Html.component({
  name: "App",
  model: AppModel,
  message: AppMessage
}).make({
  init: () => ({
    count: 3,
    speed: 1,
    picked: null,
    renderer: "webgl",
    backend: null
  }),
  update: {
    ClickedAdd: ($) => $.evolve({ count: (n) => Math.min(n + 1, 8) }),
    ClickedRemove: ($) =>
      $.evolve({
        count: (n) => Math.max(n - 1, 0),
        picked: (picked) =>
          picked !== null && picked >= $.model.count - 1 ? null : picked
      }),
    ClickedFaster: ($) => $.evolve({ speed: (s) => s + 0.5 }),
    ClickedSlower: ($) => $.evolve({ speed: (s) => Math.max(s - 0.5, 0) }),
    ClickedWebGL: ($) =>
      $.model.renderer === "webgl"
        ? $.model
        : $.evolve({ renderer: "webgl", backend: null, picked: null }),
    ClickedWebGPU: ($) =>
      $.model.renderer === "webgpu"
        ? $.model
        : $.evolve({ renderer: "webgpu", backend: null, picked: null }),
    PickedCube: ($, { id }) => $.evolve({ picked: id }),
    StartedRenderer: ($, { backend }) => $.evolve({ backend }),
    FailedRenderer: ($, { reason }) =>
      $.evolve({ backend: `nothing: ${reason}` })
  },
  view: (h, model) =>
    h.main(
      h.h1("Effect UI × three.js"),
      h.p(
        "The canvas below is a second root on a three.js host. The buttons are HTML; ",
        "the cubes are scene-graph nodes rendered by the same Elm loop."
      ),
      h.div.class("row").children(
        h.button.on("click", AppMessage.ClickedRemove()).children("− cube"),
        h.button.on("click", AppMessage.ClickedAdd()).children("+ cube"),
        h.button.on("click", AppMessage.ClickedSlower()).children("slower"),
        h.button.on("click", AppMessage.ClickedFaster()).children("faster"),
        h.span(`${model.count} cubes at ${model.speed.toFixed(1)} rad/s`)
      ),
      h.div.class("row").children(
        h.button.on("click", AppMessage.ClickedWebGL())
          .attr("aria-pressed", model.renderer === "webgl" ? "true" : "false")
          .children("WebGL"),
        h.button.on("click", AppMessage.ClickedWebGPU())
          .attr("aria-pressed", model.renderer === "webgpu" ? "true" : "false")
          .children("WebGPU"),
        h.output(
          model.backend === null
            ? "Starting renderer…"
            : `Drawing with ${model.backend}`
        )
      ),
      ThreeCanvas.view(h, SpinnersCanvas, {
        props: { count: model.count, speed: model.speed },
        renderer: model.renderer,
        settings: { toneMapping: "aces" },
        onEmit: (event) => AppMessage.PickedCube({ id: event.id }),
        onReady: ({ backend }) => AppMessage.StartedRenderer({ backend }),
        onUnavailable: ({ reason }) => AppMessage.FailedRenderer({ reason })
      })
        // A new canvas per renderer: one that had a WebGL context cannot get a WebGPU one.
        .key(model.renderer)
        .attr("aria-label", "Spinning cubes"),
      h.p(
        model.picked === null ? "Click a cube." : `Picked cube ${model.picked}.`
      )
    )
})
