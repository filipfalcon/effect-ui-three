import { UiSchema } from "@effect/ui"
import { Effect, Schema } from "effect"
import type * as THREE from "three"
import * as FrameLoop from "../src/FrameLoop.ts"
import * as Three from "../src/Three.ts"

/** Rotates its node every frame, without a message per frame. */
export const Spin = FrameLoop.step(
  "Spin",
  { args: { speed: Schema.Number } },
  (node: THREE.Object3D, args) =>
    Effect.succeed((frame) => {
      const { speed } = args()
      node.rotation.x += speed * frame.delta * 0.5
      node.rotation.y += speed * frame.delta
    })
)

export const SpinnersProps = Schema.Struct({
  count: Schema.Number,
  speed: Schema.Number
})
export type SpinnersProps = typeof SpinnersProps.Type

export const SpinnersModel = Schema.Struct({
  selected: Schema.NullOr(Schema.Number),
  hovered: Schema.NullOr(Schema.Number)
})

export const SpinnersMessage = UiSchema.TaggedEnum({
  ClickedCube: { id: Schema.Number },
  EnteredCube: { id: Schema.Number },
  LeftCube: { id: Schema.Number }
})

export const SpinnersEvents = UiSchema.TaggedEnum({
  Picked: { id: Schema.Number }
})

const SPACING = 1.6

export const colorOf = (
  model: typeof SpinnersModel.Type,
  id: number
): string =>
  model.selected === id
    ? "hotpink"
    : model.hovered === id
    ? "orange"
    : "royalblue"

export const Spinners = Three.component({
  name: "Spinners",
  props: SpinnersProps,
  model: SpinnersModel,
  message: SpinnersMessage,
  events: SpinnersEvents
}).make({
  init: () => ({ selected: null, hovered: null }),
  update: {
    ClickedCube: ($, { id }) =>
      $.evolve({ selected: id }).emit(SpinnersEvents.Picked({ id })),
    EnteredCube: ($, { id }) => $.evolve({ hovered: id }),
    LeftCube: ($, { id }) =>
      $.model.hovered === id ? $.evolve({ hovered: null }) : $.model
  },
  view: (h, model) => {
    const { count, speed } = h.props
    const offset = ((count - 1) * SPACING) / 2
    return h.group(
      h.ambientLight.set({ intensity: 0.4 }),
      h.directionalLight.set({ position: [5, 5, 5], intensity: 1.5 }),
      ...Array.from({ length: count }, (_, id) =>
        h.mesh
          .key(String(id))
          .set({ name: `cube-${id}`, position: [id * SPACING - offset, 0, 0] })
          .on("click", SpinnersMessage.ClickedCube({ id }))
          .on("pointerenter", SpinnersMessage.EnteredCube({ id }))
          .on("pointerleave", SpinnersMessage.LeftCube({ id }))
          .onMount(Spin({ speed }))
          .children(
            h.boxGeometry.args(1, 1, 1),
            h.meshStandardMaterial.set({ color: colorOf(model, id) })
          ))
    )
  }
})
