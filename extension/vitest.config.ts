import { defineConfig } from "vitest/config";

// Separate from vite.config.ts on purpose: that config loads the CRX plugin,
// which expects to be building an extension bundle and has nothing to offer a
// unit-test run over the pure helpers in src/lib.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
