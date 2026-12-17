import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  // Agent worktrees share node_modules, but each dev server needs its own optimized bundles.
  cacheDir: ".vite",
  resolve: { dedupe: ["react", "react-dom"] },
  plugins: [react()],
});
