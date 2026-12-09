// `fogarr backup` y `fogarr restore` (docs/spec/01-nucleo.md, RF-NUC-131;
// 03-tenancy-y-seguridad.md, apartado 8.3). La lógica está en `@/core/backup`; aquí van los
// argumentos, la confirmación y los mensajes.
import { createInterface } from "node:readline/promises";
import { Client } from "pg";
import { EnvError, loadEnv, SERVER_VERSION } from "@/core/config";
import { disconnectRootDb } from "@/core/db/root";
import {
  checkRestorable,
  describeTarget,
  openBackup,
  restoreDatabase,
  runBackup,
  swapAttachments,
  type OpenedBackup,
} from "@/core/backup";
import { loadInstalledMigrations, runMigrations } from "../migrate";
import { postMigrateCommand } from "../startup";
import { restoreConfirmation, targetHasData, type RestoreTarget } from "./plan";

const BACKUP_USAGE = `Uso: fogarr backup [--with-attachments]

  Copia de seguridad de la base de datos en <FOGARR_DATA_DIR>/backups
  (fogarr-manual-<versión>-<fecha>.sql.gz). La retención automática nunca borra estas copias.

  --with-attachments   Incluye los ficheros de los adjuntos: produce un .tar con el volcado
                       y la carpeta attachments/`;

const RESTORE_USAGE = `Uso: fogarr restore <fichero> [--yes] [--overwrite]

  Sustituye el contenido de la base de datos por el de una copia (.sql.gz o .tar) hecha con
  fogarr. Comprueba antes la copia entera y rechaza las corruptas y las de una versión
  posterior. Para el servidor antes de restaurar y arráncalo después.

  --yes         No pregunta (necesario sin terminal). Basta si la base de datos no tiene datos
  --overwrite   Con --yes, permite sustituir una base de datos que YA TIENE datos`;

function log(message: string) {
  console.log(`[fogarr] ${message}`);
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Entorno validado (leído en el momento, sin caché), o `null` tras explicar qué falta. */
function loadEnvironment() {
  try {
    return loadEnv(process.env);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(error.message);
    return null;
  }
}

export async function backupCommand(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(BACKUP_USAGE);
    return 0;
  }
  const unknown = argv.find((arg) => arg !== "--with-attachments");
  if (unknown !== undefined) {
    console.error(`backup: argumento desconocido «${unknown}»\n\n${BACKUP_USAGE}`);
    return 3;
  }
  const env = loadEnvironment();
  if (!env) return 3;
  try {
    const result = await runBackup({
      kind: "manual",
      dataDir: env.FOGARR_DATA_DIR,
      now: new Date(),
      withAttachments: argv.includes("--with-attachments"),
    });
    log(`Copia guardada en ${result.path} (${megabytes(result.sizeBytes)})`);
    log("Contiene los datos de TODOS los hogares: guárdala fuera de esta máquina y en un sitio privado.");
    return 0;
  } catch (error) {
    console.error(`[fogarr] La copia ha fallado: ${error instanceof Error ? error.message : error}`);
    return 1;
  } finally {
    await disconnectRootDb();
  }
}

