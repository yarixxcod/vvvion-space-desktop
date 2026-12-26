import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed port in dev and a static build in ../dist.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: "es2022",
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 800,
    // The shell, window header, tray and ring each have an isolated entry point.
    rollupOptions: { input: { main: "index.html", titlebar: "titlebar.html", tray: "tray.html", call: "call.html" } },
  },
});
