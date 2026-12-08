// Generación del documento OpenAPI 3.1 a partir del contrato (`@fogarr/api`).
import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { contract } from "@fogarr/api/contract";
import { API_REVISION, API_VERSION } from "@fogarr/api/revision";

export const OPENAPI_PATH = new URL("../packages/api/openapi.json", import.meta.url);
export const SNAPSHOTS_DIR = new URL("../packages/api/snapshots/", import.meta.url);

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
  return `${JSON.stringify({ ...document, "x-api-revision": API_REVISION }, null, 2)}\n`;
}
