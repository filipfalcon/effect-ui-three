/**
 * The size and pixel ratio of the surface a scene draws to.
 *
 * Steps, mounts and Commands read it synchronously through the `Viewport`
 * service. A view never reads it: it gets the size as a message through
 * `ThreeSubscription.onResize`, so the view stays pure and the size is logged
 * and replayed like any other input.
 *
 * Whatever owns the surface sets it: the canvas from a `ResizeObserver`, a
 * test directly.
 */
import * as Context from "effect/Context"
import * as Layer from "effect/Layer"

export interface Size {
  readonly width: number
  readonly height: number
}

export interface ViewportShape {
  readonly size: () => Size
  readonly dpr: () => number
  /** Calls `listener` after each change, and returns its removal. */
  readonly listen: (listener: (size: Size, dpr: number) => void) => () => void
  /** Sets the size and pixel ratio. Listeners hear of it only if either changed. */
  readonly set: (size: Size, dpr?: number) => void
}

export class Viewport extends Context.Service<Viewport, ViewportShape>()(
  "@effect/ui-three/Viewport"
) {}

declare module "@effect/ui/Command" {
  interface FrameworkServices {
    readonly ThreeViewport: Viewport
  }
}

export const make = (
  initial: Size = { width: 0, height: 0 },
  initialDpr = 1
): ViewportShape => {
  let size = initial
  let dpr = initialDpr
  const listeners = new Set<{ readonly f: (size: Size, dpr: number) => void }>()
  return {
    size: () => size,
    dpr: () => dpr,
    listen(f) {
      const entry = { f }
      listeners.add(entry)
      return () => {
        listeners.delete(entry)
      }
    },
    set(next, nextDpr = dpr) {
      if (
        next.width === size.width && next.height === size.height &&
        nextDpr === dpr
      ) return
      size = { width: next.width, height: next.height }
      dpr = nextDpr
      for (const entry of Array.from(listeners)) {
        if (listeners.has(entry)) entry.f(size, dpr)
      }
    }
  }
}

/** Provides `viewport` as the `Viewport` service. */
export const layerFrom = (viewport: ViewportShape): Layer.Layer<Viewport> =>
  Layer.succeed(Viewport, viewport)
