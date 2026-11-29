/**
 * The three.js vocabulary for `@effect/ui`: one tag per catalogued class,
 * typed props derived from the instance, and pointer events from raycasting.
 *
 * The catalogue is small on purpose for now. A fuller one would be generated
 * from `three`'s exports, as Threlte's `T` proxy does.
 */
import * as Component from "@effect/ui/Component"
import type * as Mount from "@effect/ui/Mount"
import * as Renderer from "@effect/ui/Renderer"
import * as View from "@effect/ui/View"
import * as Context from "effect/Context"
import * as THREE from "three"

// ---------------------------------------------------------------------------
// catalogue
// ---------------------------------------------------------------------------

export const catalogue = {
  group: THREE.Group,
  mesh: THREE.Mesh,
  boxGeometry: THREE.BoxGeometry,
  sphereGeometry: THREE.SphereGeometry,
  planeGeometry: THREE.PlaneGeometry,
  torusKnotGeometry: THREE.TorusKnotGeometry,
  meshStandardMaterial: THREE.MeshStandardMaterial,
  meshBasicMaterial: THREE.MeshBasicMaterial,
  ambientLight: THREE.AmbientLight,
  directionalLight: THREE.DirectionalLight,
  pointLight: THREE.PointLight,
  perspectiveCamera: THREE.PerspectiveCamera
} as const

export type Catalogue = typeof catalogue
export type TagName = keyof Catalogue
export type NodeOf<K extends TagName> = InstanceType<Catalogue[K]>

// ---------------------------------------------------------------------------
// props
// ---------------------------------------------------------------------------

type SetArgs<T> = T extends { set: (...args: infer A) => any } ? A : never

/**
 * What a prop of type `T` accepts: the value itself, the arguments of its
 * `set` (so `[1, 2, 3]` for a `Vector3`), a scalar for `setScalar`, or a
 * colour representation for a `Color`.
 */
export type Settable<T> = T extends THREE.Color ? T | THREE.ColorRepresentation
  : T extends { set: (...args: any) => any } ?
      | T
      | Readonly<SetArgs<T>>
      | (T extends { setScalar: (s: number) => any } ? number : never)
  : T

type Omitted =
  | "id"
  | "uuid"
  | "type"
  | "parent"
  | "children"
  | "userData"
  | "animations"
  | `is${string}`

type Writable<N> = {
  readonly [
    K in keyof N as K extends Omitted ? never
      : N[K] extends (...args: any) => any ? never
      : K
  ]?: Settable<N[K]>
}

export type Props<N> = Writable<N>

// ---------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------

export interface PointerPayload {
  /** Where the ray hit, in world space. */
  readonly point: {
    readonly x: number
    readonly y: number
    readonly z: number
  }
  readonly distance: number
  /** The `name` of the object hit, which may be a descendant. */
  readonly object: string
}

export interface PointerEvents {
  readonly click: PointerPayload
  readonly pointerdown: PointerPayload
  readonly pointerup: PointerPayload
  readonly pointermove: PointerPayload
  readonly pointerenter: PointerPayload
  readonly pointerleave: PointerPayload
}

export type PointerEventName = keyof PointerEvents

export const pointerEvents: ReadonlyArray<PointerEventName> = [
  "click",
  "pointerdown",
  "pointerup",
  "pointermove",
  "pointerenter",
  "pointerleave"
]

export type EventsOf<K extends TagName> = NodeOf<K> extends THREE.Object3D
  ? PointerEvents
  : {}

// ---------------------------------------------------------------------------
// builder
// ---------------------------------------------------------------------------

type ArgsOf<Tag extends string> = Tag extends TagName
  ? ConstructorParameters<Catalogue[Tag]>
  : ReadonlyArray<unknown>

export class Element<
  out Msg,
  out R = never,
  in out E = Record<string, unknown>,
  in out Node = unknown,
  out Tag extends string = string
> extends View.ContainerBuilder<Msg, R, E, Node, Tag> {
  /** Sets several props at once, each through the `set`/`setScalar` heuristics. */
  set(props: Props<Node>): this {
    return View.withFields(this, { props: { ...this.props, ...props } })
  }

  /**
   * Constructor arguments. The host node already exists when this arrives,
   * so only geometries honour a change (by copying a fresh geometry into the
   * node). Anything else needs a new `key` to be rebuilt.
   */
  args(...args: ArgsOf<Tag>): this {
    return this.prop("args", args)
  }

  /** Assigns the node to a property path of its parent instead of adding it. */
  attach(path: string): this {
    return this.prop("attach", path)
  }

  /** Makes this camera the one the canvas renders and raycasts with. */
  makeDefault<N extends THREE.Camera>(
    this: Element<Msg, R, E, N, Tag>,
    value = true
  ): this {
    return this.prop("makeDefault", value) as any
  }

  override onMount<R2>(
    mount: Mount.Issued<Msg | Component.Noop, R2, Node, never>
  ): Element<Msg, R | R2, E, Node, Tag>
  override onMount(
    mount: Mount.Issued<
      Msg | Component.Noop | View.MountHint,
      any,
      Node,
      never
    >
  ): never
  override onMount(mount: View.Mount<Msg>): any {
    return (super.onMount as any)(mount)
  }
}

export type Tags<Msg> = {
  readonly [K in TagName]: View.Shorthand<
    Element<Msg, never, EventsOf<K>, NodeOf<K>, K>
  >
}

// ---------------------------------------------------------------------------
// host service and vocabulary
// ---------------------------------------------------------------------------

export interface ThreeShape {
  readonly scene: THREE.Scene
  readonly camera: () => THREE.Camera | undefined
  readonly invalidate: () => void
  /** Raycasts from normalized device coordinates and dispatches `type`. */
  readonly pointer: (
    type:
      | "click"
      | "pointerdown"
      | "pointerup"
      | "pointermove"
      | "pointerleave",
    ndc: { readonly x: number; readonly y: number }
  ) => boolean
  /** Forwards a value out of the tree, to whoever embeds it. */
  readonly emit: (event: unknown) => void
}

/**
 * The imperative side of a mounted three.js tree. It is also the marker
 * service that `Renderer.mount` requires for this vocabulary.
 */
export class Three extends Context.Service<Three, ThreeShape>()(
  "effect-ui-three/Three"
) {}

declare module "@effect/ui/Command" {
  interface FrameworkServices {
    readonly EffectUiThree: Three
  }
}

export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>
  readonly Host: Three
}

export type H<Msg> = View.WithTags<Msg, unknown, Elements>

export const name = "three"

const makeTags = (): Readonly<
  Record<string, Element<any, any, any, any, any>>
> => {
  const out: Record<string, Element<any, any, any, any, any>> = {}
  for (const tag of Object.keys(catalogue)) {
    out[tag] = View.shorthand(new Element(tag)) as any
  }
  return out
}

export const tags = makeTags()

export const vocabulary: View.Vocabulary<Elements> = {
  name,
  tags,
  // No element takes text.
  textParents: []
}

export const component: Component.Define<Elements> = (options) =>
  Component.define({ ...options, elements: vocabulary }) as any

export const ref = <K extends TagName>(
  refName: string,
  _tag: K
): Renderer.Ref<NodeOf<K>> => Renderer.ref<NodeOf<K>>(refName)
