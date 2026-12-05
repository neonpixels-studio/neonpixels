import { fileURLToPath, URL } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import preset from "@neon-pixels/vitest-preset/vitepress";

export default mergeConfig(
  preset,
  defineConfig({
    resolve: {
      alias: {
        "@components": fileURLToPath(
          new URL(".vitepress/theme/components", import.meta.url),
        ),
        "@theme": fileURLToPath(new URL(".vitepress/theme", import.meta.url)),
      },
    },
    test: {
      include: [".vitepress/tests/**/*.test.{js,ts}"],
    },
  }),
);
