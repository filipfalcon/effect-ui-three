/**
 * A `Renderer.Host` for three.js.
 *
 * The host keeps its own logical tree (parent and ordered children per node)
 * because a scene graph mixes `Object3D`s, which three parents, with
 * materials and geometries, which are assigned to a property of their
 * parent. `parentOf` and `nextOf` answer from the logical tree; the three.js
 * side is derived from it in `insertBefore` and `remove`.
 *
 * Adapted from Threlte (MIT): the `set`/`setScalar` prop heuristics,
 * dot-path props, the attach rules and the restore-on-detach behaviour.
 * Disposal is deferred to `commit`, since a node removed in one flush may be
 * re-inserted by a move in the same flush.
 */
import * as Renderer from "@effect/ui/Renderer"
import type * as View from "@effect/ui/View"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import type * as Scope from "effect/Scope"
import * as THREE from "three"
import * as FrameLoop from "./FrameLoop.ts"
import * as Three from "./Three.ts"

/** The node `createText` returns. The vocabulary allows no text, so it never shows. */
export class TextNode {
  text: string
  constructor(text: string) {
    this.text = text
  }
}

/** Where `h.keepAlive` parks a subtree: detached from the scene. */
export class Container {
  readonly _tag = "Container"
}

export type HostNode = object

type Ctor = new(...args: ReadonlyArray<any>) => object

export interface Stats {
  readonly created: number
  readonly setProp: number
  readonly applied: number
  readonly disposed: number
}

export interface MakeOptions {
  readonly scene: THREE.Scene
  /** The camera used until an element calls `makeDefault`. */
  readonly camera?: THREE.Camera | undefined
  readonly invalidate?: (() => void) | undefined
  readonly emit?: ((event: unknown) => void) | undefined
  readonly catalogue?: Readonly<Record<string, Ctor>> | undefined
}

export interface ThreeHost {
  readonly host: Renderer.Host<HostNode>
  readonly service: Three.ThreeShape
  readonly stats: () => Stats
}

const isObject3D = (node: unknown): node is THREE.Object3D =>
  (node as THREE.Object3D).isObject3D === true

const isMaterial = (node: unknown): node is THREE.Material =>
  (node as THREE.Material).isMaterial === true

const isGeometry = (node: unknown): node is THREE.BufferGeometry =>
  (node as THREE.BufferGeometry).isBufferGeometry === true

const isCamera = (node: unknown): node is THREE.Camera =>
  (node as THREE.Camera).isCamera === true

const projectionKeys = new Set([
  "fov",
  "aspect",
  "near",
  "far",
  "zoom",
  "left",
  "right",
  "top",
  "bottom"
])

const resolvePath = (
  root: object,
  path: string
):
  | { readonly target: Record<string, unknown>; readonly key: string }
  | undefined =>
{
  const parts = path.split(".")
  let target = root as Record<string, unknown>
  for (let i = 0; i < parts.length - 1; i++) {
    const next = target[parts[i]!]
    if (next === null || typeof next !== "object") return undefined
    target = next as Record<string, unknown>
  }
  return { target, key: parts[parts.length - 1]! }
}

/** Threlte's setter: `setScalar` for a number, `set(...array)`, `copy`, `set(value)`, else assign. */
const assign = (
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void => {
  const current = target[key] as any
  if (current !== null && typeof current === "object") {
    if (
      typeof value === "number" && typeof current.setScalar === "function" &&
      current.isColor !== true
    ) {
      current.setScalar(value)
      return
    }
    if (typeof current.set === "function") {
      if (Array.isArray(value)) {
        current.set(...value)
      } else if (
        value !== null && typeof value === "object" &&
        typeof current.copy === "function" &&
        (value as object).constructor === current.constructor
      ) {
        current.copy(value)
      } else {
        current.set(value)
      }
      return
    }
  }
  target[key] = value
}

const snapshot = (value: unknown): unknown =>
  value !== null && typeof value === "object" &&
    typeof (value as any).clone === "function"
    ? (value as any).clone()
    : value

const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  return Equal.equals(a, b)
}

