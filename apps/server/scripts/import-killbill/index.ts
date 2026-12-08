// `fogarr import-killbill`: migración única desde killbill.
// Especificación: docs/spec/07-migracion-desde-killbill.md. ESQUELETO: implementa opciones,
// fases, modo simulación, parte del control previo, informe y códigos de salida; la
// transformación, la carga, la verificación de saldos y los ficheros son TODO(import).
import { readFileSync } from "node:fs";
import { OptionsError, parseImportOptions, USAGE } from "./options";
import { writeReport } from "./report";
import { runImport } from "./run";
import { EXIT, type ExitCode, type ImportSource } from "./types";

const noSource: ImportSource = {
  async read() {
    throw new Error("sin origen");
  },
  async close() {},
};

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
  const { createMysqlSource, createPostgresTarget } = await import("./adapters");
  let source = noSource;
  try {
    if (!options.finalize) {
      const url = options.source ?? readFileSync(options.sourceFile ?? "", "utf8").trim();
      source = await createMysqlSource(url);
    }
    const report = await runImport(options, { source, target: createPostgresTarget() });
    const dir = writeReport(report, options.reportDir);
    // Por consola solo agregados y códigos; el detalle va al informe.
    const blockers = report.anomalies.filter((item) => item.severity === "blocker").length;
    console.log(
      `import-killbill: modo ${report.mode} · bloqueantes ${blockers} · confirmado ${report.committed ? "sí" : "no"} · código ${report.exitCode}`,
    );
    console.log(`Informe: ${dir}`);
    return report.exitCode;
  } catch {
    // Sin detalles: el mensaje de error del conector podría contener la URL con la clave.
    console.error("import-killbill: error de configuración o de conexión con el origen o el destino");
    return EXIT.CONFIG;
  } finally {
    await source.close();
  }
}
