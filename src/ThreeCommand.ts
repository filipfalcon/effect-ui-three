/**
 * Imperative Commands on a mounted three.js tree, as `OpenTuiCommand` is for
 * a terminal: ref Commands that read or act on the object an element renders
 * to, and `invalidate`.
 *
 * Name the element with `Three.ref` and `.ref(...)`, then run a Command from
 * `update`; its result comes back as a message:
 *
 * ```ts
 * const Cube = Three.ref("Cube", "mesh")
 *
 * // in a view
 * h.mesh.ref(Cube).children(h.boxGeometry)
 *
 * // in update
 * $.run(ThreeCommand.project(Cube, (at) => Message.PlacedLabel({ at })))
 * ```
 *
 * Results are plain data, so they log and replay as they are. A ref whose
 * element isn't rendered gives `Option.none()` or `{ found: false }`.
 */
import * as Command from "@effect/ui/Command"
import * as Component from "@effect/ui/Component"
import * as Renderer from "@effect/ui/Renderer"
import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as THREE from "three"
import * as Three from "./Three.ts"
import * as Viewport from "./Viewport.ts"

// ---------------------------------------------------------------------------
// results
// ---------------------------------------------------------------------------

/** Whether the ref's element was rendered, and so the Command acted. */
export interface Found {
  readonly found: boolean
}

/** An object's bounds in world space. */
export interface Bounds {
  readonly min: Three.Vec3
  readonly max: Three.Vec3
  readonly center: Three.Vec3
  readonly size: Three.Vec3
}

/** Where an object's center is on screen. */
export interface Projection {
  /** In normalized device coordinates. */
  readonly ndc: Three.Vec2
  /** In CSS pixels from the viewport's top left. */
  readonly x: number
  readonly y: number
  /** Whether the center is in front of the camera and inside the view. */
  readonly visible: boolean
}

const Vec3Schema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  z: Schema.Number
})

const vec3 = (v: THREE.Vector3): Three.Vec3 => ({ x: v.x, y: v.y, z: v.z })

const isObject3D = (node: unknown): node is THREE.Object3D =>
  (node as THREE.Object3D | undefined)?.isObject3D === true

type HostShape = Context.Service.Shape<typeof Three.Host>

const withNode = <N, A>(
  ref: Renderer.Ref<N>,
  f: (host: HostShape, node: N) => Option.Option<A>
): Effect.Effect<Option.Option<A>, never, Renderer.Refs | Three.Host> =>
  Renderer.Refs.use((refs) =>
    Effect.flatMap(refs.lookup(ref), (node) =>
      Option.isNone(node)
        ? Effect.succeed(Option.none())
        : Three.Host.useSync((host) => f(host, node.value)))
  )

const boundsOf = (scene: THREE.Scene, object: THREE.Object3D): Bounds => {
  scene.updateMatrixWorld()
  const box = new THREE.Box3().setFromObject(object)
  const center = box.isEmpty()
    ? object.getWorldPosition(new THREE.Vector3())
    : box.getCenter(new THREE.Vector3())
  const size = box.isEmpty()
    ? new THREE.Vector3()
    : box.getSize(new THREE.Vector3())
  return {
    min: vec3(box.isEmpty() ? center : box.min),
    max: vec3(box.isEmpty() ? center : box.max),
    center: vec3(center),
    size: vec3(size)
  }
}

// ---------------------------------------------------------------------------
// definitions
// ---------------------------------------------------------------------------

/** The Command definition behind {@link measure}. */
export const Measure: Command.Factory<
  { readonly ref: Renderer.Ref<any> },
  Option.Option<Bounds>
> = Command.make(
  "ThreeCommand.measure",
  { args: { ref: Renderer.Ref } },
  ({ ref }) =>
    withNode(ref, (host, node) =>
      isObject3D(node)
        ? Option.some(boundsOf(host.scene, node))
        : Option.none())
)

/** The Command definition behind {@link project}. */
export const Project: Command.Factory<
  { readonly ref: Renderer.Ref<any> },
  Option.Option<Projection>
> = Command.make(
  "ThreeCommand.project",
  { args: { ref: Renderer.Ref } },
  ({ ref }) =>
    Effect.flatMap(
      Effect.service(Viewport.Viewport),
      (viewport) =>
        withNode(ref, (host, node) => {
          const camera = host.camera()
          if (!isObject3D(node) || camera === undefined) return Option.none()
          const { center } = boundsOf(host.scene, node)
          camera.updateMatrixWorld()
          const inView = new THREE.Vector3(center.x, center.y, center.z)
            .applyMatrix4(camera.matrixWorldInverse)
          const ndc = new THREE.Vector3(center.x, center.y, center.z).project(
            camera
          )
          const { height, width } = viewport.size()
          return Option.some({
            ndc: { x: ndc.x, y: ndc.y },
            x: (ndc.x + 1) / 2 * width,
            y: (1 - ndc.y) / 2 * height,
            visible: inView.z < 0 && Math.abs(ndc.x) <= 1 &&
              Math.abs(ndc.y) <= 1
          })
        })
    )
)

/** The Command definition behind {@link lookAt}. */
export const LookAt: Command.Factory<
  { readonly ref: Renderer.Ref<any>; readonly target: Three.Vec3 },
  Found
> = Command.make(
  "ThreeCommand.lookAt",
  { args: { ref: Renderer.Ref, target: Vec3Schema } },
  ({ ref, target }) =>
    Effect.map(
      withNode(ref, (host, node) => {
        if (!isObject3D(node)) return Option.none()
        node.lookAt(target.x, target.y, target.z)
        host.invalidate()
        return Option.some(true)
      }),
      (done): Found => ({ found: Option.isSome(done) })
    )
)

/** The Command definition behind {@link invalidate}. */
export const Invalidate: Command.Factory<{}, Component.Noop> = Command.make(
  "ThreeCommand.invalidate",
  { args: {} },
  () =>
    Three.Host.useSync((host) => {
      host.invalidate()
      return Component.noop
    })
)

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

/**
 * Measures the world-space bounds of the object `ref` names after commit:
 * `Option.none()` when the element isn't rendered or isn't in the scene graph.
 */
export const measure = <N extends THREE.Object3D, Msg>(
  ref: Renderer.Ref<N>,
  f: (bounds: Option.Option<Bounds>) => Msg
) => Command.map(Measure.make({ ref }), f)

/**
 * Projects the center of the object `ref` names onto the screen after
 * commit, to place an HTML label over it, for one.
 */
export const project = <N extends THREE.Object3D, Msg>(
  ref: Renderer.Ref<N>,
  f: (projection: Option.Option<Projection>) => Msg
) => Command.map(Project.make({ ref }), f)

/** Turns the object `ref` names to face `target` after commit. */
export const lookAt = <N extends THREE.Object3D, Msg>(
  ref: Renderer.Ref<N>,
  target: Three.Vec3,
  f: (result: Found) => Msg
) => Command.map(LookAt.make({ ref, target }), f)

/**
 * Asks for the next frame to be drawn, after something changed outside the
 * view, such as a texture's pixels. Sends no message.
 */
export const invalidate = () => Invalidate.make({})