interface EventEntry {
  handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  dispatch: Renderer.Dispatch
}

export const make = (options: MakeOptions): ThreeHost => {
  const catalogue: Readonly<Record<string, Ctor>> = {
    ...(Three.catalogue as unknown as Record<string, Ctor>),
    ...options.catalogue
  }
  const scene = options.scene
  const invalidate = options.invalidate ?? (() => {})
  const emit = options.emit ?? (() => {})

  // logical tree
  const parents = new WeakMap<HostNode, HostNode>()
  const kids = new WeakMap<HostNode, Array<HostNode>>()
  const childrenOf = (node: HostNode): Array<HostNode> => {
    let list = kids.get(node)
    if (list === undefined) {
      list = []
      kids.set(node, list)
    }
    return list
  }

  // props
  const initial = new WeakMap<HostNode, Map<string, unknown>>()
  const last = new WeakMap<HostNode, Map<string, unknown>>()
  const attachPaths = new WeakMap<HostNode, string>()
  const restore = new WeakMap<
    HostNode,
    {
      readonly target: Record<string, unknown>
      readonly key: string
      readonly value: unknown
    }
  >()

  // events
  const events = new WeakMap<HostNode, EventEntry>()
  const interactive = new Set<THREE.Object3D>()
  let hovered: ReadonlyArray<THREE.Object3D> = []
  const raycaster = new THREE.Raycaster()
  const ndcVector = new THREE.Vector2()

  let defaultCamera: THREE.Camera | undefined
  const detached = new Set<HostNode>()
  let created = 0
  let setProps = 0
  let applied = 0
  let disposed = 0

  const mapOf = (
    map: WeakMap<HostNode, Map<string, unknown>>,
    node: HostNode
  ) => {
    let entry = map.get(node)
    if (entry === undefined) {
      entry = new Map()
      map.set(node, entry)
    }
    return entry
  }

  const attachThree = (parent: HostNode, node: HostNode): void => {
    if (node instanceof TextNode || parent instanceof Container) return
    let path = attachPaths.get(node)
    if (path === undefined && !isObject3D(node)) {
      if (isMaterial(node)) path = "material"
      else if (isGeometry(node)) path = "geometry"
      else return
    }
    if (path !== undefined) {
      const resolved = resolvePath(parent, path)
      if (resolved === undefined) return
      if (!restore.has(node)) {
        restore.set(node, { ...resolved, value: resolved.target[resolved.key] })
      }
      resolved.target[resolved.key] = node
      return
    }
    if (!isObject3D(node) || !isObject3D(parent)) return
    if (node.parent !== null) node.parent.remove(node)
    // Place it before the next logical sibling that three already parents here.
    const siblings = childrenOf(parent)
    let index = parent.children.length
    for (let i = siblings.indexOf(node) + 1; i < siblings.length; i++) {
      const sibling = siblings[i]
      if (isObject3D(sibling) && sibling.parent === parent) {
        index = parent.children.indexOf(sibling)
        break
      }
    }
    parent.children.splice(index, 0, node)
    node.parent = parent
    node.dispatchEvent({ type: "added" })
    parent.dispatchEvent({ type: "childadded", child: node })
  }

  const detachThree = (node: HostNode): void => {
    const previous = restore.get(node)
    if (previous !== undefined) {
      if (previous.target[previous.key] === node) {
        previous.target[previous.key] = previous.value
      }
      restore.delete(node)
      return
    }
    if (isObject3D(node) && node.parent !== null) node.parent.remove(node)
  }

  const disposeTree = (node: HostNode): void => {
    for (const child of kids.get(node) ?? []) disposeTree(child)
    if (isObject3D(node)) {
      interactive.delete(node)
      if (defaultCamera === node) defaultCamera = undefined
    }
    events.delete(node)
    if (node !== scene && typeof (node as any).dispose === "function") {
      ;(node as any).dispose()
      disposed++
    }
  }

  const camera = (): THREE.Camera | undefined => defaultCamera ?? options.camera

  const setProp = (node: HostNode, name: string, value: unknown): void => {
    setProps++
    if (node instanceof TextNode || node instanceof Container) return
    const seen = mapOf(last, node)
    if (seen.has(name) && sameValue(seen.get(name), value)) return
    seen.set(name, value)
    applied++
    if (name === "args") {
      const args = (value ?? []) as ReadonlyArray<unknown>
      if (isGeometry(node)) {
        const fresh = new (node.constructor as Ctor)(
          ...args
        ) as THREE.BufferGeometry
        node.copy(fresh)
        ;(node as any).parameters = (fresh as any).parameters
        fresh.dispose()
      } else {
        console.warn(
          `three host: args on ${node.constructor.name} need a new key to take effect`
        )
      }
      invalidate()
      return
    }
    if (name === "attach") {
      if (value === undefined) attachPaths.delete(node)
      else attachPaths.set(node, value as string)
      const parent = parents.get(node)
      if (parent !== undefined) {
        detachThree(node)
        attachThree(parent, node)
      }
      invalidate()
      return
    }
    if (name === "makeDefault") {
      if (isCamera(node)) {
        if (value === true) defaultCamera = node
        else if (defaultCamera === node) defaultCamera = undefined
      }
      invalidate()
      return
    }
    const resolved = resolvePath(node, name)
    if (resolved === undefined) return
    const defaults = mapOf(initial, node)
    if (!defaults.has(name)) {
      defaults.set(name, snapshot(resolved.target[resolved.key]))
    }
    assign(
      resolved.target,
      resolved.key,
      value === undefined ? snapshot(defaults.get(name)) : value
    )
    if (isMaterial(node) && typeof value === "boolean") node.needsUpdate = true
    if (
      node instanceof THREE.PerspectiveCamera ||
      node instanceof THREE.OrthographicCamera
    ) {
      if (projectionKeys.has(name)) node.updateProjectionMatrix()
    }
    invalidate()
  }

  const payloadOf = (hit: THREE.Intersection): Three.PointerPayload => ({
    point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
    distance: hit.distance,
    object: hit.object.name
  })

  const fire = (
    object: THREE.Object3D,
    type: string,
    payload: Three.PointerPayload
  ): boolean => {
    const entry = events.get(object)
    const handler = entry?.handlers[type]
    if (entry === undefined || handler === undefined) return false
    return entry.dispatch(type, handler, payload)
  }

  /** Objects from `object` up whose handlers include an enter or leave. */
  const hoverChain = (
    object: THREE.Object3D | undefined
  ): Array<THREE.Object3D> => {
    const chain: Array<THREE.Object3D> = []
    for (
      let at = object;
      at !== undefined && at !== null;
      at = at.parent ?? undefined
    ) {
      const handlers = events.get(at)?.handlers
      if (
        handlers !== undefined &&
        ("pointerenter" in handlers || "pointerleave" in handlers)
      ) {
        chain.push(at)
      }
    }
    return chain
  }

  const updateHover = (hit: THREE.Intersection | undefined): void => {
    const next = hoverChain(hit?.object)
    const payload: Three.PointerPayload = hit === undefined
      ? { point: { x: 0, y: 0, z: 0 }, distance: Infinity, object: "" }
      : payloadOf(hit)
    for (const object of hovered) {
      if (!next.includes(object)) fire(object, "pointerleave", payload)
    }
    for (const object of next) {
      if (!hovered.includes(object)) fire(object, "pointerenter", payload)
    }
    hovered = next
  }

  const service: Three.ThreeShape = {
    scene,
    camera,
    invalidate,
    emit,
    pointer(type, ndc) {
      const current = camera()
      if (current === undefined) return false
      if (type === "pointerleave") {
        updateHover(undefined)
        return false
      }
      raycaster.setFromCamera(ndcVector.set(ndc.x, ndc.y), current)
      const hits = interactive.size === 0
        ? []
        : raycaster.intersectObjects([...interactive], true)
      if (type === "pointermove") updateHover(hits[0])
      for (const hit of hits) {
        for (
          let at: THREE.Object3D | null = hit.object;
          at !== null;
          at = at.parent
        ) {
          if (events.get(at)?.handlers[type] !== undefined) {
            return fire(at, type, payloadOf(hit))
          }
        }
      }
      return false
    }
  }

  const host: Renderer.Host<HostNode> = {
    createElement(tag) {
      const Ctor = catalogue[tag]
      if (Ctor === undefined) {
        throw new Error(`three host: no class for <${tag}>`)
      }
      created++
      return new Ctor()
    },
    createText: (text) => new TextNode(text),
    setText(node, text) {
      if (node instanceof TextNode) node.text = text
    },
    // Attributes have no meaning in a scene graph; `name` is a prop.
    setAttr() {},
    setProp,
    insertBefore(parent, node, ref) {
      const oldParent = parents.get(node)
      if (oldParent !== undefined) {
        const list = childrenOf(oldParent)
        list.splice(list.indexOf(node), 1)
      }
      const list = childrenOf(parent)
      const index = ref === undefined ? -1 : list.indexOf(ref)
      if (index < 0) list.push(node)
      else list.splice(index, 0, node)
      parents.set(node, parent)
      detached.delete(node)
      if (parent instanceof Container) detachThree(node)
      else attachThree(parent, node)
      invalidate()
    },
    remove(node) {
      const parent = parents.get(node)
      if (parent !== undefined) {
        const list = childrenOf(parent)
        list.splice(list.indexOf(node), 1)
        parents.delete(node)
      }
      detachThree(node)
      detached.add(node)
      invalidate()
    },
    parentOf: (node) => parents.get(node),
    nextOf(node) {
      const parent = parents.get(node)
      if (parent === undefined) return undefined
      const list = childrenOf(parent)
      return list[list.indexOf(node) + 1]
    },
    setEvents(node, handlers, dispatch) {
      if (!isObject3D(node)) return
      events.set(node, { handlers, dispatch })
      if (Three.pointerEvents.some((name) => name in handlers)) {
        interactive.add(node)
      } else interactive.delete(node)
    },
    elements: [Three.name],
    controlled: new Set(),
    runsMounts: true,
    createContainer: () => new Container(),
    commit() {
      for (const node of detached) {
        if (!parents.has(node)) disposeTree(node)
      }
      detached.clear()
      invalidate()
    }
  }

  return {
    host,
    service,
    stats: () => ({ created, setProp: setProps, applied, disposed })
  }
}

export const context = (
  threeHost: ThreeHost,
  loop: FrameLoop.FrameLoopShape
): Context.Context<Renderer.Renderer | Three.Three | FrameLoop.FrameLoop> =>
  Context.make(Renderer.Renderer, { host: threeHost.host }).pipe(
    Context.add(Three.Three, threeHost.service),
    Context.add(FrameLoop.FrameLoop, loop)
  )

/**
 * Mounts `component` into `scene`, with the three host and `loop` provided.
 * The tree lives until the caller's Scope closes.
 */
export const mount = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements
>(
  component: Parameters<
    typeof Renderer.mount<Name, Props, Model, Msg, Events, R, V>
  >[0],
  props: Props,
  threeHost: ThreeHost,
  loop: FrameLoop.FrameLoopShape
): Effect.Effect<
  Renderer.Root<Model, Msg>,
  never,
  Exclude<R, Three.Three | FrameLoop.FrameLoop> | Scope.Scope
> =>
  Effect.provideContext(
    Renderer.mount(component, props, threeHost.service.scene),
    context(threeHost, loop)
  ) as any
