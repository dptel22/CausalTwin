import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const configDir = path.dirname(fileURLToPath(import.meta.url));
const apiTarget = process.env.VITE_API_BASE_URL || "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.includes("/node_modules/three/")) {
            return "three-vendor";
          }
          if (
            normalized.includes("/node_modules/recharts/") ||
            normalized.includes("/node_modules/d3-") ||
            normalized.includes("/node_modules/victory-vendor/")
          ) {
            return "charts-vendor";
          }
          if (
            normalized.includes("/node_modules/@dagrejs/") ||
            normalized.includes("/node_modules/dagre/") ||
            normalized.includes("/node_modules/graphlib/")
          ) {
            return "graph-vendor";
          }
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/react-router") ||
            normalized.includes("/node_modules/scheduler/")
          ) {
            return "react-vendor";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    allowedHosts: true,
    hmr: false,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  test: {
    root: configDir,
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    environment: "jsdom",
    globals: true,
    setupFiles: [path.resolve(configDir, "src/test/setup.ts").replace(/\\/g, "/")],
  },
});
