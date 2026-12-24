import { createHash } from "node:crypto";
import { z } from "zod";
import type { ModuleDescriptor, OwnerId } from "@fogarr/core/kernel";
import type { McpPrompt, McpResource, McpTool } from "@/core/kernel";

/** Declara una herramienta conservando el tipo de su entrada (docs/spec/01-nucleo.md, RF-NUC-144). */
export function defineMcpTool<TInput extends z.ZodObject>(tool: McpTool<TInput>): McpTool {
  // El núcleo solo llama al manejador con una entrada ya validada con SU esquema.
  return tool as unknown as McpTool;
}

/** Declara un *prompt* conservando el tipo de su entrada (RF-NUC-146). */
export function defineMcpPrompt<TInput extends z.ZodObject>(prompt: McpPrompt<TInput>): McpPrompt {
  return prompt as unknown as McpPrompt;
}

/** Declara un recurso (RF-NUC-146). */
export const defineMcpResource = (resource: McpResource): McpResource => resource;

/** Claves que añade el núcleo: nadie las declara. */
const RESERVED_INPUTS = ["householdId", "idempotencyKey"] as const;

type Owner = { id: OwnerId } & Pick<ModuleDescriptor, "permissions">;

/** Lo que se exige por igual a herramientas, recursos y *prompts*: prefijo, sin repetir y permiso declarado. */
function commonProblems(owner: Owner, items: ReadonlyArray<{ name: string; permission: string }>, rules: { name: RegExp; shape: string; repeated: string }): string[] {
  const permissions = new Set(owner.permissions.map((permission) => permission.key));
  const names = new Set<string>();
  return items.flatMap(({ name, permission }) => {
    const problems: string[] = [];
    if (!rules.name.test(name)) problems.push(`${name}: el nombre debe ser ${rules.shape}`);
    if (names.has(name)) problems.push(`${name}: ${rules.repeated}`);
    names.add(name);
    if (!permissions.has(permission)) problems.push(`${name}: permiso no declarado: ${permission}`);
    return problems;
  });
}

function inputProblems({ name, input }: { name: string; input: z.ZodObject }, builder: string): string[] {
  const problems: string[] = [];
  // El núcleo recompone el objeto a partir de sus campos: un `refine` del conjunto se perdería.
  if ((input._zod.def.checks ?? []).length > 0) problems.push(`${name}: las reglas entre campos van en ${builder}, no en un refine de la entrada`);
  for (const key of RESERVED_INPUTS) if (key in input.shape) problems.push(`${name}: ${key} lo añade el núcleo`);
  return problems;
}

/** Problemas de las herramientas de un módulo (o del núcleo); el servidor no arranca con ninguno. */
export function validateMcpTools(owner: Owner, tools: readonly McpTool[]): string[] {
  return [
    ...commonProblems(owner, tools, { name: new RegExp(`^${owner.id}(_[a-z]+){2,}$`), shape: `${owner.id}_<verbo>_<objeto>`, repeated: "herramienta repetida" }),
    ...tools.flatMap((tool) => [
      ...(tool.access === "read" && tool.idempotencyKey ? [`${tool.name}: una lectura no lleva idempotencyKey`] : []),
      ...inputProblems(tool, "el manejador"),
    ]),
  ];
}

/** Lo mismo con los *prompts*; además, sus argumentos solo pueden ser textos. */
export function validateMcpPrompts(owner: Owner, prompts: readonly McpPrompt[]): string[] {
  return [
    ...commonProblems(owner, prompts, { name: new RegExp(`^${owner.id}(_[a-z]+)+$`), shape: `${owner.id}_<nombre>`, repeated: "prompt repetido" }),
    ...prompts.flatMap((prompt) => [
      ...inputProblems(prompt, "build"),
      ...Object.entries(prompt.input.shape)
        .filter(([, field]) => (z.toJSONSchema(field, { io: "input", unrepresentable: "any" }) as { type?: unknown }).type !== "string")
        .map(([key]) => `${prompt.name}: el argumento ${key} debe ser un texto`),
    ]),
  ];
}

/** Lo mismo con los recursos; además, su `path` es un tramo de URI y no se repite. */
export function validateMcpResources(owner: Owner, resources: readonly McpResource[]): string[] {
  const paths = new Set<string>();
  return [
    ...commonProblems(owner, resources, { name: new RegExp(`^${owner.id}(_[a-z]+)+$`), shape: `${owner.id}_<objeto>`, repeated: "recurso repetido" }),
    ...resources.flatMap(({ name, path }) => {
      const problems: string[] = [];
      if (!/^[a-z]+(-[a-z]+)*$/.test(path)) problems.push(`${name}: path no válido: ${path}`);
      if (paths.has(path)) problems.push(`${name}: path repetido: ${path}`);
      paths.add(path);
      return problems;
    }),
  ];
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
