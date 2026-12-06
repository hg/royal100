import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const require = createRequire(import.meta.url);
const headers = {
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      events: require.resolve("events/"),
    },
  },
  build: { outDir: "build" },
  server: { headers },
  preview: { headers },
});
