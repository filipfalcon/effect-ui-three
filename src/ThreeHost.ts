/**
 * The three.js host for `@effect/ui`, as `OpenTuiHost` is for a terminal.
 *
 * - `makeHost`: the `Renderer.Host` over a scene.
 * - `layer`: the runtime around a scene without a renderer or the DOM: the
 *   host, a frame loop, the viewport, the default camera and pointer input.
 * - `layerFromRenderer`: `layer` drawing with a renderer you acquired.
 * - `layerFromCanvas`: `layerFromRenderer` on a `<canvas>`, with the renderer,
 *   its size and pointer input wired to the canvas.
 * - `mount` and `mountEffect`: a three.js app on a canvas. To embed a scene in
 *   an HTML view, use `ThreeCanvas`.
 *
 * The rest of this note is about the host itself.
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
 * **Construction.** The renderer passes an element's props to
 * `createElement(tag, props)`, so the object is constructed with
 * `props.args`. A prop never rebuilds an object, as Effect UI's `Host`
 * contract says: new `args` are copied into a geometry in place, and any
 * other class needs a new `key` to be constructed again.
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
import * as HtmlSubscription from "@effect/ui/html/HtmlSubscription"
import * as Renderer from "@effect/ui/Renderer"
import type * as View from "@effect/ui/View"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Layer from "effect/Layer"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import type * as Scope from "effect/Scope"
import * as THREE from "three"
import * as FrameLoop from "./FrameLoop.ts"
import * as Interaction from "./Interaction.ts"
import * as Three from "./Three.ts"
import * as ThreeRenderer from "./ThreeRenderer.ts"
import * as Viewport from "./Viewport.ts"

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

/**
 * The pointer handlers elements declared, for whatever hit-tests the scene.
 * The host only keeps them; `Interaction` raycasts and decides who gets what.
 */
export interface EventRegistry {
  /** The objects with a pointer handler, to raycast against. */
  readonly interactive: () => ReadonlyArray<THREE.Object3D>
  /** Whether any object has a handler for `type`. */
  readonly any: (type: Three.PointerEventName) => boolean
  /** Whether `object` has a handler for `type`. */
  readonly has: (
    object: THREE.Object3D,
    type: Three.PointerEventName
  ) => boolean
  /**
   * Gives `payload` to `object`'s handler for `type`, honouring its
   * `preventDefault` option through `prevent`. Returns whether it had one.
   */
  readonly fire: (
    object: THREE.Object3D,
    type: Three.PointerEventName,
    payload: unknown,
    prevent?: (() => void) | undefined
  ) => boolean
}

export interface ThreeHost {
  readonly host: Renderer.Host<HostNode>
  readonly service: Three.ThreeShape
  readonly events: EventRegistry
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
  readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  readonly options: Readonly<Record<string, View.EventOptions>>
  readonly dispatch: Renderer.Dispatch
}

export const makeHost = (options: MakeOptions): ThreeHost => {
  const catalogue = options.catalogue as Readonly<Record<string, Ctor>>
  const scene = options.scene
  const invalidate = options.invalidate ?? (() => {})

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
  let interactiveList: ReadonlyArray<THREE.Object3D> | undefined
  /** How many objects have a handler, per event. */
  const counts = new Map<string, number>()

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
      if (defaultCamera === node) setDefaultCamera(undefined)
      setHandlers(node, undefined)
    }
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

  const count = (
    handlers: Readonly<Record<string, unknown>> | undefined,
    by: number
  ) => {
    if (handlers === undefined) return
    for (const name of Three.pointerEvents) {
      if (name in handlers) counts.set(name, (counts.get(name) ?? 0) + by)
    }
  }

  const setHandlers = (
    node: THREE.Object3D,
    entry: EventEntry | undefined
  ): void => {
    count(events.get(node)?.handlers, -1)
    count(entry?.handlers, 1)
    const interacts = entry !== undefined &&
      Three.pointerEvents.some((name) => name in entry.handlers)
    if (entry === undefined) events.delete(node)
    else events.set(node, entry)
    if (interacts !== interactive.has(node)) {
      if (interacts) interactive.add(node)
      else interactive.delete(node)
      interactiveList = undefined
    }
  }

  const registry: EventRegistry = {
    interactive: () => interactiveList ??= [...interactive],
    any: (type) => (counts.get(type) ?? 0) > 0,
    has: (object, type) => events.get(object)?.handlers[type] !== undefined,
    fire(object, type, payload, prevent) {
      const entry = events.get(object)
      const handler = entry?.handlers[type]
      if (entry === undefined || handler === undefined) return false
      const option = entry.options[type]?.preventDefault
      if (option === "always") prevent?.()
      entry.dispatch(
        type,
        handler,
        payload,
        option === true ? prevent : undefined
      )
      return true
    }
  }

  const service: Three.ThreeShape = { scene, camera, invalidate }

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
    setEvents(node, handlers, dispatch, options) {
      if (!isObject3D(node)) return
      setHandlers(node, { handlers, options, dispatch })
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
    events: registry,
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

// ---------------------------------------------------------------------------
// the runtime
// ---------------------------------------------------------------------------

export interface LayerOptions {
  /** The catalogue of the vocabulary the scene is written in. */
  readonly catalogue: Three.Catalogue
  readonly scene?: THREE.Scene | undefined
  /** The camera used until an element calls `makeDefault`. */
  readonly camera?: THREE.Camera | undefined
  readonly mode?: FrameLoop.RenderMode | undefined
  /** The viewport to follow. A fresh one at zero size by default. */
  readonly viewport?: Viewport.ViewportShape | undefined
  /** Options for pointer input, such as the click distance or a hit filter. */
  readonly interaction?: Interaction.Options | undefined
}

export interface RuntimeShape {
  readonly scene: THREE.Scene
  readonly threeHost: ThreeHost
  readonly loop: FrameLoop.FrameLoopShape
  readonly viewport: Viewport.ViewportShape
  readonly interaction: Interaction.InteractionShape
}

/** The parts of a running scene, for whatever drives it: a canvas, a test. */
export class Runtime extends Context.Service<Runtime, RuntimeShape>()(
  "@effect/ui-three/ThreeHost/Runtime"
) {}

/** A camera looking at the origin from 8 units away. */
export const defaultCamera = (): THREE.Camera => {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100)
  camera.position.set(0, 0, 8)
  camera.lookAt(0, 0, 0)
  return camera
}

