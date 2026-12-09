// `pnpm db:types` · `pnpm db:types:check`: tipos de la base de datos para Kysely.
//
// Genera `src/core/db/schema.ts` con kysely-codegen leyendo una base de datos YA MIGRADA
// (`pnpm db:migrate`). El fichero se versiona: `pnpm build` y `pnpm typecheck` no necesitan
// base de datos. Con `--verify` no escribe: falla si el fichero versionado no coincide con
// la base de datos (lo ejecuta el CI tras migrar).
//
// Opciones fijas, coherentes con los analizadores de `src/core/db/pg-types.ts`:
//   --date-parser string      DATE es una fecha civil "YYYY-MM-DD" (regla 5 de AGENTS.md)
//   --numeric-parser string   NUMERIC llega como cadena exacta, nunca como float
//   --exclude-pattern pgboss.*   el esquema `pgboss` es de pg-boss (la cola de trabajos), que
//                             lo instala al arrancar el servidor: no es esquema de fogarr y
//                             no entra en los tipos, exista o no en la base de datos
//
// Si kysely-codegen dejara de mantenerse o de funcionar, la salida es escribir a mano estas
// mismas interfaces: el fichero es TypeScript corriente y nada más depende del generador.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { getDatabaseUrl } from "@/core/config";

const url = getDatabaseUrl();
if (!url) {
  console.error("db:types: DATABASE_URL (o DATABASE_URL_FILE) no está definida");
  process.exit(3);
}

const serverDir = join(import.meta.dirname, "..");
const verify = process.argv.includes("--verify");
const result = spawnSync(
  "kysely-codegen",
  [
    "--dialect=postgres",
    "--out-file=src/core/db/schema.ts",
    "--date-parser=string",
    "--numeric-parser=string",
    "--exclude-pattern=pgboss.*",
    "--log-level=error",
    ...(verify ? ["--verify"] : []),
  ],
  // La URL va por el entorno y no en los argumentos: no debe verse en `ps`.
  { cwd: serverDir, stdio: "inherit", shell: true, env: { ...process.env, DATABASE_URL: url } },
);
if (result.status !== 0 && verify) {
  console.error("db:types: src/core/db/schema.ts no coincide con la base de datos migrada. Ejecuta `pnpm db:types` y versiona el resultado.");
}
process.exit(result.status ?? 1);
