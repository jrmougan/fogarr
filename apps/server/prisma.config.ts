import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "prisma/config";

// En desarrollo, las variables pueden estar en `apps/server/.env` (lo mismo que lee
// `pnpm dev`). No pisa las que ya estén en el entorno; en la imagen el fichero no existe.
// La CLI de Prisma se ejecuta siempre desde `apps/server` (o `/app` en la imagen).
if (existsSync(".env")) process.loadEnvFile(".env");

// La URL solo hace falta para migrar; `prisma generate` y el build funcionan sin base de
// datos. Se usa un valor inerte si no está definida para que la CLI no falle al cargar.
// Admite `DATABASE_URL_FILE` (secretos de Docker), igual que `src/core/config/env.ts`.
const fromFile = process.env["DATABASE_URL_FILE"]
  ? readFileSync(process.env["DATABASE_URL_FILE"], "utf8").replace(/\r?\n$/, "")
  : undefined;
const databaseUrl =
  process.env["DATABASE_URL"] ?? fromFile ?? "postgresql://fogarr:fogarr@localhost:5432/fogarr";

export default defineConfig({
  schema: "prisma/schema",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --env-file-if-exists=.env scripts/cli.ts seed",
  },
  datasource: {
    url: databaseUrl,
  },
});
