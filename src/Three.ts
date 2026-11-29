/**
 * The three.js vocabulary for `@effect/ui`.
 *
 * A vocabulary comes from a catalogue: a record from tag to class. Everything
 * else is derived from the catalogue's type: the tags on `h`, the node each
 * renders to, its typed props, its constructor arguments, its events and its
 * refs.
 *
 * - `Three.core` is the default catalogue. Its classes are imported by name,
 *   so a bundle keeps only what the app uses.
 * - `Three.make(catalogue)` makes a vocabulary from any catalogue. Spread
 *   `Three.core` and add classes from `three/addons` or your own.
 * - `Three.component` and `Three.ref` are the core vocabulary's.
 *
 * Give the host the same catalogue: `ThreeHost.make({ catalogue })`, or
 * `vocabulary` on `ThreeCanvas`.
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

/** A class a tag constructs. */
export type Ctor = new(...args: any) => object

/** Tags to the classes they construct. */
export type Catalogue = { readonly [tag: string]: Ctor }

/**
 * Names `h` already has. A tag with one of them would shadow it: `text`, for
 * one, replaces `h.text`.
 */
export type Reserved =
  | "text"
  | "props"
  | "el"
  | "id"
  | "isRunning"
  | "lazy"
  | "keepAlive"
  | "queries"
  | "reads"

const reserved: ReadonlySet<string> = new Set<Reserved>([
  "text",
  "props",
  "el",
  "id",
  "isRunning",
  "lazy",
  "keepAlive",
  "queries",
  "reads"
])

/** The default catalogue: the scene-graph classes of `three` most apps use. */
export const core = {
  // objects
  object3D: THREE.Object3D,
  group: THREE.Group,
  mesh: THREE.Mesh,
  instancedMesh: THREE.InstancedMesh,
  line: THREE.Line,
  lineSegments: THREE.LineSegments,
  lineLoop: THREE.LineLoop,
  points: THREE.Points,
  sprite: THREE.Sprite,
  lod: THREE.LOD,
  // cameras
  perspectiveCamera: THREE.PerspectiveCamera,
  orthographicCamera: THREE.OrthographicCamera,
  // lights
  ambientLight: THREE.AmbientLight,
  directionalLight: THREE.DirectionalLight,
  pointLight: THREE.PointLight,
  spotLight: THREE.SpotLight,
  hemisphereLight: THREE.HemisphereLight,
  rectAreaLight: THREE.RectAreaLight,
  // geometries
  bufferGeometry: THREE.BufferGeometry,
  boxGeometry: THREE.BoxGeometry,
  sphereGeometry: THREE.SphereGeometry,
  planeGeometry: THREE.PlaneGeometry,
  circleGeometry: THREE.CircleGeometry,
  ringGeometry: THREE.RingGeometry,
  coneGeometry: THREE.ConeGeometry,
  cylinderGeometry: THREE.CylinderGeometry,
  capsuleGeometry: THREE.CapsuleGeometry,
  torusGeometry: THREE.TorusGeometry,
  torusKnotGeometry: THREE.TorusKnotGeometry,
  tetrahedronGeometry: THREE.TetrahedronGeometry,
  octahedronGeometry: THREE.OctahedronGeometry,
  dodecahedronGeometry: THREE.DodecahedronGeometry,
  icosahedronGeometry: THREE.IcosahedronGeometry,
  // materials
  meshBasicMaterial: THREE.MeshBasicMaterial,
  meshStandardMaterial: THREE.MeshStandardMaterial,
  meshPhysicalMaterial: THREE.MeshPhysicalMaterial,
  meshLambertMaterial: THREE.MeshLambertMaterial,
  meshPhongMaterial: THREE.MeshPhongMaterial,
  meshToonMaterial: THREE.MeshToonMaterial,
  meshNormalMaterial: THREE.MeshNormalMaterial,
  meshMatcapMaterial: THREE.MeshMatcapMaterial,
  meshDepthMaterial: THREE.MeshDepthMaterial,
  shadowMaterial: THREE.ShadowMaterial,
  lineBasicMaterial: THREE.LineBasicMaterial,
  lineDashedMaterial: THREE.LineDashedMaterial,
  pointsMaterial: THREE.PointsMaterial,
  spriteMaterial: THREE.SpriteMaterial,
  // helpers
  axesHelper: THREE.AxesHelper,
  gridHelper: THREE.GridHelper,
  // fog, attached to the scene with `.attach("fog")`
  fog: THREE.Fog,
  fogExp2: THREE.FogExp2
} as const

export type Core = typeof core

/** The node a tag of catalogue `C` renders to. */
export type NodeOf<C extends Catalogue, K extends keyof C> = InstanceType<
  C[K]
