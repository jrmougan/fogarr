import { createHash } from "node:crypto";
import { z } from "zod";
import type { ModuleDescriptor, OwnerId } from "@fogarr/core/kernel";
import type { McpTool } from "@/core/kernel";

/** Declara una herramienta conservando el tipo de su entrada (docs/spec/01-nucleo.md, RF-NUC-144). */
export function defineMcpTool<TInput extends z.ZodObject>(tool: McpTool<TInput>): McpTool {
  // El núcleo solo llama al manejador con una entrada ya validada con SU esquema.
  return tool as unknown as McpTool;
}

/** Claves que añade el núcleo: ninguna herramienta las declara. */
const RESERVED_INPUTS = ["householdId", "idempotencyKey"] as const;

/** Problemas de las herramientas de un módulo (o del núcleo); el servidor no arranca con ninguno. */
export function validateMcpTools(descriptor: { id: OwnerId } & Pick<ModuleDescriptor, "permissions">, tools: readonly McpTool[]): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  const permissions = new Set(descriptor.permissions.map((permission) => permission.key));
  for (const tool of tools) {
    if (!new RegExp(`^${descriptor.id}(_[a-z]+){2,}$`).test(tool.name)) problems.push(`${tool.name}: el nombre debe ser ${descriptor.id}_<verbo>_<objeto>`);
    if (names.has(tool.name)) problems.push(`${tool.name}: herramienta repetida`);
    names.add(tool.name);
    if (!permissions.has(tool.permission)) problems.push(`${tool.name}: permiso no declarado: ${tool.permission}`);
    if (tool.access === "read" && tool.idempotencyKey) problems.push(`${tool.name}: una lectura no lleva idempotencyKey`);
    // El núcleo recompone el objeto a partir de sus campos: un `refine` del conjunto se perdería.
    if ((tool.input._zod.def.checks ?? []).length > 0) problems.push(`${tool.name}: las reglas entre campos van en el manejador, no en un refine de la entrada`);
    for (const key of RESERVED_INPUTS) if (key in tool.input.shape) problems.push(`${tool.name}: ${key} lo añade el núcleo`);
  }
  return problems;
}

/** Texto imprimible sin espacios, como la cabecera `Idempotency-Key` de la API. */
export const idempotencyKeySchema = z
  .string()
  .regex(/^[\x21-\x7e]{1,128}$/)
  .describe("Clave única de ESTA operación (p. ej. un UUID nuevo), sin espacios. Para reintentarla tras un fallo o una respuesta perdida, repite la misma clave con los mismos datos: no se duplica. Para otra operación, usa otra clave.");

/** cuid2 determinista: 24 caracteres en base 36 a partir de un sha256, empezando por letra. */
export function deterministicId(parts: readonly string[]): string {
  const hash = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `m${BigInt(`0x${hash}`).toString(36).padStart(50, "0").slice(-23)}`;
}
