import { readFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const { version } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "package.json"), "utf8")) as {
  version: string;
};

// Web de fogarr: SPA de React. En desarrollo la sirve Vite (puerto 5173) con proxy de
// `/api` al servidor; en producción son ficheros estáticos que sirve `apps/server`.
export default defineConfig({
  plugins: [
    // Debe ir ANTES de react(): genera `src/routeTree.gen.ts` y trocea el código por ruta.
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  define: {
    // Versión de la web para la cabecera `X-Fogarr-Client: web/<versión>`.
    "import.meta.env.VITE_FOGARR_VERSION": JSON.stringify(process.env["FOGARR_VERSION"] ?? version),
  },
  server: {
    // Solo `localhost` por defecto: el servidor de desarrollo (y su proxy a la API) no se
    // expone a la red. Para probar desde el móvil: `FOGARR_DEV_LAN=true pnpm dev`.
    host: process.env["FOGARR_DEV_LAN"] === "true" ? true : "localhost",
    port: 5173,
    // Sin `changeOrigin`: el servidor ve el mismo anfitrión que el navegador, de modo que
    // las cookies y la comprobación de `Origin` funcionan igual que en producción.
    proxy: { "/api": "http://localhost:3000" },
  },
  // Sin mapas de fuente por defecto: la imagen los serviría públicamente y pesan más que
  // el resto de la web junta (2,9 MB de 5,2). El código es abierto; quien los necesite para
  // depurar un build de producción compila con `FOGARR_WEB_SOURCEMAPS=true pnpm build`.
  build: { outDir: "dist", sourcemap: process.env["FOGARR_WEB_SOURCEMAPS"] === "true" },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/testing/setup.ts"],
  },
});
