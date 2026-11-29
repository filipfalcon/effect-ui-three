import { defineConfig } from "vite"

export default defineConfig({
  root: "example",
  optimizeDeps: {
    // `three/webgpu` is imported on demand. Prebundling it up front stops Vite
    // from discovering it on the first WebGPU switch and reloading the page,
    // which would reset the app to WebGL.
    include: ["three/webgpu"]
  }
})
