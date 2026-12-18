import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  cacheDir: ".vite",
  resolve: { dedupe: ["react", "react-dom"] },
  plugins: [react()],
});
