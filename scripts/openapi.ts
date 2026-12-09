// Generación del documento OpenAPI 3.1 a partir del contrato (`@fogarr/api`).
import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { contract } from "@fogarr/api/contract";
import { API_REVISION, API_VERSION } from "@fogarr/api/revision";

export const OPENAPI_PATH = new URL("../packages/api/openapi.json", import.meta.url);
export const SNAPSHOTS_DIR = new URL("../packages/api/snapshots/", import.meta.url);

interface OperationObject {
  parameters?: unknown[];
  [extension: `x-${string}`]: unknown;
}

/** Procedimientos `offline: true` del contrato, como `[método en minúsculas, ruta]`. */
function offlineOperations(node: unknown): Array<[string, string]> {
  if (typeof node !== "object" || node === null) return [];
  if ("~orpc" in node) {
    const def = (node as { "~orpc": { meta: { offline?: boolean }; route: { method?: string; path?: string } } })["~orpc"];
    return def.meta.offline && def.route.method && def.route.path ? [[def.route.method.toLowerCase(), def.route.path]] : [];
  }
  return Object.values(node).flatMap(offlineOperations);
}

/**
 * Los procedimientos `offline: true` aceptan la cabecera `Idempotency-Key`
 * (docs/arquitectura/05-clientes-y-api.md, apartado 6.4). Sale de los metadatos del
 * contrato, así que el documento la declara en todos ellos sin anotarla uno a uno.
 */
const IDEMPOTENCY_KEY_PARAMETER = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description:
    "Clave de idempotencia de la operación (texto imprimible sin espacios, de 1 a 128 caracteres). Reenviar la misma petición con la misma clave devuelve la respuesta guardada (cabecera `Idempotent-Replayed: true`) sin repetir el efecto, durante 30 días. Con otra petición o de otro usuario responde 409.",
  schema: { type: "string", minLength: 1, maxLength: 128, pattern: "^[\\x21-\\x7E]+$" },
} as const;

export async function generateOpenApi(): Promise<string> {
  const generator = new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] });
  const document = await generator.generate(contract, {
    info: {
      title: "fogarr API",
      version: `${API_VERSION}.${API_REVISION}`,
      description:
        "API REST de fogarr. Dentro de /api/v1 solo hay cambios aditivos; `x-api-revision` es la revisión del contrato.",
      license: { name: "AGPL-3.0-or-later" },
    },
    servers: [{ url: "/api/v1" }],
  });
  const paths = (document.paths ?? {}) as Record<string, Record<string, OperationObject | undefined> | undefined>;
  for (const [method, path] of offlineOperations(contract)) {
    const operation = paths[path]?.[method];
    if (!operation) throw new Error(`openapi: no existe la operación ${method.toUpperCase()} ${path} del procedimiento offline`);
    operation.parameters = [...(operation.parameters ?? []), IDEMPOTENCY_KEY_PARAMETER];
    operation["x-fogarr-offline"] = true;
  }
  return `${JSON.stringify({ ...document, "x-api-revision": API_REVISION }, null, 2)}\n`;
}
