// `pnpm api:generate`: regenera packages/api/openapi.json (versionado) desde el contrato.
import { writeFileSync } from "node:fs";
import { generateOpenApi, OPENAPI_PATH } from "./openapi";

const document = await generateOpenApi();
writeFileSync(OPENAPI_PATH, document);
console.log(`openapi.json regenerado (${document.length} bytes)`);
