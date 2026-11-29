/**
 * Pointer steps for tests, against a real raycast: find an object by name,
 * aim at the middle of its bounds, and send what a user's pointer would.
 *
 * A step fails, by throwing, when the pointer can't reach the object: when
 * no interactive object is there, or when another one covers it. A click
 * also fails when no element gets it.
 *
 * ```ts
 * const { root, runtime } = yield* ThreeRuntime.mount(Scene, {}, options)
 * const play = ThreePlay.make(runtime)
 * play.click("cube-2")
 * ```
 *
 * Messages a step causes are dispatched at once; their renders follow in a
 * microtask, as in the app.
 */
import * as THREE from "three"
import type * as Interaction from "../Interaction.ts"
import type * as Three from "../Three.ts"
import type * as ThreeRuntime from "../ThreeRuntime.ts"

export interface ThreePlay {
  /** The object named `name`. */
  readonly find: (name: string) => THREE.Object3D
  /** Where the middle of `name`'s bounds is on screen. */
  readonly ndcOf: (name: string) => Three.Vec2
  /** Sends a pointer input as it is. Returns whether an element got it. */
  readonly pointer: (input: Interaction.PointerInput) => boolean
  /** Presses and releases over `name`, and clicks. */
  readonly click: (
    name: string,
    init?: Partial<Interaction.PointerInput>
  ) => void
  /** Moves the pointer over `name`. */
  readonly hover: (name: string) => void
  /** Moves the pointer off the surface. */
  readonly leave: () => void
  /** Presses over `name`, moves to `to` and releases there. */
  readonly drag: (name: string, to: Three.Vec2) => void
}

const within = (object: THREE.Object3D, ancestor: THREE.Object3D) => {
  for (let at: THREE.Object3D | null = object; at !== null; at = at.parent) {
    if (at === ancestor) return true
  }
  return false
}

export const make = (runtime: ThreeRuntime.RuntimeShape): ThreePlay => {
  const { interaction, scene, threeHost } = runtime

  const find = (name: string): THREE.Object3D => {
    const object = scene.getObjectByName(name)
    if (object === undefined) {
      throw new Error(`ThreePlay: no object named "${name}"`)
    }
    return object
  }

  const ndcOf = (name: string): Three.Vec2 => {
    const object = find(name)
    const camera = threeHost.service.camera()
    if (camera === undefined) throw new Error("ThreePlay: no camera")
    scene.updateMatrixWorld()
    camera.updateMatrixWorld()
    const box = new THREE.Box3().setFromObject(object)
    const center = box.isEmpty()
      ? object.getWorldPosition(new THREE.Vector3())
      : box.getCenter(new THREE.Vector3())
    const projected = center.project(camera)
    return { x: projected.x, y: projected.y }
  }

  /** Fails unless the nearest interactive hit at `ndc` is `name` or inside it. */
  const reach = (name: string, ndc: Three.Vec2) => {
    const object = find(name)
    const pick = interaction.pick({ type: "pointermove", ndc })
    if (pick === undefined) {
      throw new Error(`ThreePlay: nothing interactive at "${name}"`)
    }
    if (!within(pick.object, object)) {
      const cover = pick.object.name === ""
        ? pick.object.type
        : pick.object.name
      throw new Error(`ThreePlay: "${name}" is covered by "${cover}"`)
    }
  }

  const pointer = (input: Interaction.PointerInput) => interaction.input(input)

  return {
    find,
    ndcOf,
    pointer,
    click(name, init) {
      const ndc = ndcOf(name)
      reach(name, ndc)
      const base = { pointerType: "mouse" as const, ndc, ...init }
      pointer({ ...base, type: "pointerdown", buttons: 1 })
      pointer({ ...base, type: "pointerup" })
      if (!pointer({ ...base, type: "click" })) {
        throw new Error(`ThreePlay: nothing handles click on "${name}"`)
      }
    },
    hover(name) {
      const ndc = ndcOf(name)
      reach(name, ndc)
      pointer({ type: "pointermove", ndc, pointerType: "mouse" })
      interaction.flush()
    },
    leave() {
      pointer({ type: "pointerleave" })
    },
    drag(name, to) {
      const from = ndcOf(name)
      reach(name, from)
      pointer({ type: "pointerdown", ndc: from, buttons: 1 })
      pointer({ type: "pointermove", ndc: to, buttons: 1 })
      interaction.flush()
      pointer({ type: "pointerup", ndc: to })
    }
  }
}
