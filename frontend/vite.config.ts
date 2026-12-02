import { defineConfig } from "vite";
export default defineConfig({
  base: "./",
  build: { chunkSizeWarningLimit: 6000 },
  server: { proxy: { "/api": "http://127.0.0.1:8787" } },
});
