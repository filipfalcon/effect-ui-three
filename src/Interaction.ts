/**
 * Pointer input on a scene: raycasting, hover, capture and clicks. It uses no
 * DOM; whatever owns the surface feeds it `PointerInput`s, with a position in
 * normalized device coordinates or a ray, so a canvas, an XR controller and a
 * test feed it alike.
 *
 * It follows Effect UI's rule for events: the innermost element with a
 * handler gets the event, and only that one, even when its handler returns
 * `undefined`. Nothing bubbles further and nothing stops propagation; a
 * parent learns of an event through its child's messages.
 *
 * - **The nearest hit decides.** Only objects with a pointer handler, and
 *   what's inside them, are tested. The event goes to the first object with a
 *   handler for it on the way up from the nearest hit, or to no one. Hits
 *   behind it never get it, so an object with a handler that returns
 *   `undefined` blocks what's behind it.
 * - **Capture.** An element that gets `pointerdown` also gets that pointer's
 *   moves and its `pointerup`, over it or not, until the pointer is released
 *   or cancelled.
 * - **Clicks.** A `click` counts when the pointer went down and up over the
 *   same element and moved no further than `clickDistance` pixels, so a drag
 *   doesn't click. A click that no element gets reaches `onMissed`.
 * - **Moves** raycast at most once per frame: the first move in a frame runs
 *   at once, and the latest of the rest runs in `FrameLoop.Input`. Nothing
 *   raycasts for moves while no element listens for moves, enter or leave.
 *   On frames that run anyway, hover is checked again, since objects may move
 *   under a still pointer.
 */
import * as Context from "effect/Context"
import * as THREE from "three"
import * as FrameLoop from "./FrameLoop.ts"
import type * as Three from "./Three.ts"
import type * as ThreeHost from "./ThreeHost.ts"
import type * as Viewport from "./Viewport.ts"

export type InputType =
  | "pointerdown"
  | "pointerup"
  | "pointercancel"
  | "pointermove"
  | "pointerleave"
  | "click"
  | "dblclick"
  | "contextmenu"
  | "wheel"

/** A pointer event, from wherever it came. Absent fields take neutral values. */
export interface PointerInput {
  readonly type: InputType
  /** Where the pointer is, in normalized device coordinates. */
  readonly ndc?: Three.Vec2 | undefined
  /** Or the ray itself, for XR controllers. It wins over `ndc`. */
  readonly ray?: Three.Ray | undefined
  readonly pointerId?: number | undefined
  readonly pointerType?: Three.PointerType | undefined
  readonly button?: number | undefined
  readonly buttons?: number | undefined
  readonly shift?: boolean | undefined
  readonly ctrl?: boolean | undefined
  readonly alt?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly deltaX?: number | undefined
  readonly deltaY?: number | undefined
  readonly deltaZ?: number | undefined
  /** Cancels the platform's default, for handlers with `preventDefault`. */
  readonly prevent?: (() => void) | undefined
}

export interface Options {
  /** How far, in CSS pixels, a press may move and still click. 8 by default. */
  readonly clickDistance?: number | undefined
  /** Narrows the hits, nearest first, before the nearest one decides. */
  readonly filter?:
    | ((
      hits: ReadonlyArray<THREE.Intersection>
    ) => ReadonlyArray<THREE.Intersection>)
    | undefined
}

/** The object the nearest hit decides on, and the hit. */
export interface Pick {
  readonly object: THREE.Object3D
  readonly intersection: THREE.Intersection
}

export interface InteractionShape {
  /** Handles `input`. Returns whether an element got it. */
  readonly input: (input: PointerInput) => boolean
  /** Runs a coalesced move now instead of in the next frame. */
  readonly flush: () => void
  /** The nearest hit at a position, without firing anything. */
  readonly pick: (input: PointerInput) => Pick | undefined
  /** Calls `listener` for each click no element got. */
  readonly onMissed: (
    listener: (info: Three.PointerInfo) => void
  ) => () => void
  readonly close: () => void
}

export class Interaction extends Context.Service<
  Interaction,
  InteractionShape
>()("@effect/ui-three/Interaction") {}

export interface MakeOptions extends Options {
  readonly scene: THREE.Scene
  readonly camera: () => THREE.Camera | undefined
  readonly events: ThreeHost.EventRegistry
  readonly loop: FrameLoop.FrameLoopShape
  readonly viewport: Viewport.ViewportShape
}

interface Press {
  readonly ndc: Three.Vec2 | undefined
  /** The element a click would go to when the pointer went down. */
  readonly target: THREE.Object3D | undefined
}

interface Cast {
  readonly info: Three.PointerInfo
  readonly hit: THREE.Intersection | undefined
}

const vec3 = (v: THREE.Vector3): Three.Vec3 => ({ x: v.x, y: v.y, z: v.z })

const within = (object: THREE.Object3D, ancestor: THREE.Object3D) => {
  for (let at: THREE.Object3D | null = object; at !== null; at = at.parent) {
    if (at === ancestor) return true
  }
  return false
}

