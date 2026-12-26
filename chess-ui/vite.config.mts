import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const headers = {
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "build",
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: Number.MAX_SAFE_INTEGER,
    reportCompressedSize: false,
  },
  server: {
    headers,
    proxy: {
      "/api/": process.env.ROYAL_API || "http://127.0.0.1:8081",
      "/ws": { target: process.env.ROYAL_API || "http://127.0.0.1:8081", ws: true },
    },
  },
  preview: { headers },
});
