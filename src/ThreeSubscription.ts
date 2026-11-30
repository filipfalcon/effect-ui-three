/**
 * Subscriptions that bring the three.js runtime's inputs into a component's
 * Model as messages.
 */
import * as Subscription from "@effect/ui/Subscription"
import type * as View from "@effect/ui/View"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Interaction from "./Interaction.ts"
import type * as Three from "./Three.ts"
import * as Viewport from "./Viewport.ts"

export interface ResizePayload {
  readonly width: number
  readonly height: number
  readonly dpr: number
}

interface Declared {
  readonly handler: View.Handler<unknown, ResizePayload>
}

const invoke = (
  handler: View.Handler<unknown, ResizePayload>,
  payload: ResizePayload
): unknown =>
  typeof handler === "function"
    ? (handler as (payload: ResizePayload) => unknown)(payload)
    : handler

/**
 * Sends `handler`'s message with the viewport's size once when the
 * Subscription starts, then after each change, for a view that lays out by
 * the size.
 *
 * `subscriptions: () => [ThreeSubscription.onResize((size) => Message.Resized(size))]`
 */
export const onResize = <Msg>(
  handler: View.Handler<Msg, ResizePayload>
): Subscription.Subscription<Msg, Viewport.Viewport> =>
  Subscription.direct<Declared, Msg, Viewport.Viewport>(
    "@effect/ui-three/resize",
    undefined,
    { handler },
    (context, { emit, enter, fail }) => {
      const viewport = Context.get(context, Viewport.Viewport)
      let open = true
      const send = (size: Viewport.Size, dpr: number) =>
        enter((latest) => {
          try {
            const message = invoke(latest.handler, {
              width: size.width,
              height: size.height,
              dpr
            })
            if (message !== undefined) emit(message as Msg)
          } catch (error) {
            fail(Cause.die(error))
          }
        })
      // The current size, after attaching rather than during it.
      queueMicrotask(() => {
        if (open) send(viewport.size(), viewport.dpr())
      })
      const unlisten = viewport.listen(send)
      return () => {
        open = false
        unlisten()
      }
    }
  )

interface DeclaredMissed {
  readonly handler: View.Handler<unknown, Three.PointerInfo>
}

/**
 * Sends `handler`'s message for each click that no element got: a click on
 * empty space, or on objects without a click handler. Use it to deselect.
 *
 * `subscriptions: () => [ThreeSubscription.onPointerMissed(Message.Deselected())]`
 */
export const onPointerMissed = <Msg>(
  handler: View.Handler<Msg, Three.PointerInfo>
): Subscription.Subscription<Msg, Interaction.Interaction> =>
  Subscription.direct<DeclaredMissed, Msg, Interaction.Interaction>(
    "@effect/ui-three/pointermissed",
    undefined,
    { handler },
    (context, { emit, enter, fail }) =>
      Context.get(context, Interaction.Interaction).onMissed((info) =>
        enter((latest) => {
          try {
            const message = typeof latest.handler === "function"
              ? (latest.handler as (info: Three.PointerInfo) => unknown)(info)
              : latest.handler
            if (message !== undefined) emit(message as Msg)
          } catch (error) {
            fail(Cause.die(error))
          }
        })
      )
  )