const hitOf = (hit: THREE.Intersection): Three.Hit => ({
  point: vec3(hit.point),
  distance: hit.distance,
  normal: hit.face == null
    ? null
    : vec3(
      hit.face.normal.clone().transformDirection(hit.object.matrixWorld)
    ),
  uv: hit.uv === undefined ? null : { x: hit.uv.x, y: hit.uv.y },
  faceIndex: hit.faceIndex ?? null,
  instanceId: hit.instanceId ?? null,
  object: hit.object.name
})

/** Drops repeats of one hit, as when an object and its ancestor are both tested. */
const dedupe = (
  hits: ReadonlyArray<THREE.Intersection>
): Array<THREE.Intersection> => {
  const seen = new Set<string>()
  const out: Array<THREE.Intersection> = []
  for (const hit of hits) {
    const key = `${hit.object.uuid}/${hit.instanceId ?? ""}/${
      hit.faceIndex ?? ""
    }/${hit.distance}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(hit)
  }
  return out
}

export const make = (options: MakeOptions): InteractionShape => {
  const { camera, events, loop, scene, viewport } = options
  const clickDistance = options.clickDistance ?? 8
  const raycaster = new THREE.Raycaster()
  const ndcVector = new THREE.Vector2()
  const origin = new THREE.Vector3()
  const direction = new THREE.Vector3()

  const missed = new Set<{ readonly f: (info: Three.PointerInfo) => void }>()
  const presses = new Map<number, Press>()
  const captured = new Map<number, THREE.Object3D>()
  let hovered: ReadonlyArray<THREE.Object3D> = []
  let lastMove: PointerInput | undefined
  let lastInfo: Three.PointerInfo | undefined
  let pendingMove: PointerInput | undefined
  let movedThisFrame = false

  const hoverWanted = () =>
    events.any("pointerenter") || events.any("pointerleave")
  const moveWanted = () =>
    events.any("pointermove") || hoverWanted() || captured.size > 0 ||
    hovered.length > 0

  const cast = (input: PointerInput): Cast | undefined => {
    const view = camera()
    if (input.ray !== undefined) {
      origin.set(input.ray.origin.x, input.ray.origin.y, input.ray.origin.z)
      direction.set(
        input.ray.direction.x,
        input.ray.direction.y,
        input.ray.direction.z
      ).normalize()
      raycaster.set(origin, direction)
    } else if (input.ndc !== undefined && view !== undefined) {
      raycaster.setFromCamera(ndcVector.set(input.ndc.x, input.ndc.y), view)
    } else {
      return undefined
    }
    // Props set since the last frame have not reached the world matrices yet.
    scene.updateMatrixWorld()
    const objects = events.interactive()
    let hits: ReadonlyArray<THREE.Intersection> = objects.length === 0
      ? []
      : dedupe(raycaster.intersectObjects(objects as Array<THREE.Object3D>))
    if (options.filter !== undefined) hits = options.filter(hits)
    const info: Three.PointerInfo = {
      pointerId: input.pointerId ?? 1,
      pointerType: input.pointerType ?? "",
      button: input.button ?? 0,
      buttons: input.buttons ?? 0,
      shift: input.shift ?? false,
      ctrl: input.ctrl ?? false,
      alt: input.alt ?? false,
      meta: input.meta ?? false,
      ndc: input.ndc ?? { x: 0, y: 0 },
      ray: {
        origin: vec3(raycaster.ray.origin),
        direction: vec3(raycaster.ray.direction)
      }
    }
    lastInfo = info
    return { info, hit: hits[0] }
  }

  /** The first object with a handler for `type` on the way up from the hit. */
  const targetOf = (
    hit: THREE.Intersection | undefined,
    type: Three.PointerEventName
  ): THREE.Object3D | undefined => {
    for (
      let at: THREE.Object3D | null = hit?.object ?? null;
      at !== null;
      at = at.parent
    ) {
      if (events.has(at, type)) return at
    }
    return undefined
  }

  const fire = (
    object: THREE.Object3D,
    type: Three.PointerEventName,
    payload: unknown,
    input: PointerInput
  ) => events.fire(object, type, payload, input.prevent)

  const hover = (
    hit: THREE.Intersection | undefined,
    info: Three.PointerInfo,
    input: PointerInput
  ) => {
    const next: Array<THREE.Object3D> = []
    for (
      let at: THREE.Object3D | null = hit?.object ?? null;
      at !== null;
      at = at.parent
    ) {
      if (events.has(at, "pointerenter") || events.has(at, "pointerleave")) {
        next.push(at)
      }
    }
    for (const object of hovered) {
      if (!next.includes(object)) {
        fire(object, "pointerleave", {
          ...info,
          hit: hit === undefined ? null : hitOf(hit)
        }, input)
      }
    }
    for (const object of next) {
      if (!hovered.includes(object)) {
        fire(object, "pointerenter", { ...info, hit: hitOf(hit!) }, input)
      }
    }
    hovered = next
  }

  const move = (input: PointerInput): boolean => {
    const result = cast(input)
    if (result === undefined) return false
    const { hit, info } = result
    hover(hit, info, input)
    const holder = captured.get(info.pointerId)
    if (holder !== undefined) {
      fire(holder, "pointermove", {
        ...info,
        hit: hit !== undefined && within(hit.object, holder) ? hitOf(hit) : null
      }, input)
      return true
    }
    const target = targetOf(hit, "pointermove")
    if (target === undefined) return false
    return fire(target, "pointermove", { ...info, hit: hitOf(hit!) }, input)
  }

  const flush = () => {
    movedThisFrame = false
    const input = pendingMove
    if (input === undefined) return
    pendingMove = undefined
    move(input)
  }

  /** The press of a pointer, or the only press when the click's id differs. */
  const takePress = (pointerId: number): Press | undefined => {
    const press = presses.get(pointerId) ??
      (presses.size === 1 ? presses.values().next().value : undefined)
    presses.clear()
    return press
  }

  const pixelsBetween = (
    a: Three.Vec2 | undefined,
    b: Three.Vec2 | undefined
  ) => {
    if (a === undefined || b === undefined) return 0
    const { height, width } = viewport.size()
    return Math.hypot((a.x - b.x) * width / 2, (a.y - b.y) * height / 2)
  }

  const discrete = (
    input: PointerInput,
    type: "dblclick" | "contextmenu" | "wheel"
  ): boolean => {
    const result = cast(input)
    if (result === undefined) return false
    const target = targetOf(result.hit, type)
    if (target === undefined) return false
    const payload = { ...result.info, hit: hitOf(result.hit!) }
    return fire(
      target,
      type,
      type === "wheel"
        ? {
          ...payload,
          deltaX: input.deltaX ?? 0,
          deltaY: input.deltaY ?? 0,
          deltaZ: input.deltaZ ?? 0
        }
        : payload,
      input
    )
  }

  const input = (input: PointerInput): boolean => {
    switch (input.type) {
      case "pointermove": {
        lastMove = input
        if (!moveWanted()) return false
        const id = input.pointerId ?? 1
        // A drag follows the pointer at once.
        if (captured.has(id) || !movedThisFrame) {
          movedThisFrame = true
          loop.request()
          return move(input)
        }
        pendingMove = input
        loop.request()
        return false
      }
      case "pointerdown": {
        flush()
        const result = cast(input)
        if (result === undefined) return false
        const { hit, info } = result
        presses.set(info.pointerId, {
          ndc: input.ndc,
          target: targetOf(hit, "click")
        })
        const target = targetOf(hit, "pointerdown")
        if (target === undefined) return false
        captured.set(info.pointerId, target)
        return fire(target, "pointerdown", { ...info, hit: hitOf(hit!) }, input)
      }
      case "pointerup":
      case "pointercancel": {
        flush()
        const id = input.pointerId ?? 1
        const holder = captured.get(id)
        captured.delete(id)
        if (input.type === "pointercancel") presses.delete(id)
        const result = cast(input)
        if (result === undefined) return holder !== undefined
        const { hit, info } = result
        if (holder !== undefined) {
          fire(holder, "pointerup", {
            ...info,
            hit: hit !== undefined && within(hit.object, holder)
              ? hitOf(hit)
              : null
          }, input)
          return true
        }
        const target = targetOf(hit, "pointerup")
        if (target === undefined) return false
        return fire(target, "pointerup", { ...info, hit: hitOf(hit!) }, input)
      }
      case "click": {
        const press = takePress(input.pointerId ?? 1)
        const result = cast(input)
        if (result === undefined) return false
        const { hit, info } = result
        const target = targetOf(hit, "click")
        if (press !== undefined) {
          if (press.target !== target) return false
          if (pixelsBetween(press.ndc, input.ndc) > clickDistance) return false
        }
        if (target === undefined) {
          for (const entry of Array.from(missed)) entry.f(info)
          return false
        }
        return fire(target, "click", { ...info, hit: hitOf(hit!) }, input)
      }
      case "dblclick":
      case "contextmenu":
      case "wheel":
        return discrete(input, input.type)
      case "pointerleave": {
        pendingMove = undefined
        lastMove = undefined
        if (hovered.length > 0 && lastInfo !== undefined) {
          hover(undefined, lastInfo, input)
        }
        return false
      }
    }
  }

  // Coalesced moves, and hover kept true while things move under the pointer.
  const removeStep = loop.add(() => {
    if (pendingMove !== undefined) {
      flush()
    } else {
      movedThisFrame = false
      if (lastMove !== undefined && hoverWanted()) {
        const result = cast(lastMove)
        if (result !== undefined) hover(result.hit, result.info, lastMove)
      }
    }
  }, { stage: FrameLoop.Input, invalidate: "never" })

  return {
    input,
    flush,
    pick(at) {
      const result = cast(at)
      if (result?.hit === undefined) return undefined
      return { object: result.hit.object, intersection: result.hit }
    },
    onMissed(f) {
      const entry = { f }
      missed.add(entry)
      return () => {
        missed.delete(entry)
      }
    },
    close: removeStep
  }
}
