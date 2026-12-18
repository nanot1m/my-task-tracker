import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  cacheDir: ".vite",
  build: { outDir: "dist", emptyOutDir: true },
});
