// `fogarr import-killbill`: migración única desde killbill.
// Especificación: docs/spec/07-migracion-desde-killbill.md. Implementa las fases 0 a 7; lo
// que falta está en `PENDING_PHASES` (`run.ts`).
import { accessSync, constants, mkdirSync, readFileSync } from "node:fs";
import { defaultEnabledModules } from "@fogarr/core/kernel";
import { getDataDir, SERVER_VERSION } from "@/core/config";
import { registry } from "@/modules/registry";
import { OptionsError, parseImportOptions, USAGE } from "./options";
import { consoleSummary, redact, writeReport } from "./report";
import { runImport } from "./run";
import { EXIT, type ExitCode, type ImportSource } from "./types";

const noSource: ImportSource = {
  async read() {
    throw new Error("sin origen");
  },
  async close() {},
};

/** Clave de la URL (decodificada), para quitarla también si un mensaje la cita suelta. */
function passwordOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).password);
  } catch {
    return "";
  }
}

export async function importKillbillCommand(argv: string[]): Promise<ExitCode> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return EXIT.OK;
  }
  let options;
  try {
    options = parseImportOptions(argv, process.env);
  } catch (error) {
    if (!(error instanceof OptionsError)) throw error;
    console.error(`import-killbill: ${error.message}\n\n${USAGE}`);
    return EXIT.CONFIG;
  }

  // Los adaptadores se cargan aquí para que las pruebas unitarias no necesiten mysql2 ni base de datos.
  const { createMysqlSource, MissingDriverError } = await import("./source");
  const { createPostgresTarget } = await import("./target");
  const { createReceiptTarget } = await import("./receipts");
  let opened: ImportSource | null = null;
  let source = noSource;
  let url = "";
  try {
    if (!options.skipImport) {
      url = options.source ?? readFileSync(options.sourceFile ?? "", "utf8").trim();
      // Se conecta al leer: con la migración ya sellada, killbill puede no existir.
      source = {
        async read() {
          opened = await createMysqlSource(url);
          return opened.read();
        },
        async close() {
          await opened?.close();
        },
      };
    }
    // Antes de tocar nada: sin dónde dejar el informe no se empieza.
    mkdirSync(options.reportDir, { recursive: true, mode: 0o700 });
    accessSync(options.reportDir, constants.W_OK);
    const descriptors = registry.manifests.map((manifest) => manifest.descriptor);
    const report = await runImport(options, {
      source,
      target: createPostgresTarget(),
      // Los adjuntos van al mismo almacén que usa el servidor: `${FOGARR_DATA_DIR}/attachments`.
      receipts: createReceiptTarget(getDataDir()),
      modulesFor: (type) => defaultEnabledModules(descriptors, type as never),
      fogarrVersion: SERVER_VERSION,
    });
    for (const line of consoleSummary(report)) console.log(line);
    // Lo hecho, hecho está: un disco lleno no cambia el resultado.
    try {
      console.log(`Informe: ${writeReport(report, options.reportDir)}`);
    } catch (error) {
      console.error(`import-killbill: no se ha podido escribir el informe (${error instanceof Error ? error.name : "Error"})`);
    }
    return report.exitCode;
  } catch (error) {
    if (error instanceof MissingDriverError) {
      console.error(`import-killbill: ${error.message}`);
      return EXIT.CONFIG;
    }
    // Solo el tipo y un mensaje sin URL: el del conector podría contener la clave.
    const name = error instanceof Error ? error.name : "Error";
    const message = error instanceof Error ? redact(error.message, [url, passwordOf(url)]) : "";
    console.error(`import-killbill: error de configuración o de conexión (${name}${message ? `: ${message}` : ""})`);
    return EXIT.CONFIG;
  } finally {
    await source.close().catch(() => undefined);
  }
}
