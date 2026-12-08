// `pnpm api:check`: verifica que el contrato solo cambió de forma aditiva.
//
//  1. `packages/api/openapi.json` debe coincidir con el contrato (si no: `pnpm api:generate`).
//  2. Contra la última instantánea publicada (`packages/api/snapshots/v1-r<N>.json`):
//     no puede desaparecer ninguna operación (método + ruta) ni cambiar su `operationId`,
//     y si el contrato cambió, `API_REVISION` tiene que haber subido.
//
// TODO(api): comparación fina de esquemas (campos eliminados o renombrados, tipos
// cambiados, entradas que pasan a obligatorias, validaciones endurecidas), según
// docs/arquitectura/05-clientes-y-api.md, apartado 3.2.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { generateOpenApi, OPENAPI_PATH, SNAPSHOTS_DIR } from "./openapi";

interface OpenApiDocument {
  paths?: Record<string, Record<string, { operationId?: string }>>;
  "x-api-revision"?: number;
}

function operations(document: OpenApiDocument): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>();
  for (const [path, methods] of Object.entries(document.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods)) {
      result.set(`${method.toUpperCase()} ${path}`, operation.operationId);
    }
  }
  return result;
}

const problems: string[] = [];
const generated = await generateOpenApi();
const committed = existsSync(OPENAPI_PATH) ? readFileSync(OPENAPI_PATH, "utf8") : "";

if (generated !== committed) {
  problems.push("packages/api/openapi.json no coincide con el contrato: ejecuta `pnpm api:generate`");
}

const snapshots = existsSync(SNAPSHOTS_DIR)
  ? readdirSync(SNAPSHOTS_DIR)
      .map((name) => ({ name, revision: Number(/^v1-r(\d+)\.json$/.exec(name)?.[1]) }))
      .filter((snapshot) => Number.isInteger(snapshot.revision))
      .sort((a, b) => b.revision - a.revision)
  : [];
const latest = snapshots[0];

if (!latest) {
  console.log("api:check: todavía no hay instantáneas publicadas; solo se comprueba openapi.json");
} else {
  const previousText = readFileSync(new URL(latest.name, SNAPSHOTS_DIR), "utf8");
  const previous = JSON.parse(previousText) as OpenApiDocument;
  const current = JSON.parse(generated) as OpenApiDocument;
  const currentOperations = operations(current);
  for (const [key, operationId] of operations(previous)) {
    if (!currentOperations.has(key)) {
      problems.push(`cambio incompatible: desaparece ${key} (publicada en la revisión ${latest.revision})`);
    } else if (currentOperations.get(key) !== operationId) {
      problems.push(`cambio incompatible: ${key} cambia de operationId (${operationId})`);
    }
  }
  const currentRevision = current["x-api-revision"] ?? 0;
  if (previousText !== generated && currentRevision <= latest.revision) {
    problems.push(`el contrato cambió respecto a v1-r${latest.revision} y API_REVISION no subió`);
  }
}

if (problems.length > 0) {
  console.error(`api:check: ${problems.length} problema(s)\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log("api:check: correcto");
