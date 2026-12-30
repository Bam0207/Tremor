import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  worker: { format: "es" },
  build: { outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4310" } },
});
