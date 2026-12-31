import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  base: "./", // relative, so it works both at / and at github.io/Tremor/
  worker: { format: "es" },
  build: { outDir: "../dist", emptyOutDir: true, rolldownOptions: { input: ["web/index.html", "web/about.html", "web/history.html"] }, chunkSizeWarningLimit: 1500 },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4310" } },
});
