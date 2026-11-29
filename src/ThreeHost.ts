/**
 * A `Renderer.Host` for three.js: the host core.
 *
 * **Nodes are the three.js objects themselves.** Refs and mounts receive the
 * `Mesh`, `Material` or `BufferGeometry` an element renders to, typed per
 * tag, so a mount annotated with `THREE.Object3D` fits any object.
 *
 * **The host keeps a logical tree** beside the scene graph, because a scene
 * graph mixes `Object3D`s, which three.js parents, with materials and
 * geometries, which are assigned to a property of their parent. `parentOf`
 * and `nextOf` answer from the logical tree; the three.js side follows it in
 * `insertBefore` and `remove`.
 *
 * **Construction.** `createElement(tag, props)` constructs with `props.args`
 * when the renderer passes the element's props, which
 * https://github.com/Effect-TS/effect/issues/11089 proposes. Until then the
 * renderer passes none: the object is built without arguments, and `args`
 * arriving through `setProp` is copied into a geometry in place. Any other
 * class needs a new `key` for new arguments.
 *
 * **Props** go through the setters adapted from Threlte (MIT): `setScalar`
 * for a number, `set(...array)`, `copy` for a value of the same class,
 * `set(value)`, else assignment. A prop that goes away restores the value the
 * object had before the prop was first set. Identical values are skipped,
 * since the renderer compares with `!==` and `[x, y, z]` is new every render.
 *
 * **Attach.** A material or geometry child is assigned to its parent's
 * `material` or `geometry`, any child to the path given with `attach`, and
 * the previous value comes back when it leaves. A child holding a path wins
 * over a prop of the same name on its parent; the prop's value is what comes
 * back when the child leaves.
 *
 * **Ownership.** The host disposes only what it constructed. Objects passed
 * in as prop values, such as a shared material or a loaded texture, belong to
 * whoever acquired them. A removed subtree is disposed in `commit`, if it
 * wasn't put back in the same flush, and everything still alive is disposed
 * when the host's Layer closes.
 */
import type * as Component from "@effect/ui/Component"
import * as Renderer from "@effect/ui/Renderer"
import type * as View from "@effect/ui/View"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Layer from "effect/Layer"
import * as THREE from "three"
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

export type HostNode =
  | THREE.Object3D
  | THREE.Material
  | THREE.BufferGeometry
  | TextNode
  | Container

type Ctor = new(...args: ReadonlyArray<any>) => HostNode

export interface Stats {
  /** Objects constructed by `createElement`. */
  readonly created: number
  /** `setProp` calls received. */
  readonly setProp: number
  /** `setProp` calls that changed something, after skipping identical values. */
  readonly applied: number
  /** Owned objects disposed. */
  readonly disposed: number
  /** `invalidate` calls, at most one per flush. */
  readonly invalidated: number
}

export interface MakeOptions {
  readonly scene: THREE.Scene
  /** The camera used until an element calls `makeDefault`. */
  readonly camera?: THREE.Camera | undefined
  /** Called once at the end of a flush that changed the scene. */
  readonly invalidate?: (() => void) | undefined
  readonly emit?: ((event: unknown) => void) | undefined
  /** Called when the camera `camera()` returns changes, through `makeDefault`. */
  readonly onCameraChange?:
    | ((camera: THREE.Camera | undefined) => void)
    | undefined
  /**
   * The classes the host constructs, by tag: the catalogue of the vocabulary
   * the tree renders with, such as `Three.core`.
   */
  readonly catalogue: Three.Catalogue
}

export interface ThreeHost {
  readonly host: Renderer.Host<HostNode>
  readonly service: Three.ThreeShape
  readonly stats: () => Stats
  /** Disposes every owned object still alive. The Layer calls it when it closes. */
  readonly disposeAll: () => void
}

interface Attached {
  readonly parent: HostNode
  readonly path: string
  readonly target: Record<string, unknown>
  readonly key: string
  /** What the path held before this node, restored when it leaves. */
  previous: unknown
}

