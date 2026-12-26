import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    globalSetup: "test/support/global-setup.ts",
    setupFiles: "test/support/env.ts",
    // כל הבדיקות חולקות מסד אחד ותור אחד.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