/** Fits a perspective camera's aspect to `size`. Other cameras are left as they are. */
export const fitCamera = (
  camera: THREE.Camera | undefined,
  size: Viewport.Size
): void => {
  if (
    camera instanceof THREE.PerspectiveCamera && size.width > 0 &&
    size.height > 0
  ) {
    camera.aspect = size.width / size.height
    camera.updateProjectionMatrix()
  }
}

/** What `layer` provides. */
export type Services =
  | Renderer.Renderer
  | Three.Host
  | FrameLoop.FrameLoop
  | Viewport.Viewport
  | Interaction.Interaction
  | Runtime

/**
 * The runtime around a scene, without a renderer or the DOM: a fresh host, a
 * frame loop fed by `HtmlSubscription.AnimationFrames`, the viewport, the
 * default camera fitted to it, and pointer input.
 *
 * - The host invalidates the loop at the end of every flush that changed the
 *   scene.
 * - A perspective camera that becomes the default, through `makeDefault` or
 *   as the fallback, gets the viewport's aspect and keeps it as the viewport
 *   changes.
 * - Closing the Layer stops the loop and disposes what the host still owns.
 */
export const layer = (options: LayerOptions): Layer.Layer<Services> =>
  Layer.effectContext(
    Effect.gen(function*() {
      const frames = yield* HtmlSubscription.AnimationFrames
      const loop = yield* Effect.acquireRelease(
        Effect.sync(() => FrameLoop.make({ mode: options.mode, frames })),
        (loop) => Effect.sync(loop.close)
      )
      const viewport = options.viewport ?? Viewport.make()
      const scene = options.scene ?? new THREE.Scene()
      const fit = (camera: THREE.Camera | undefined) => {
        fitCamera(camera, viewport.size())
        loop.invalidate()
      }
      const threeHost = makeHost({
        scene,
        catalogue: options.catalogue,
        camera: options.camera ?? defaultCamera(),
        invalidate: loop.invalidate,
        onCameraChange: fit
      })
      fit(threeHost.service.camera())
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          viewport.listen(() => fit(threeHost.service.camera()))
        ),
        (unlisten) => Effect.sync(unlisten)
      )
      yield* Effect.addFinalizer(() => Effect.sync(threeHost.disposeAll))
      const interaction = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Interaction.make({
            ...options.interaction,
            scene,
            camera: threeHost.service.camera,
            events: threeHost.events,
            loop,
            viewport
          })
        ),
        (interaction) => Effect.sync(interaction.close)
      )
      return Context.make(Renderer.Renderer, { host: threeHost.host }).pipe(
        Context.add(Three.Host, threeHost.service),
        Context.add(FrameLoop.FrameLoop, loop),
        Context.add(Viewport.Viewport, viewport),
        Context.add(Interaction.Interaction, interaction),
        Context.add(Runtime, { scene, threeHost, loop, viewport, interaction })
      )
    })
  )

/**
 * `layer` drawing with a renderer someone else acquired: it follows the
 * viewport's size and draws in a step in `FrameLoop.Render`, which
 * post-processing can replace. It provides the renderer as `ThreeRenderer`.
 * It touches no DOM, so it suits an offscreen canvas or a headless renderer.
 */