interface NodeState {
  readonly owned: boolean
  parent: HostNode | undefined
  readonly kids: Array<HostNode>
  /** The path given with the `attach` prop. */
  attach: string | undefined
  /** Where this node is assigned on its parent, if it is. */
  attached: Attached | undefined
  /** On a parent: the child holding each path. */
  readonly holders: Map<string, HostNode>
  /** The last value applied per prop. */
  readonly last: Map<string, unknown>
  /** The value each prop's target had before the prop was first set. */
  readonly initial: Map<string, unknown>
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

/** A copy of a value object, so restoring it later isn't affected by `set`. */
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

const disposable = (
  node: HostNode
): node is HostNode & { dispose(): void } =>
  typeof (node as { dispose?: unknown }).dispose === "function"

interface EventEntry {
  handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  dispatch: Renderer.Dispatch
}

export const make = (options: MakeOptions): ThreeHost => {
  const catalogue = options.catalogue as Readonly<Record<string, Ctor>>
  const scene = options.scene
  const invalidate = options.invalidate ?? (() => {})
  const emit = options.emit ?? (() => {})

  const states = new WeakMap<HostNode, NodeState>()
  const newState = (owned: boolean): NodeState => ({
    owned,
    parent: undefined,
    kids: [],
    attach: undefined,
    attached: undefined,
    holders: new Map(),
    last: new Map(),
    initial: new Map()
  })
  /** Nodes the host didn't construct, such as the scene, get a state when first seen. */
  const stateOf = (node: HostNode): NodeState => {
    let state = states.get(node)
    if (state === undefined) {
      state = newState(false)
      states.set(node, state)
    }
    return state
  }

  /** Owned objects not yet disposed. */
  const live = new Set<HostNode>()
  const detached = new Set<HostNode>()
  let dirty = false

  const events = new WeakMap<HostNode, EventEntry>()
  const interactive = new Set<THREE.Object3D>()
  let hovered: ReadonlyArray<THREE.Object3D> = []
  const raycaster = new THREE.Raycaster()
  const ndcVector = new THREE.Vector2()

  let defaultCamera: THREE.Camera | undefined

  let created = 0
  let setProps = 0
  let applied = 0
  let disposed = 0
  let invalidated = 0

  // -------------------------------------------------------------------------
  // attach
  // -------------------------------------------------------------------------

  const attachPathOf = (node: HostNode, state: NodeState) =>
    state.attach ??
      (isMaterial(node)
        ? "material"
        : isGeometry(node)
        ? "geometry"
        : undefined)

  const attachThree = (parent: HostNode, node: HostNode): void => {
    if (node instanceof TextNode || parent instanceof Container) return
    const state = stateOf(node)
    const path = attachPathOf(node, state)
    if (path !== undefined) {
      const resolved = resolvePath(parent, path)
      if (resolved === undefined) return
      const parentState = stateOf(parent)
      if (!parentState.initial.has(path)) {
        parentState.initial.set(
          path,
          snapshot(resolved.target[resolved.key])
        )
      }
      state.attached = {
        parent,
        path,
        target: resolved.target,
        key: resolved.key,
        previous: resolved.target[resolved.key]
      }
      parentState.holders.set(path, node)
      resolved.target[resolved.key] = node
      return
    }
    if (!isObject3D(node) || !isObject3D(parent)) return
    if (node.parent !== null) node.parent.remove(node)
    // Place it before the next logical sibling that three.js parents here.
    const siblings = stateOf(parent).kids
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
    const state = states.get(node)
    const attached = state?.attached
    if (state !== undefined && attached !== undefined) {
      const { key, parent, path, previous, target } = attached
      if (target[key] === node) {
        target[key] = previous
      } else {
        // A later child took the path over: it now falls back to what this one held.
        const holder = stateOf(parent).holders.get(path)
        const holding = holder === undefined
          ? undefined
          : states.get(holder)?.attached
        if (holding !== undefined && holding.previous === node) {
          holding.previous = previous
        }
      }
      const parentState = stateOf(parent)
      if (parentState.holders.get(path) === node) {
        parentState.holders.delete(path)
      }
      state.attached = undefined
      return
    }
    if (isObject3D(node) && node.parent !== null) node.parent.remove(node)
  }

  // -------------------------------------------------------------------------
  // disposal
  // -------------------------------------------------------------------------

  const forget = (node: HostNode): void => {
    if (isObject3D(node)) {
      interactive.delete(node)
      if (defaultCamera === node) setDefaultCamera(undefined)
    }
    events.delete(node)
  }

  const disposeOne = (node: HostNode): void => {
    if (!live.delete(node)) return
    if (node !== scene && disposable(node)) {
      node.dispose()
      disposed++
    }
  }

  const disposeTree = (node: HostNode): void => {
    for (const child of states.get(node)?.kids ?? []) disposeTree(child)
    forget(node)
    disposeOne(node)
  }

  const disposeAll = (): void => {
    for (const node of [...live]) {
      forget(node)
      disposeOne(node)
    }
    detached.clear()
  }

  // -------------------------------------------------------------------------
  // props
  // -------------------------------------------------------------------------

  const camera = (): THREE.Camera | undefined => defaultCamera ?? options.camera

  const setDefaultCamera = (next: THREE.Camera | undefined): void => {
    if (defaultCamera === next) return
    defaultCamera = next
    dirty = true
    options.onCameraChange?.(camera())
  }

  const setProp = (node: HostNode, name: string, value: unknown): void => {
    setProps++
    if (node instanceof TextNode || node instanceof Container) return
    const state = stateOf(node)
    if (state.last.has(name) && sameValue(state.last.get(name), value)) return
    state.last.set(name, value)
    applied++
    dirty = true
    if (name === "args") {
      const args = (value ?? []) as ReadonlyArray<unknown>
      if (isGeometry(node)) {
        const fresh = new (node.constructor as Ctor)(
          ...args
        ) as THREE.BufferGeometry
        node.copy(fresh)
        ;(node as unknown as { parameters: unknown }).parameters =
          (fresh as unknown as { parameters: unknown }).parameters
        fresh.dispose()
      } else {
        console.warn(
          `three host: new args on ${node.constructor.name} need a new key to take effect`
        )
      }
      return
    }
    if (name === "attach") {
      state.attach = value === undefined ? undefined : String(value)
      if (state.parent !== undefined) {
        detachThree(node)
        attachThree(state.parent, node)
      }
      return
    }
    if (name === "makeDefault") {
      if (isCamera(node)) {
        if (value === true) setDefaultCamera(node)
        else if (defaultCamera === node) setDefaultCamera(undefined)
      }
      return
    }
    const holder = state.holders.get(name)
    if (holder !== undefined) {
      // An attached child holds this path and wins; the prop is its fallback.
      const attached = states.get(holder)?.attached
      if (attached !== undefined) {
        attached.previous = value === undefined
          ? snapshot(state.initial.get(name))
          : value
      }
      return
    }
    const resolved = resolvePath(node, name)
    if (resolved === undefined) return
    if (!state.initial.has(name)) {
      state.initial.set(name, snapshot(resolved.target[resolved.key]))
    }
    assign(
      resolved.target,
      resolved.key,
      value === undefined ? snapshot(state.initial.get(name)) : value
    )
    if (isMaterial(node) && typeof value === "boolean") node.needsUpdate = true
    if (
      (node instanceof THREE.PerspectiveCamera ||
        node instanceof THREE.OrthographicCamera) &&
      projectionKeys.has(name)
    ) {
      node.updateProjectionMatrix()
    }
  }

  // -------------------------------------------------------------------------
  // events
  // -------------------------------------------------------------------------

  const payloadOf = (hit: THREE.Intersection): Three.PointerPayload => ({
    point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
    distance: hit.distance,
    object: hit.object.name,
    uv: hit.uv === undefined ? null : { x: hit.uv.x, y: hit.uv.y },
    faceIndex: hit.faceIndex ?? null,
    instanceId: hit.instanceId ?? null
  })

  const noHit: Three.PointerPayload = {
    point: { x: 0, y: 0, z: 0 },
    distance: Infinity,
    object: "",
    uv: null,
    faceIndex: null,
    instanceId: null
  }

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
    const payload = hit === undefined ? noHit : payloadOf(hit)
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

  // -------------------------------------------------------------------------
  // host
  // -------------------------------------------------------------------------

  const host: Renderer.Host<HostNode> = {
    createElement(
      tag: string,
      props?: Readonly<Record<string, unknown>> | undefined
    ) {
      const Ctor = catalogue[tag]
      if (Ctor === undefined) {
        throw new Error(`three host: no class for <${tag}>`)
      }
      const args = props?.["args"] as ReadonlyArray<unknown> | undefined
      const node = args === undefined ? new Ctor() : new Ctor(...args)
      const state = newState(true)
      // The `setProp` of the same args that follows is then skipped.
      if (args !== undefined) state.last.set("args", args)
      states.set(node, state)
      live.add(node)
      created++
      return node
    },
    createText: (text) => new TextNode(text),
    setText(node, text) {
      if (node instanceof TextNode) node.text = text
    },
    // Attributes have no meaning in a scene graph; `name` is a prop.
    setAttr() {},
    setProp,
    insertBefore(parent, node, ref) {
      const state = stateOf(node)
      if (state.parent !== undefined) {
        const kids = stateOf(state.parent).kids
        kids.splice(kids.indexOf(node), 1)
      }
      const kids = stateOf(parent).kids
      const index = ref === undefined ? -1 : kids.indexOf(ref)
      if (index < 0) kids.push(node)
      else kids.splice(index, 0, node)
      state.parent = parent
      detached.delete(node)
      if (parent instanceof Container) detachThree(node)
      else attachThree(parent, node)
      dirty = true
    },
    remove(node) {
      const state = stateOf(node)
      if (state.parent !== undefined) {
        const kids = stateOf(state.parent).kids
        kids.splice(kids.indexOf(node), 1)
        state.parent = undefined
      }
      detachThree(node)
      detached.add(node)
      dirty = true
    },
    parentOf: (node) => states.get(node)?.parent,
    nextOf(node) {
      const parent = states.get(node)?.parent
      if (parent === undefined) return undefined
      const kids = stateOf(parent).kids
      return kids[kids.indexOf(node) + 1]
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
        // Still out of the tree at the end of the flush: it left for good.
        if (states.get(node)?.parent === undefined) disposeTree(node)
      }
      detached.clear()
      if (dirty) {
        dirty = false
        invalidated++
        invalidate()
      }
    }
  }

