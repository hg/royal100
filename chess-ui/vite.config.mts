import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const headers = {
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Opener-Policy": "same-origin",
};

function offlinePlay(): Plugin {
  const publicFiles = [
    "favicon.ico",
    "engine/offline.js",
    "engine/royal100.js",
    "engine/royal100.worker.js",
    "engine/royal100.wasm",
  ];

  return {
    name: "royal100-offline",
    apply: "build",
    async writeBundle({ dir }, bundle) {
      if (!dir) throw new Error("Offline play requires a build output directory");
      const files = [...Object.keys(bundle).filter(file => !file.endsWith(".map")), ...publicFiles].sort();
      const assets = await Promise.all(files.map(async file => {
        const contents = await readFile(join(dir, file));
        const integrity = createHash("sha256").update(contents).digest("base64");
        return ["/" + file, `sha256-${integrity}`];
      }));
      const source = await readFile(new URL("./scripts/offline-sw.js", import.meta.url), "utf8");
      const manifest = JSON.stringify(assets);
      const version = createHash("sha256").update(manifest).update(source).digest("hex");
      await writeFile(join(dir, "sw.js"),
        `const version = ${JSON.stringify(version)};\nconst assets = new Map(${manifest});\n\n${source}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), offlinePlay()],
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
