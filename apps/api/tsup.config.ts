import { defineConfig } from "tsup";

// Workspace packages ship TypeScript source, so they are bundled; npm dependencies stay external.
export default defineConfig({
  entry: ["src/main.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  noExternal: [/^@glance\//],
  sourcemap: true,
  clean: true,
});