  return {
    host,
    service,
    stats: () => ({
      created,
      setProp: setProps,
      applied,
      disposed,
      invalidated
    }),
    disposeAll
  }
}

/**
 * Provides `threeHost` as the renderer's host and as the `Three` service, and
 * disposes everything it still owns when the Layer closes.
 */
export const layerFrom = (
  threeHost: ThreeHost
): Layer.Layer<Renderer.Renderer | Three.Three> =>
  Layer.effectContext(
    Effect.acquireRelease(
      Effect.succeed(
        Context.make(Renderer.Renderer, { host: threeHost.host }).pipe(
          Context.add(Three.Three, threeHost.service)
        )
      ),
      () => Effect.sync(threeHost.disposeAll)
    )
  )

/** A Layer with a fresh host for `options`. */
export const layer = (
  options: MakeOptions
): Layer.Layer<Renderer.Renderer | Three.Three> =>
  Layer.unwrap(Effect.sync(() => layerFrom(make(options))))

/**
 * Mounts `component` into the host's scene with the host provided. Anything
 * else the tree needs, such as a `FrameLoop`, comes from the caller. The
 * tree, and the host's Layer, live until the caller's Scope closes.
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
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>,
  props: Props,
  threeHost: ThreeHost
) =>
  Effect.gen(function*() {
    const context = yield* Layer.build(layerFrom(threeHost))
    return yield* Effect.provideContext(
      Renderer.mount(component, props, threeHost.service.scene),
      context
    )
  })