export const layerFromRenderer = (
  rendering: ThreeRenderer.ThreeRendererShape,
  options: LayerOptions
): Layer.Layer<Services | ThreeRenderer.ThreeRenderer> =>
  Layer.effectContext(
    Effect.gen(function*() {
      const context = yield* Layer.build(layer(options))
      const { loop, scene, threeHost, viewport } = Context.get(
        context,
        Runtime
      )
      const { renderer } = rendering
      const resize = (size: Viewport.Size, dpr: number) => {
        renderer.setPixelRatio(dpr)
        if (size.width > 0 && size.height > 0) {
          renderer.setSize(size.width, size.height, false)
        }
      }
      resize(viewport.size(), viewport.dpr())
      yield* Effect.acquireRelease(
        Effect.sync(() => viewport.listen(resize)),
        (unlisten) => Effect.sync(unlisten)
      )
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          loop.add(() => {
            const camera = threeHost.service.camera()
            if (camera !== undefined) renderer.render(scene, camera)
          }, { stage: FrameLoop.Render, invalidate: "never" })
        ),
        (remove) => Effect.sync(remove)
      )
      return Context.add(context, ThreeRenderer.ThreeRenderer, rendering)
    })
  )

// ---------------------------------------------------------------------------
// a canvas
// ---------------------------------------------------------------------------

const inputTypes: ReadonlyArray<Interaction.InputType> = [
  "pointerdown",
  "pointerup",
  "pointercancel",
  "pointermove",
  "pointerleave",
  "click",
  "dblclick",
  "contextmenu",
  "wheel"
]

const pointerTypeOf = (type: string): Three.PointerType =>
  type === "mouse" || type === "touch" || type === "pen" ? type : ""

/** A DOM pointer, mouse or wheel event as `PointerInput`, positioned over `size`. */
const inputOf = (
  type: Interaction.InputType,
  event: MouseEvent,
  size: Viewport.Size
): Interaction.PointerInput => {
  const pointer = event as Partial<PointerEvent>
  const wheel = event as Partial<WheelEvent>
  return {
    type,
    ndc: {
      x: (event.offsetX / size.width) * 2 - 1,
      y: -(event.offsetY / size.height) * 2 + 1
    },
    pointerId: pointer.pointerId ?? 1,
    pointerType: pointerTypeOf(pointer.pointerType ?? "mouse"),
    button: event.button,
    buttons: event.buttons,
    shift: event.shiftKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    meta: event.metaKey,
    deltaX: wheel.deltaX,
    deltaY: wheel.deltaY,
    deltaZ: wheel.deltaZ,
    prevent: () => event.preventDefault()
  }
}

/** Frames from `canvas`'s window, as `BrowserHost` gives a page its own. */
const framesOf = (
  canvas: HTMLCanvasElement
): HtmlSubscription.AnimationFrames => {
  const view = canvas.ownerDocument.defaultView
  return {
    now: () => view?.performance.now() ?? 0,
    listen: (listener) => {
      if (view === null || typeof view.requestAnimationFrame !== "function") {
        return () => {}
      }
      const frame = (time: number) => {
        id = view.requestAnimationFrame(frame)
        listener(time)
      }
      let id = view.requestAnimationFrame(frame)
      return () => view.cancelAnimationFrame(id)
    }
  }
}

/** The canvas's size in CSS pixels and the device pixel ratio. */
const measureCanvas = (canvas: HTMLCanvasElement) => ({
  size: { width: canvas.clientWidth, height: canvas.clientHeight },
  dpr: globalThis.devicePixelRatio ?? 1
})

export interface CanvasOptions {
  /**
   * The vocabulary the scene is written in, whose catalogue the host
   * constructs from. `Three.Core` by default.
   */
  readonly vocabulary?: Three.Vocabulary<any> | undefined
  /** Which renderer draws. `"webgl"` by default. */
  readonly renderer?: ThreeRenderer.RendererKind | undefined
  readonly settings?: ThreeRenderer.Settings | undefined
  /** The camera used until the scene marks one with `makeDefault`. */
  readonly camera?: THREE.Camera | undefined
  readonly mode?: FrameLoop.RenderMode | undefined
  readonly interaction?: Interaction.Options | undefined
}

/**
 * `layerFromRenderer` on a `<canvas>`: it acquires the renderer from
 * `ThreeRenderer.RendererFactory`, keeps the `Viewport` in step with the
 * canvas through a `ResizeObserver`, and feeds `Interaction` the canvas's
 * pointer events. Frames come from the `HtmlSubscription.AnimationFrames` in
 * context, as in a page under `BrowserHost`, or else from the canvas's
 * window. A handled press captures the pointer, so a drag that leaves
 * the canvas still reaches its element. Fails with `RendererUnavailable` when
 * the renderer can't start, such as WebGPU in a browser without it.
 */
