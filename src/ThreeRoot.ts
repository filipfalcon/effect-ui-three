/**
 * The root a three.js tree is mounted with when something outside it, such
 * as an HTML component, owns its props.
 *
 * `Renderer.mount` takes props once and `Root` has no way to change them, so
 * the bridge keeps the scene's props as its Model: the embedder sends
 * `ReceivedProps` and the scene re-renders through an ordinary child props
 * diff. Going the other way, the scene's events reach the bridge through
 * `onEmit` and leave the tree through `Three.emit`, which a Command calls
 * so that `update` stays pure.
 *
 * All of this is plumbing a cross-host portal in `@effect/ui` would remove.
 */
import { Command, Component, UiSchema } from "@effect/ui"
import type * as View from "@effect/ui/View"
import { Effect, Schema } from "effect"
import * as Three from "./Three.ts"

export const RootMessage = UiSchema.TaggedEnum({
  ReceivedProps: { props: Schema.Any },
  Emitted: { event: Schema.Any }
})

export const ForwardEvent = Command.make(
  "ForwardEvent",
  { args: { event: Schema.Any } },
  ({ event }) =>
    Effect.map(Effect.service(Three.Three), (three) => {
      three.emit(event)
      return Component.noop
    })
)

/**
 * A component that renders as a child taking `props` and `onEmit`. Typed
 * loosely: the bridge cannot see the scene's props, events or requirements,
 * so a missing service only shows at runtime.
 */
export type SceneChild = (
  h: any,
  options: {
    readonly props: any
    readonly onEmit: (event: any) => unknown
  }
) => View.Node<any, any>

export const make = (scene: SceneChild, name = "ThreeRoot") =>
  Three.component({
    name,
    props: Schema.Any,
    model: Schema.Any,
    message: RootMessage
  }).make({
    init: ($) => $.props,
    update: {
      ReceivedProps: (_, { props }) => props,
      Emitted: ($, { event }) => $.run(ForwardEvent.make({ event }))
    },
    view: (h, model) =>
      scene(h, {
        props: model,
        onEmit: (event) => RootMessage.Emitted({ event })
      })
  })
