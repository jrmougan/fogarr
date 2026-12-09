// SPDX-License-Identifier: AGPL-3.0-or-later
// CLI `fogarr`: segunda entrada del empaquetado (`build.mjs` → `dist/cli.js`), incluida en
// la imagen del servidor (docs/arquitectura/01-stack.md, apartado 6).
// Uso: `docker compose exec app fogarr <orden>` · en desarrollo: `pnpm --filter @fogarr/server cli <orden>`.
import { EnvError, getEnv, SERVER_VERSION } from "@/core/config";
import { importKillbillCommand } from "./import-killbill";
import { migrateCommand } from "./migrate";
import { runSeed } from "./seed";
import { dbWaitCommand, postMigrateCommand, preMigrateCommand } from "./startup";
import { userCommand } from "./user";

const USAGE = `fogarr ${SERVER_VERSION}

Órdenes:
  version            Muestra la versión del servidor
  check-env          Valida las variables de entorno (lo usa docker/entrypoint.sh)
  import-killbill    Migración única desde killbill (--help para sus opciones)
  db-wait            Espera a que PostgreSQL acepte conexiones (arranque del contenedor)
  pre-migrate        Comprueba la versión guardada y hace el volcado previo a migrar
  migrate            Aplica las migraciones SQL pendientes (migrate status: las lista)
  post-migrate       Guarda la versión del servidor tras migrar
  seed               Datos de sistema de cada módulo (idempotente; se ejecuta en cada arranque)
  user reset-password <correo>
                     Genera un enlace de un solo uso para fijar una contraseña nueva

Pendientes (TODO): worker, backup, restore, user create, user set-admin, household`;

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "version":
      console.log(SERVER_VERSION);
      return 0;
    case "check-env":
      try {
        getEnv();
        console.log("Configuración correcta");
        return 0;
      } catch (error) {
        if (!(error instanceof EnvError)) throw error;
        console.error(error.message);
        return 3;
      }
    case "import-killbill":
      return importKillbillCommand(rest);
    case "db-wait":
      return dbWaitCommand();
    case "pre-migrate":
      return preMigrateCommand();
    case "migrate":
      return migrateCommand(rest);
    case "post-migrate":
      return postMigrateCommand();
    case "seed":
      await runSeed((message) => console.log(`[fogarr] ${message}`));
      return 0;
    case "user":
      return userCommand(rest);
    case undefined:
    case "help":
    case "--help":
      console.log(USAGE);
      return 0;
    default:
      console.error(`Orden desconocida: ${command}\n\n${USAGE}`);
      return 3;
  }
}

process.exitCode = await main();
