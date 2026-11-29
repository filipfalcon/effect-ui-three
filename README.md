# effect-ui-three

A three.js host and vocabulary for [Effect UI](https://github.com/Effect-TS/ui).
You write a scene graph as Effect UI components, the way Threlte does for
Svelte and React Three Fiber does for React:

```ts
const Spinners = Three.component({
  name: "Spinners",
  props: SpinnersProps,
  model: SpinnersModel,
  message: SpinnersMessage,
  events: SpinnersEvents
}).make({
  // ...
  view: (h, model) =>
    h.group(
      h.ambientLight.set({ intensity: 0.4 }),
      ...cubes.map((id) =>
        h.mesh
          .key(String(id))
          .set({ position: [id * 1.6, 0, 0] })
          .on("click", SpinnersMessage.ClickedCube({ id }))
          .onMount(Spin({ speed: h.props.speed }))
          .children(
            h.boxGeometry.args(1, 1, 1),
            h.meshStandardMaterial.set({ color: colorOf(model, id) })
          )
      )
    )
})
```

**Status: experimental.** It builds only on `@effect/ui`'s public
`Renderer.Host` contract. The plan is to develop it here and upstream it into
Effect UI once it is ready, in coordination with the Effect team.

## Try it

`@effect/ui` is not on npm yet, so it comes from a
[pkg.pr.new](https://pkg.pr.new/~/Effect-TS/ui) snapshot.

```sh
pnpm install
```

Run the example app, an HTML page that embeds a three.js scene:

```sh
pnpm dev
```

Run the tests:

```sh
pnpm test --run
```

Run the type tests with [TSTyche](https://tstyche.org). TSTyche needs
TypeScript's JS API, which TypeScript 7 doesn't ship, so it runs them on a
TypeScript 6 release:

```sh
pnpm test-types
```

Type-check the project:

```sh
pnpm check
```

## Layout

| Path                                                   | What it is                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`src/Three.ts`](src/Three.ts)                         | Vocabulary: `Three.make(catalogue)`, the default catalogue `Three.core`, and the `Three` host service. Props are typed from the instance (`[x, y, z]` for a `Vector3`, a colour string for a `Color`), and pointer events exist only on `Object3D`s |
| [`src/All.ts`](src/All.ts)                             | A vocabulary of every class `three` exports that can be a tag. It imports all of three.js, so it suits prototyping, not app bundles                                                                                                                 |
| [`src/ThreeHost.ts`](src/ThreeHost.ts)                 | The `Renderer.Host`. It keeps a logical tree beside the scene graph, uses Threlte's prop setters and attach rules, disposes nodes in `commit`, and keeps the elements' pointer handlers                                                             |
| [`src/Interaction.ts`](src/Interaction.ts)             | Pointer input without the DOM: raycasting, hover, capture, clicks and coalesced moves, fed positions or rays                                                                                                                                        |
| [`src/testing/ThreePlay.ts`](src/testing/ThreePlay.ts) | Pointer steps for tests against a real raycast: `click`, `hover`, `drag` by object name                                                                                                                                                             |
| [`src/FrameLoop.ts`](src/FrameLoop.ts)                 | Per-frame steps in stages, outside the Elm loop, and the render modes. `FrameLoop.step` defines a mount that runs a step on its node every frame, like Threlte's `useTask` or React Three Fiber's `useFrame`                                        |
| [`src/ThreeRuntime.ts`](src/ThreeRuntime.ts)           | The runtime around a scene as one Layer: the host, a frame loop fed by `AnimationFrames`, the viewport and the fitted default camera. It uses no DOM                                                                                                |
| [`src/Viewport.ts`](src/Viewport.ts)                   | The size and pixel ratio of the surface, as a service                                                                                                                                                                                               |
| [`src/ThreeSubscription.ts`](src/ThreeSubscription.ts) | `onResize`, which brings the viewport's size into a Model, and `onPointerMissed` for clicks no element gets                                                                                                                                         |
| [`src/ThreeRenderer.ts`](src/ThreeRenderer.ts)         | The renderer as a service, and the settings that may change while it runs                                                                                                                                                                           |
| [`src/ThreeCanvas.ts`](src/ThreeCanvas.ts)             | Embedding in HTML: `ThreeCanvas.make` and `ThreeCanvas.view` mount a scene component on a `<canvas>`, typed by the scene's props, events and services                                                                                               |
| [`example/`](example)                                  | An HTML app that embeds a scene of spinning, clickable cubes                                                                                                                                                                                        |

## What works

- **The scene graph follows the view.** That includes materials and
  geometries, which attach as properties of their mesh.
- **Pointer input works through raycasting.** Clicks, hover, drags, the
  context menu and the wheel all work, by Effect UI's rule that the innermost
  element with a handler gets an event.
- **Re-renders stay cheap.** Re-running a whole view with fresh `[x, y, z]`
  arrays sends only the props that changed to three.js. No node is
  recreated.
- **Removal cleans up.** A removed node leaves the scene and its frame step
  stops. Its geometry and material are disposed, and closing the Scope
  empties the scene.
- **Props are type-checked.** Wrong prop types fail to compile, as do pointer
  events on a geometry and `makeDefault` on anything but a camera.
- **WebGL and WebGPU both render.** The host and the scene are the same for
  both. `ThreeCanvas` loads `three/webgpu` only when it is needed, and reports
  the backend that draws. Where the browser has no WebGPU, that is a WebGL 2
  fallback.
- **Testing needs no GPU.** The host tests run headless in Node. On the HTML
  side, `HtmlScene` checks the props sent to the canvas with `expectMount` and
  feeds events back with `mounted`.

## Vocabulary

A vocabulary is made from a catalogue: a record from tag to class. The tags
on `h`, the node each renders to, its props, constructor arguments, events and
refs are all derived from the catalogue's type. The type tests in
[`typetest/Three.tst.ts`](typetest/Three.tst.ts) pin these rules.

- **`Three.core`** is the default catalogue, with about 50 classes: objects,
  cameras, lights, geometries, materials, two helpers and the fogs. Its
  classes are imported by name, so a bundle keeps only what the app uses.
  `Three.component` and `Three.ref` belong to the core vocabulary.
- **`Three.make(catalogue)`** makes a vocabulary from any catalogue. Spread
  `Three.core` and add classes from `three/addons` or your own. Give the host
  the same catalogue, either as `catalogue` on `ThreeHost.make` or as
  `vocabulary` on `ThreeCanvas`:

  ```ts
  class Spinner extends THREE.Group {
    speed = 1
  }

  const Scene = Three.make({ ...Three.core, spinner: Spinner })
  const App = Scene.component({ ... }).make({
    view: (h) => h.spinner.set({ speed: 3 }).children(h.mesh(h.boxGeometry))
  })
  ```

  There is no global `extend()`, so two vocabularies don't interfere, in tests
  or in one app.
- **Reserved names.** A tag may not use a name `h` already has: `text`,
  `props`, `el`, `id`, `isRunning`, `lazy`, `keepAlive`, `queries` or `reads`.
  `text`, for one, would replace `h.text`.
- **`effect-ui-three/All`** has a tag for every class `three` exports that can
  be one. It finds them by scanning the exports, so it imports all of
  three.js.
- **Props** accept what the setters take. Fields that aren't props are left
  out: identity, the tree, and the matrices three.js computes. `readonly`
  fields stay, since `@types/three` marks `position`, `rotation` and `scale`
  `readonly` while they're set in place.
- **`args`** takes the constructor parameters of the tag's class.
- **`.attach(path)`** completes the common paths and accepts any other, since
  a child doesn't know its parent's type.
- **Pointer events** exist only on `Object3D`s. Their payload is plain data:
  the point, distance and name of the object hit, plus `uv`, `faceIndex` and
  `instanceId`.
- **Modifiers come before children.** `h.mesh(h.boxGeometry)` works, but
  after a modifier such as `.set(...)` the children go in `.children(...)`, as
  everywhere in Effect UI.

## Host core

`ThreeHost` maps what the renderer asks of a host onto three.js objects. The
rules below are pinned by [`test/HostConformance.test.ts`](test/HostConformance.test.ts).

- **Nodes are the three.js objects.** Refs and mounts get the `Mesh`,
  `Material` or `BufferGeometry` an element renders to, typed per tag. A
  mount typed `THREE.Object3D` fits any object.
- **The tree.** Keyed inserts, moves and removals keep each object. A node
  moved within one flush is not disposed. `h.keepAlive` parks a subtree
  outside the scene and brings back the same objects.
- **Props.**
  - A prop that goes away restores what its target held before the prop was
    first set.
  - Identical values are skipped, including a fresh `[x, y, z]` on every
    render.
- **Constructor arguments.**
  - `createElement(tag, props)` constructs with `props.args` once the renderer
    passes props, as proposed in
    [Effect-TS/effect#11089](https://github.com/Effect-TS/effect/issues/11089).
  - Until then, new `args` are copied into a geometry in place. Any other class
    needs a new `key`.
- **Attach.**
  - A material or geometry child is assigned to its parent's `material` or
    `geometry`. Any child can instead go to a path given with `.attach(path)`.
  - What the path held before comes back when the child leaves.
  - An attached child wins over a prop of the same name on its parent, and
    that prop is what comes back when the child leaves.
- **Ownership.** The host disposes only what it constructed, never an object
  passed in as a prop value. A removed subtree is disposed at the end of the
  flush, and everything still alive is disposed when the host's `Layer`
  closes.
- **Invalidation.** The host invalidates once per flush, and only when the
  flush changed the scene.

## Runtime

`ThreeRuntime.layer` provides everything that runs over time around a scene:
the host, the frame loop, the viewport and the default camera. It uses no
DOM, so tests run it with `TestAnimationFrames`. `ThreeCanvas` adds the parts
that need the DOM. The rules below are pinned by
[`test/FrameLoop.test.ts`](test/FrameLoop.test.ts) and
[`test/Runtime.test.ts`](test/Runtime.test.ts). The example app was also
checked by hand in a browser, with frames from the browser host's
`AnimationFrames`.

- **Frames come from `HtmlSubscription.AnimationFrames`.** That is the same
  source as HTML's `onAnimationFrame`. The loop listens only while it needs
  frames, so an idle on-demand scene schedules none. After idle time, delta is
  measured from when the loop resumed.
- **Stages.** Steps run in stages, ordered by `before` and `after`, and by
  `order` within a stage. `FrameLoop.Update` runs first and
  `FrameLoop.Render` last, and `Render` runs only on frames that draw.
  Drawing is itself a step in `Render`, so post-processing can replace it. A
  stage's `run` callback decides how often its steps run in a frame, for a
  fixed-timestep physics stage.
- **Render modes.**
  - `"on-demand"` (the default) draws when something invalidated the frame,
    or while a step that invalidates runs.
  - `"always"` draws every frame.
  - `"manual"` listens for no frames and draws on each `advance`.
- **Invalidation.** The host invalidates when a flush changes the scene, the
  runtime when the viewport or the default camera changes, and code anywhere
  through `Three.invalidate`.
  - A step invalidates every frame while it runs, unless it's added with
    `invalidate: "never"`.
  - Such a step calls `frame.invalidate()` while it still moves something.
- **Errors.** A step that throws is removed and the others keep running. A
  `FrameLoop.step` mount fails, so the component that rendered it fails.
- **Registration.** Added steps are sorted in at the next frame, and removed
  ones are dropped after it. 5,000 steps mount and unmount without quadratic
  cost.
- **The camera fits the viewport.** A perspective camera gets the viewport's
  aspect when it becomes the default, including through `makeDefault` after
  the last resize.
- **Views get the size as a message.** `ThreeSubscription.onResize` sends it
  when it starts and after each change. Steps, mounts and Commands read the
  `Viewport` service directly.
- **Renderer settings** (`shadows`, `toneMapping`, `exposure`) are canvas
  args. They apply as they change.

## Interaction

`Interaction` turns pointer input into events on elements. It uses no DOM:
`ThreeCanvas` feeds it the canvas's pointer events, and a test or an XR
controller can feed it positions or rays. The host only keeps the handlers
elements declare. The rules below are pinned by
[`test/Interaction.test.ts`](test/Interaction.test.ts). Clicks, hover and
drags were also checked by hand in the example app in a browser.

- **The innermost element with a handler gets the event, and only that
  one.** This is Effect UI's rule for every host, so nothing bubbles further
  and nothing stops propagation. A parent learns of an event through its
  child's messages. A handler that returns `undefined` still takes the event,
  which is how an object blocks clicks to what's behind it.
- **The nearest hit decides.** Only objects with a pointer handler, and what's
  inside them, are tested. The event goes to the first element with a handler
  for it, on the way up from the nearest hit, or to no one. Objects behind
  never get it.
- **Events:** `click`, `dblclick`, `contextmenu`, `pointerdown`, `pointerup`,
  `pointermove`, `pointerenter`, `pointerleave` and `wheel`, with
  `preventDefault` as in `Html`.
- **Clicks.** A click counts when the pointer went down and up on the same
  element and moved at most `clickDistance` pixels, 8 by default, so a drag
  doesn't click. `ThreeSubscription.onPointerMissed` gets the clicks no
  element got, for deselecting.
- **Capture.** The element that takes a `pointerdown` also gets that pointer's
  moves and its `pointerup`, even off it, until release. The canvas captures
  the pointer, so a drag may leave it.
- **Payloads** are plain data with `Html`'s field names: `button`, `buttons`,
  the modifiers, `pointerType` and `pointerId`. They also carry `ndc`, the
  `ray`, and a `hit` with point, distance, normal, uv, face and instance.
  `hit` is always there on events over the element. It is `null` where the
  pointer may be off it: moves and release during a capture, and leave. Which
  object was hit is known to the handler put on it, as in
  `ClickedCube({ id })`.
- **Moves** raycast at most once per frame. The first move in a frame runs at
  once, and the latest of the rest runs in `FrameLoop.Input`. There is no
  raycast at all while no element listens for moves or hover. On frames that
  run anyway, hover is checked again, since objects may move under a still
  pointer.
- **Options:** `clickDistance`, and `filter` to narrow the hits.

Tests click through a real raycast with `ThreePlay`:

```ts
const { runtime } = yield * ThreeRuntime.mount(Scene, {}, options)
const play = ThreePlay.make(runtime)
play.click("cube-2") // fails if nothing handles it, or something covers it
play.hover("cube-0")
play.drag("handle", { x: 0.5, y: 0 })
```

## Animation

Continuous animation runs in frame steps, not through `update` and `view`.
The Model keeps the intent, such as a speed, a target or a selection. Frame
steps apply the motion directly to the nodes, as `useFrame` does in React
Three Fiber and `useTask` does in Threlte:

```ts
const Spin = FrameLoop.step(
  "Spin",
  { args: { speed: Schema.Number } },
  (node: THREE.Object3D, args) =>
    Effect.succeed((frame) => {
      node.rotation.y += args().speed * frame.delta
    })
)

// in a view
h.mesh.onMount(Spin({ speed: model.speed }))
```

The setup is an Effect, so it can use services. It runs once and returns the
step. `args()` reads the latest args without a re-render.

The test `test/FrameCost.test.ts` measures both approaches. It counts CPU
time in Node, without any GPU work:

| Meshes | Frame step | Message per frame through the Model |
| ------ | ---------- | ----------------------------------- |
| 500    | ~0.1 ms    | ~0.6 ms                             |
| 5,000  | ~1.3 ms    | ~6 ms                               |

Animating through the Model works, and at moderate scale it fits a 16.7 ms
frame. It costs 4–6× more than a frame step and allocates a full view on
every frame.

## Embedding

`ThreeCanvas` embeds a scene component in an HTML view. The scene is mounted
as its own root on a `<canvas>`:

```ts
const SpinnersCanvas = ThreeCanvas.make("SpinnersCanvas", Spinners)

// in an HTML view
ThreeCanvas.view(h, SpinnersCanvas, {
  props: { count: model.count, speed: model.speed },
  renderer: model.renderer,
  settings: { toneMapping: "aces" },
  onEmit: (event) => AppMessage.PickedCube({ id: event.id }),
  onReady: ({ backend }) => AppMessage.StartedRenderer({ backend }),
  onUnavailable: ({ reason }) => AppMessage.FailedRenderer({ reason })
})
  .key(model.renderer)
  .attr("aria-label", "Spinning cubes")
```

The type tests in [`typetest/ThreeCanvas.tst.ts`](typetest/ThreeCanvas.tst.ts)
and [`test/Embedding.test.ts`](test/Embedding.test.ts) pin these rules. The
second runs the canvas's real mount in a DOM with a stub renderer. The
example app was also checked by hand in a browser.

- **Typed across the boundary.** `make` takes the scene component, so its
  props, its events and the services it needs carry over to the page. A
  service the scene needs that the page doesn't provide is a compile error on
  the page. The canvas provides the runtime's services itself.
- **Props in, events out.** New props reach the scene through the root's
  `setProps`, and the scene's events come out through the root's `onEmit`.
  `view` maps them, and the renderer's reports, to the page's messages, as
  `Canvas.view` does for 2D.
- **Failures.** A scene that crashes fails the mount, which fails the page
  component that rendered the canvas, as any failed mount does. A renderer
  that can't start, such as WebGPU without browser support, comes as
  `onUnavailable` instead of a crash, so the page can offer another.
- **What's shared.** The scene inherits the page's services. State shared
  with the page goes through `UiAtom.share` with one `AtomRegistry` above both.
  The scene keeps its own query cache, message-log session and Model, and has
  no DevTools time travel.
- **Server and tests.** Mounts don't run on the server or in `HtmlScene`, so
  the canvas renders empty there. `HtmlScene` tests the page with
  `expectMount` and `mounted`. `ThreeCanvas.RendererFactory` swaps the
  renderer, for a test that runs the real mount.

## Open questions for `@effect/ui`

1. **A scene mounted from a page is its own island.** It has its own query
   cache, its own log session and no time travel. A root crash reaches only
   `fallback`, so the canvas turns it into a mount failure there.
   - An opt-in `nested` option on `Renderer.mount` would let the inner root
     share the caller's cache, log under the caller's instance, and report
     failures through `onFailure`.
   - A public `Renderer.paint` would let a mount's `paint` show the scene in
     time travel.
2. **`createElement(tag)` gets no props.** Constructor arguments arrive after
   the node exists. Proposed in
   [Effect-TS/effect#11089](https://github.com/Effect-TS/effect/issues/11089).
   The host already reads `props.args` when they're passed.
3. **Props are compared with `!==`.** Every vector prop reaches `setProp` on
   every render, so the host dedupes them itself.
4. **An element takes one mount.** Combining a frame step with controls or a
   loader on one object needs a wrapper group.
5. **`AnimationFrames` lives under `@effect/ui/html`.** A host-neutral frame
   source would let a three.js host run without importing the HTML module.
6. **Mounts read later args only through a Stream.** `FrameLoop.step` keeps
   one fiber per step to follow `changes`. A synchronous `latest()` would
   remove it.

## Credits

The prop setters, dot-path props and attach rules are adapted from
[Threlte](https://github.com/threlte/threlte), which is MIT-licensed. See
[LICENSE](LICENSE).