export const layerFromCanvas = (
  canvas: HTMLCanvasElement,
  options?: CanvasOptions | undefined
): Layer.Layer<
  Services | ThreeRenderer.ThreeRenderer,
  ThreeRenderer.RendererUnavailable
> =>
  Layer.effectContext(
    Effect.gen(function*() {
      const kind = options?.renderer ?? "webgl"
      const factory = yield* ThreeRenderer.RendererFactory
      const rendering = yield* factory.acquire(kind, canvas).pipe(
        Effect.mapError((reason) =>
          new ThreeRenderer.RendererUnavailable({ renderer: kind, reason })
        )
      )
      ThreeRenderer.applySettings(rendering.renderer, options?.settings ?? {})
      const first = measureCanvas(canvas)
      const viewport = Viewport.make(first.size, first.dpr)
      // In a page, the page's frames; on their own, the canvas's window's.
      const provided = yield* HtmlSubscription.AnimationFrames
      const frames =
        provided === HtmlSubscription.AnimationFrames.defaultValue()
          ? framesOf(canvas)
          : provided
      const context = yield* Layer.build(
        layerFromRenderer(rendering, {
          catalogue: (options?.vocabulary ?? Three.Core).catalogue,
          camera: options?.camera,
          mode: options?.mode,
          interaction: options?.interaction,
          viewport
        })
      ).pipe(Effect.provideService(HtmlSubscription.AnimationFrames, frames))
      const runtime = Context.get(context, Runtime)
      if (typeof ResizeObserver === "function") {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const observer = new ResizeObserver(() => {
              const next = measureCanvas(canvas)
              viewport.set(next.size, next.dpr)
            })
            observer.observe(canvas)
            return observer
          }),
          (observer) => Effect.sync(() => observer.disconnect())
        )
      }
      for (const type of inputTypes) {
        const listener = (event: Event) => {
          const handled = runtime.interaction.input(
            inputOf(type, event as MouseEvent, viewport.size())
          )
          if (type === "pointerdown" && handled) {
            canvas.setPointerCapture?.((event as PointerEvent).pointerId)
          }
        }
        // Not passive, so a wheel handler with `preventDefault` can stop scrolling.
        const listenerOptions = { passive: false }
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            canvas.addEventListener(type, listener, listenerOptions)
          ),
          () => Effect.sync(() => canvas.removeEventListener(type, listener))
        )
      }
      factory.onStart?.(runtime)
      return context
    })
  )

// ---------------------------------------------------------------------------
// mounting
// ---------------------------------------------------------------------------

/** Options accepted by {@link mount} and {@link mountEffect}. */
export interface MountOptions<
  V extends View.Elements,
  RF = never,
  Events = unknown
> extends CanvasOptions {
  readonly key?: string | undefined
  readonly onEmit?: ((event: Events) => void) | undefined
  readonly fallback?:
    | ((
      failure: AsyncResult.Failure<never, unknown>,
      h: View.WithTags<never, {}, V>
    ) => View.Content<never, RF>)
    | undefined
  readonly query?: Renderer.QueryOptions | undefined
}

/**
 * Mounts `component` as a three.js app on `canvas`, over `layerFromCanvas`,
 * and returns its root. It lives until the caller's Scope closes. To embed a
 * scene in an HTML view instead, use `ThreeCanvas`.
 */
export const mountEffect = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never
>(
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>,
  props: Props,
  canvas: HTMLCanvasElement,
  options?: MountOptions<V, RF, Events> | undefined
): Effect.Effect<
  Renderer.Root<Model, Msg, Props>,
  ThreeRenderer.RendererUnavailable,
  | Exclude<
    R | RF,
    Services | ThreeRenderer.ThreeRenderer | Renderer.HostOf<V>
  >
  | Scope.Scope
> =>
  Effect.gen(function*() {
    const context = yield* Layer.build(layerFromCanvas(canvas, options))
    const runtime = Context.get(context, Runtime)
    return yield* Effect.provideContext(
      Renderer.mount(component, props, runtime.scene, {
        key: options?.key,
        onEmit: options?.onEmit,
        fallback: options?.fallback,
        query: options?.query,
        // A three.js app has no document head of its own.
        head: false
      }),
      context
    )
  }) as any

/** {@link mountEffect} as a Layer, for `Layer.launch`. */
export const mount = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never
>(
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>,
  props: Props,
  canvas: HTMLCanvasElement,
  options?: MountOptions<V, RF, Events> | undefined
): Layer.Layer<
  never,
  ThreeRenderer.RendererUnavailable,
  Exclude<
    R | RF,
    Services | ThreeRenderer.ThreeRenderer | Renderer.HostOf<V>
  >
> => Layer.effectDiscard(mountEffect(component, props, canvas, options))
