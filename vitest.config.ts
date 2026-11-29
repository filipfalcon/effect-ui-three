import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "example/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    sequence: { concurrent: true }
  }
})
