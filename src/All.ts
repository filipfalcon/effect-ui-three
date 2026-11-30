/**
 * Every class `three` exports that can be a tag: subclasses of `Object3D`,
 * `Material`, `BufferGeometry`, `Texture` and the fogs.
 *
 * **This imports all of three.js.** The catalogue is found by scanning the
 * module's exports, so a bundler can't drop the classes an app doesn't use.
 * It suits prototyping and tools. For an app, spread `Three.core` and add the
 * classes it needs to `Three.make`.
 *
 * Tags are the class names with the first letter lowered: `torusKnotGeometry`,
 * `meshPhysicalMaterial`, `lOD`.
 *
 * ```ts
 * import { All } from "@effect/ui-three/All"
 *
 * const Scene = All.component({ ... })
 * ThreeCanvas.make("Scene", { props, scene: Scene, vocabulary: All })
 * ```
 */
import * as THREE from "three"
import * as Three from "./Three.ts"

type Exports = typeof THREE

type Base =
  | THREE.Object3D
  | THREE.Material
  | THREE.BufferGeometry
  | THREE.Texture
  | THREE.Fog
  | THREE.FogExp2

/** The tags of every class `three` exports that can be one. */
export type Catalogue = {
  readonly [
    K in keyof Exports as Exports[K] extends new(...args: any) => Base
      ? Uncapitalize<K & string>
      : never
  ]: Exports[K]
}

const bases: ReadonlyArray<Function> = [
  THREE.Object3D,
  THREE.Material,
  THREE.BufferGeometry,
  THREE.Texture,
  THREE.Fog,
  THREE.FogExp2
]

const qualifies = (value: unknown): value is Three.Ctor =>
  typeof value === "function" &&
  bases.some((base) => value === base || value.prototype instanceof base)

export const catalogue: Catalogue = Object.fromEntries(
  Object.entries(THREE)
    .filter(([, value]) => qualifies(value))
    .map(([name, value]) => [name[0]!.toLowerCase() + name.slice(1), value])
) as unknown as Catalogue

/** The vocabulary of every class `three` exports that can be a tag. */
export const All: Three.Vocabulary<Catalogue> = Three.make(catalogue)
