// Opciones de `fogarr import-killbill` (docs/spec/07-migracion-desde-killbill.md, 8.1).
import { parseArgs } from "node:util";

export interface ImportOptions {
  /** URL MySQL de killbill (solo SELECT). Nunca se registra ni se escribe en el informe. */
  source: string | null;
  /** Fichero con la URL, para no exponer la clave en la línea de órdenes. */
  sourceFile: string | null;
  /** Copia o montaje de solo lectura del volumen `killbill_uploads`. */
  uploads: string | null;
  dryRun: boolean;
  timezone: string;
  /** Subconjunto para ensayos; nunca en el corte. */
  onlyHouseholds: string[] | null;
  skipUploads: boolean;
  acceptSourceDrift: boolean;
  reportDir: string;
  finalize: boolean;
  /** Con `finalize`: activa y sella con la última importación que ya hay. */
  skipImport: boolean;
}

export class OptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OptionsError";
  }
}

export const USAGE = `Uso: fogarr import-killbill --source mysql://… --uploads /import/uploads [opciones]

  --source <url>            URL MySQL de killbill (usuario con solo SELECT)
  --source-file <ruta>      Fichero con la URL (o FOGARR_IMPORT_SOURCE_FILE)
  --uploads <dir>           Copia de solo lectura del volumen killbill_uploads
  --dry-run                 Simulación: fases 0 a 4 y ROLLBACK; no escribe nada
  --timezone <zona>         Zona horaria de los hogares (por defecto Europe/Madrid)
  --only-households <ids>   Subconjunto separado por comas (solo ensayos)
  --skip-uploads            Solo base de datos
  --accept-source-drift     Toma la fórmula como referencia si el libro de killbill no cuadra
  --report-dir <dir>        Carpeta del informe (por defecto /data/import-killbill)
  --finalize                Cambio definitivo, con killbill parado: importa por última vez y, si todo
                            va bien, fogarr pasa a crear los gastos recurrentes y ya no se importa más
  --skip-import             Con --finalize: sin esa última importación (fogarr ya está en uso)

Códigos de salida: 0 correcto · 1 bloqueantes en el control previo · 2 verificación fallida
· 3 configuración o conexión · 4 ficheros incompletos (relanzar)`;

export function parseImportOptions(argv: string[], env: Record<string, string | undefined> = {}): ImportOptions {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        source: { type: "string" },
        "source-file": { type: "string" },
        uploads: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        timezone: { type: "string", default: "Europe/Madrid" },
        "only-households": { type: "string" },
        "skip-uploads": { type: "boolean", default: false },
        "accept-source-drift": { type: "boolean", default: false },
        "report-dir": { type: "string", default: "/data/import-killbill" },
        finalize: { type: "boolean", default: false },
        "skip-import": { type: "boolean", default: false },
      },
    }));
  } catch (error) {
    throw new OptionsError(error instanceof Error ? error.message : "opciones no válidas");
  }

  const options: ImportOptions = {
    source: values.source ?? null,
    sourceFile: values["source-file"] ?? env["FOGARR_IMPORT_SOURCE_FILE"] ?? null,
    uploads: values.uploads ?? null,
    dryRun: values["dry-run"],
    timezone: values.timezone,
    onlyHouseholds: values["only-households"]
      ? values["only-households"].split(",").map((id) => id.trim()).filter((id) => id.length > 0)
      : null,
    skipUploads: values["skip-uploads"],
    acceptSourceDrift: values["accept-source-drift"],
    reportDir: values["report-dir"],
    finalize: values.finalize,
    skipImport: values["skip-import"],
  };

  if (options.skipImport && !options.finalize) throw new OptionsError("--skip-import solo vale con --finalize");
  if (options.finalize) {
    if (options.dryRun) throw new OptionsError("--finalize no se puede combinar con --dry-run");
    if (options.onlyHouseholds) throw new OptionsError("--finalize no se puede combinar con --only-households");
    if (options.skipImport) {
      if (options.source || values["source-file"] || options.uploads || options.skipUploads) throw new OptionsError("--skip-import no lee killbill: quita --source, --uploads y --skip-uploads");
      return options;
    }
  }
  if (options.source && options.sourceFile) throw new OptionsError("usa --source o --source-file, no los dos");
  if (!options.source && !options.sourceFile) throw new OptionsError("falta --source (o --source-file)");
  if (options.source && !/^mysql:\/\//.test(options.source)) throw new OptionsError("--source debe empezar por mysql://");
  if (!options.uploads && !options.skipUploads) throw new OptionsError("falta --uploads (o --skip-uploads)");
  try {
    new Intl.DateTimeFormat("es", { timeZone: options.timezone });
  } catch {
    throw new OptionsError(`zona horaria desconocida: ${options.timezone}`);
  }
  return options;
}