>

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

/**
 * Fields that aren't props: identity, the tree, and matrices three.js
 * computes. `readonly` fields are not left out, since `@types/three` marks
 * `position`, `rotation` and `scale` `readonly`: they're set in place.
 */
type Omitted =
  | "id"
  | "uuid"
  | "type"
  | "parent"
  | "children"
  | "userData"
  | "animations"
  | "matrixWorld"
  | "modelViewMatrix"
  | "normalMatrix"
  | `is${string}`

/** The props of a node of type `N`. */
export type Props<N> = {
  readonly [
    K in keyof N as K extends Omitted ? never
      : N[K] extends (...args: any) => any ? never
      : K
  ]?: Settable<N[K]>
}

/**
 * A path to attach a child to on its parent. The common ones are listed for
 * completion; any path is accepted, since a child doesn't know its parent's
 * type.
 */
export type AttachPath =
  | "material"
  | "geometry"
  | "fog"
  | "background"
  | "environment"
  | "map"
  | "envMap"
  | "normalMap"
  | "roughnessMap"
  | "metalnessMap"
  | "emissiveMap"
  | "aoMap"
  | "alphaMap"
  | (string & {})

// ---------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------

export interface Vec2 {
  readonly x: number
  readonly y: number
}

export interface Vec3 {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** A ray in world space. */
export interface Ray {
  readonly origin: Vec3
  readonly direction: Vec3
}

/** Where a pointer's ray hit an object. */
export interface Hit {
  /** Where the ray hit, in world space. */
  readonly point: Vec3
  readonly distance: number
  /** The face's normal in world space, when a face was hit. */
  readonly normal: Vec3 | null
  /** The texture coordinates at the hit, if the geometry has them. */
  readonly uv: Vec2 | null
  /** The index of the face hit, for a mesh. */
  readonly faceIndex: number | null
  /** The index of the instance hit, for an `InstancedMesh`. */
  readonly instanceId: number | null
  /** The `name` of the object hit, which may be a descendant of the element. */
  readonly object: string
}

export type PointerType = "mouse" | "touch" | "pen" | ""

/**
 * What every pointer event reports, with the field names `Html` uses.
 * Payloads are plain data, so they log and replay as they are; which object
 * was hit is known to the handler that was put on it.
 */
export interface PointerInfo {
  readonly pointerId: number
  readonly pointerType: PointerType
  /** The button that changed: 0 main, 1 middle, 2 secondary. */
  readonly button: number
  /** The buttons held, as a bit mask. */
  readonly buttons: number
  readonly shift: boolean
  readonly ctrl: boolean
  readonly alt: boolean
  readonly meta: boolean
  /** Where the pointer is, in normalized device coordinates. */
  readonly ndc: Vec2
  /** The pointer's ray, to project a drag onto a plane. */
  readonly ray: Ray
}

/** An event on the object the pointer is over. */
export interface PointerPayload extends PointerInfo {
  readonly hit: Hit
}

/**
 * An event that may come while the pointer is over nothing: a move or up
 * during a drag the element captured, or a leave.
 */
export interface PointerMovePayload extends PointerInfo {
  readonly hit: Hit | null
}

export interface WheelPayload extends PointerPayload {
  readonly deltaX: number
  readonly deltaY: number
  readonly deltaZ: number
}

export interface PointerEvents {
  /** A press and release on the element without moving further than a few pixels. */
  readonly click: PointerPayload
  readonly dblclick: PointerPayload
  readonly contextmenu: PointerPayload
  /** Handling it captures the pointer: moves and the release come here until then. */
  readonly pointerdown: PointerPayload
  readonly pointerup: PointerMovePayload
  readonly pointermove: PointerMovePayload
  readonly pointerenter: PointerPayload
  readonly pointerleave: PointerMovePayload
  readonly wheel: WheelPayload
}

export type PointerEventName = keyof PointerEvents

export const pointerEvents: ReadonlyArray<PointerEventName> = [
  "click",
  "dblclick",
  "contextmenu",
  "pointerdown",
  "pointerup",
  "pointermove",
  "pointerenter",
  "pointerleave",
  "wheel"
]

/** Only objects in the scene graph can be hit, so only they take pointer events. */
export type EventsOf<N> = N extends THREE.Object3D ? PointerEvents : {}

// ---------------------------------------------------------------------------
// builder
// ---------------------------------------------------------------------------

/**
 * The builder of a three.js element. `Node` is the object it renders to and
 * `Args` its class's constructor parameters.
 */
export class Element<
  out Msg,
  out R = never,
  in out E = Record<string, unknown>,
  in out Node = unknown,
  out Tag extends string = string,
  in out Args extends ReadonlyArray<unknown> = ReadonlyArray<unknown>
> extends View.ContainerBuilder<Msg, R, E, Node, Tag> {
  /** Sets several props at once, each through the `set`/`setScalar` heuristics. */
  set(props: Props<Node>): this {
    return View.withFields(this, { props: { ...this.props, ...props } })
  }

  /**
   * Constructor arguments. The host constructs with them once the renderer
   * passes props to `createElement`; until then only geometries take new
   * arguments in place, and anything else needs a new `key`.
   */
  args(...args: Args): this {
    return this.prop("args", args)
  }

  /** Assigns the node to a property path of its parent instead of adding it. */
  attach(path: AttachPath): this {
    return this.prop("attach", path)
  }

  /** Makes this camera the one the canvas renders and raycasts with. */
  makeDefault<N extends THREE.Camera>(
    this: Element<Msg, R, E, N, Tag, Args>,
    value = true
  ): this {
    return this.prop("makeDefault", value) as any
  }

  override onMount<R2>(
    mount: Mount.Issued<Msg | Component.Noop, R2, Node, never>
  ): Element<Msg, R | R2, E, Node, Tag, Args>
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

/** The tags of catalogue `C`. */
export type Tags<C extends Catalogue, Msg> = {
  readonly [K in keyof C & string]: View.Shorthand<
    Element<
      Msg,
      never,
      EventsOf<InstanceType<C[K]>>,
      InstanceType<C[K]>,
      K,
      ConstructorParameters<C[K]>
    >
  >
}

// ---------------------------------------------------------------------------
// host service
// ---------------------------------------------------------------------------

export interface ThreeShape {
  readonly scene: THREE.Scene
  readonly camera: () => THREE.Camera | undefined
  readonly invalidate: () => void
  /** Forwards a value out of the tree, to whoever embeds it. */
  readonly emit: (event: unknown) => void
}

/**
 * The imperative side of a mounted three.js tree. It is also the marker
 * service that `Renderer.mount` requires for every three.js vocabulary.
 */
export class Three extends Context.Service<Three, ThreeShape>()(
  "effect-ui-three/Three"
) {}

declare module "@effect/ui/Command" {
  interface FrameworkServices {
    readonly EffectUiThree: Three
  }
}

// ---------------------------------------------------------------------------
// vocabulary
// ---------------------------------------------------------------------------

export interface Elements<C extends Catalogue> extends View.Elements {
  readonly Tags: Tags<C, this["Msg"]>
  readonly Host: Three
}

/** The `h` of a view in a vocabulary of catalogue `C`. */
export type HOf<C extends Catalogue, Msg> = View.WithTags<
  Msg,
  unknown,
  Elements<C>
>

/** The `h` of a view in the core vocabulary. */
export type H<Msg> = HOf<Core, Msg>

export const name = "three"

/** A vocabulary made from a catalogue. */
export interface Vocabulary<C extends Catalogue> {
  readonly catalogue: C
  readonly vocabulary: View.Vocabulary<Elements<C>>
  readonly component: Component.Define<Elements<C>>
  readonly ref: <K extends keyof C & string>(
    name: string,
    tag: K
  ) => Renderer.Ref<InstanceType<C[K]>>
}

/**
 * Makes a vocabulary from `catalogue`. A tag may not use a name `h` already
 * has (see `Reserved`).
 *
 * ```ts
 * const Scene = Three.make({ ...Three.core, orbitControls: OrbitControls })
 * const Spinner = Scene.component({ ... }).make({ ... })
 * ```
 */
export const make = <
  const C extends Catalogue & { readonly [K in Reserved]?: never }
>(
  catalogue: C
): Vocabulary<C> => {
  const tags: Record<string, Element<any, any, any, any, any, any>> = {}
  for (const tag of Object.keys(catalogue)) {
    if (reserved.has(tag)) {
      throw new Error(`three vocabulary: <${tag}> would shadow h.${tag}`)
    }
    tags[tag] = View.shorthand(new Element(tag)) as any
  }
  const vocabulary: View.Vocabulary<Elements<C>> = {
    name,
    tags,
    // No element takes text.
    textParents: []
  }
  return {
    catalogue,
    vocabulary,
    component:
      ((options: any) =>
        Component.define({ ...options, elements: vocabulary })) as any,
    ref: (refName) => Renderer.ref(refName)
  }
}

/** The core vocabulary. */
export const Core: Vocabulary<Core> = make(core)

export const vocabulary = Core.vocabulary

export const component: Component.Define<Elements<Core>> = Core.component

export const ref = Core.ref