async function inspectTarget(databaseUrl: string): Promise<RestoreTarget> {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const tables = Number((await client.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'")).rows[0]?.n ?? 0);
    const exists = async (table: string) => (await client.query("SELECT to_regclass($1) AS oid", [`public."${table}"`])).rows[0]?.oid !== null;
    if (!(await exists("core_user")) || !(await exists("core_household"))) return { tables, users: null, households: null };
    const count = async (table: string) => Number((await client.query(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0]?.n ?? 0);
    return { tables, users: await count("core_user"), households: await count("core_household") };
  } finally {
    await client.end();
  }
}

function describeData(target: RestoreTarget): string {
  if (target.users === null || target.households === null) {
    return target.tables === 0 ? "está vacía" : `tiene ${target.tables} tablas que no son de fogarr`;
  }
  return target.users + target.households === 0
    ? "tiene el esquema de fogarr, sin usuarios ni hogares"
    : `TIENE DATOS: ${target.users} usuarios y ${target.households} hogares`;
}

export async function restoreCommand(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(RESTORE_USAGE);
    return 0;
  }
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const files = argv.filter((arg) => !arg.startsWith("--"));
  const unknown = flags.find((flag) => flag !== "--yes" && flag !== "--overwrite");
  if (unknown !== undefined || files.length !== 1) {
    console.error(`restore: ${unknown !== undefined ? `argumento desconocido «${unknown}»` : "indica un único fichero de copia"}\n\n${RESTORE_USAGE}`);
    return 3;
  }
  const file = files[0] as string;
  const env = loadEnvironment();
  if (!env) return 3;
  const databaseUrl = env.DATABASE_URL;
  const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));

  let backup: OpenedBackup | null = null;
  try {
    // 1. La copia, entera, antes de tocar nada.
    log(`Comprobando la copia ${file}…`);
    backup = await openBackup(file, { dataDir: env.FOGARR_DATA_DIR });
    const { header } = backup;
    const verdict = checkRestorable(header, { version: SERVER_VERSION, migrations: loadInstalledMigrations().map((migration) => migration.id) });
    if (!verdict.ok) {
      console.error(`[fogarr] No se restaura: ${verdict.reason}.`);
      return 1;
    }

    // 2. Qué se va a hacer, con todas las letras.
    const target = await inspectTarget(databaseUrl);
    const hasData = targetHasData(target);
    log(`Copia de fogarr ${header.version}, hecha el ${header.createdAt}${backup.attachmentsPath ? ", con adjuntos" : ", sin adjuntos"}.`);
    log(`Destino: la base de datos ${describeTarget(databaseUrl)}, que ${describeData(target)}.`);
    log(
      hasData
        ? "Se BORRARÁ todo el contenido actual de esa base de datos y se sustituirá por el de la copia."
        : "Se cargará el contenido de la copia en esa base de datos.",
    );
    if (backup.attachmentsPath) {
      log(`Los adjuntos actuales de ${env.FOGARR_DATA_DIR}/attachments se apartarán (no se borran) y se pondrán los de la copia.`);
    } else {
      log("La copia no lleva adjuntos: los ficheros de adjuntos del volumen NO se tocan y pueden no corresponder a estos datos.");
    }

    // 3. Confirmación explícita.
    const confirmation = restoreConfirmation({
      hasData,
      yes: flags.includes("--yes"),
      overwrite: flags.includes("--overwrite"),
      interactive: Boolean(process.stdin.isTTY),
    });
    if (confirmation.action === "refuse") {
      console.error(`[fogarr] No se ha restaurado nada: ${confirmation.reason}.`);
      return 3;
    }
    if (confirmation.action === "ask") {
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      const expected = confirmation.expect === "database-name" ? databaseName : "s";
      const answer = await prompt.question(
        confirmation.expect === "database-name"
          ? `Para confirmar, escribe el nombre de la base de datos (${databaseName}): `
          : "¿Restaurar? Escribe «s» para confirmar: ",
      );
      prompt.close();
      if (answer.trim() !== expected) {
        console.error("[fogarr] No se ha restaurado nada: confirmación no recibida.");
        return 3;
      }
    }

    // 4. La base de datos, en una transacción: o entra entera o no cambia nada.
    log("Restaurando la base de datos…");
    await restoreDatabase({ dumpPath: backup.dumpPath, databaseUrl });
    log("Base de datos restaurada.");

    // 5. Los adjuntos de la copia.
    if (backup.attachmentsPath) {
      const aside = await swapAttachments({ dataDir: env.FOGARR_DATA_DIR, attachmentsPath: backup.attachmentsPath, now: new Date() });
      log("Adjuntos restaurados.");
      if (aside) log(`Los adjuntos anteriores están en ${aside}: bórralos cuando compruebes el resultado.`);
    }

    // 6. Operativa: si la copia es de un esquema anterior, se migra; y se anota la versión.
    const migrated = await runMigrations({ connectionString: databaseUrl, migrations: loadInstalledMigrations(), serverVersion: SERVER_VERSION, log });
    if (migrated.applied.length > 0) log(`Migraciones aplicadas sobre la copia: ${migrated.applied.length}`);
    await postMigrateCommand();
    log("Restauración terminada. Arranca (o reinicia) el servidor: docker compose up -d app");
    return 0;
  } catch (error) {
    console.error(`[fogarr] No se ha podido restaurar: ${error instanceof Error ? error.message : error}`);
    return 1;
  } finally {
    await backup?.close();
  }
}
