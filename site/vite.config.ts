import { defineConfig } from "vite";

export default defineConfig({
  base: process.env.SITE_BASE ?? "./",
  cacheDir: ".vite",
  build: { outDir: "dist", emptyOutDir: true },
});
