import { z } from "zod";
import type { ModuleId } from "@fogarr/core/kernel";
import type { LoadedHouseholdContext } from "@/core/households";
import { requestFingerprint, runIdempotent } from "@/core/http";
import { isReadOnlyActor, type Actor, type McpPrompt, type McpResource, type McpTool } from "@/core/kernel";
import { coreTools, NO_INPUT, type CoreTool } from "./core-tools";
import { deterministicId, idempotencyKeySchema, validateMcpPrompts, validateMcpResources, validateMcpTools } from "./define";
import { withReadableMoney } from "./money";
import { createPromptCatalog, type PromptCatalog } from "./prompts";
import { createResourceCatalog, type ResourceCatalog } from "./resources";
import { createGuardedRun, moduleFilter, withHouseholdId, type McpCall, type McpDeps } from "./run";
import { reminderTools } from "./reminder-tools";
import { calendarTools } from "./calendar-tools";
import { searchTools } from "./search-tools";
import { costTools } from "./cost-tools";
import { contactTools } from "@/core/contacts";

// Catálogo de herramientas y ejecución de UNA llamada (docs/spec/01-nucleo.md, RF-NUC-144). Las
// guardas (entrada, hogar, módulo, permiso y errores) son las de `run.ts`, comunes con los recursos
// y los *prompts*; aquí se añaden la idempotencia y los importes legibles.

/** Descripción de una herramienta tal como la lista `tools/list`. */
export interface ListedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; [key: string]: unknown };
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

interface CatalogEntry {
  name: string;
  moduleId: ModuleId | "core";
  core?: CoreTool;
  tool?: McpTool;
  /** Entrada completa; `scoped`, con `householdId` opcional (clave limitada a un hogar). */
  input: { open: z.ZodObject; scoped: z.ZodObject };
  listed: { open: ListedTool; scoped: ListedTool };
}

/** Resultado de `tools/call`: un bloque de texto con JSON. */
export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface McpCatalog {
  names: readonly string[];
  list(actor: Actor): Promise<ListedTool[]>;
  /** `null` si no existe ninguna herramienta con ese nombre en la instancia. */
  call(name: string, args: unknown, call: McpCall): Promise<McpToolResult | null>;
  prompts: PromptCatalog;
  resources: ResourceCatalog;
}

/** Lo que aporta un módulo al servidor MCP: los `providers.mcp…` de su manifiesto. */
export interface McpModule {
  moduleId: ModuleId;
  tools: readonly McpTool[];
  resources: readonly McpResource[];
  prompts: readonly McpPrompt[];
}

function listedTool(source: { name: string; title: string; description: string }, input: z.ZodObject, hints: Omit<ListedTool["annotations"], "title">): ListedTool {
  const schema = z.toJSONSchema(input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete schema["$schema"];
  return { name: source.name, title: source.title, description: source.description, inputSchema: { ...schema, type: "object" }, annotations: { title: source.title, ...hints } };
}

function coreEntry(core: CoreTool): CatalogEntry {
  const { open, scoped } = core.household ? withHouseholdId({}) : { open: z.strictObject(NO_INPUT.shape), scoped: z.strictObject(NO_INPUT.shape) };
  const hints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  return { name: core.name, moduleId: "core", core, input: { open, scoped }, listed: { open: listedTool(core, open, hints), scoped: listedTool(core, scoped, hints) } };
}

function toolEntry(moduleId: ModuleId | "core", tool: McpTool): CatalogEntry {
  const key = tool.access === "read" ? {} : { idempotencyKey: tool.idempotencyKey === "required" ? idempotencyKeySchema : idempotencyKeySchema.optional() };
  const { open, scoped } = withHouseholdId({ ...tool.input.shape, ...key });
  const hints = {
    readOnlyHint: tool.access === "read",
    destructiveHint: tool.access === "destructive",
    idempotentHint: true,
    openWorldHint: tool.openWorld ?? false,
  };
  return { name: tool.name, moduleId, tool, input: { open, scoped }, listed: { open: listedTool(tool, open, hints), scoped: listedTool(tool, scoped, hints) } };
}

/** Las de `CoreTool` son todas de lectura; las demás lo declaran (RF-NUC-141). */
const onlyReads = (entry: CatalogEntry) => (entry.tool ? entry.tool.access === "read" : entry.core !== undefined);

const textResult = (value: unknown, isError = false): McpToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }], ...(isError ? { isError } : {}) });

/**
 * Monta el catálogo con lo del núcleo y lo de los módulos NO retirados en la instancia. Lanza si
 * algo no cumple las reglas de `define.ts`.
 */
export function createMcpCatalog(deps: McpDeps, modules: readonly McpModule[]): McpCatalog {
  const problems = modules.flatMap(({ moduleId, tools, resources, prompts }) => {
    const descriptor = deps.descriptors.find((item) => item.id === moduleId);
    if (!descriptor) return [`${moduleId}: herramientas de un módulo desconocido`];
    return [...validateMcpTools(descriptor, tools), ...validateMcpResources(descriptor, resources), ...validateMcpPrompts(descriptor, prompts)];
  });
  if (problems.length > 0) throw new Error(`Declaraciones MCP no válidas:\n- ${problems.join("\n- ")}`);

  const available = modules.filter(({ moduleId }) => !deps.disabledModules.includes(moduleId));
  const guarded = createGuardedRun(deps);
  const entries: CatalogEntry[] = [
    ...coreTools.map(coreEntry),
    ...[...reminderTools, ...calendarTools, ...costTools, ...searchTools].map((tool) => toolEntry("core", tool)),
    ...contactTools.map((tool) => toolEntry("core", tool)),
    ...available.flatMap(({ moduleId, tools }) => tools.map((tool) => toolEntry(moduleId, tool))),
  ];
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  async function execute(entry: CatalogEntry, args: unknown, call: McpCall): Promise<McpToolResult> {
    const { core, tool } = entry;
    const target = {
      kind: "tool" as const,
      name: entry.name,
      moduleId: entry.moduleId,
      household: tool !== undefined || core?.household === true,
      permission: tool?.permission ?? core?.permission,
      onlyReads: onlyReads(entry),
      input: entry.input,
    };
    const outcome = await guarded(target, args, call, async ({ household, input: { idempotencyKey, ...input }, t, locale, coreCall }) => {
      if (core) return textResult(await core.run(coreCall, household));

      const { ctx } = household as LoadedHouseholdContext;
      const { userId } = call.actor;
      if (!tool || !userId) throw new Error(`Herramienta sin manejador: ${entry.name}`);
      const key = idempotencyKey as string | undefined;
      const run = () =>
        tool.handler(ctx, input as never, {
          t,
          signal: call.signal,
          clientId: (suffix = "") => (key === undefined ? undefined : deterministicId([ctx.householdId, userId, tool.name, key, String(suffix)])),
        });
      const route = `mcp.${tool.name}`;
      const output =
        tool.access === "read" || key === undefined
          ? await run()
          : (await runIdempotent({ db: ctx.db, actorUserId: userId, route, key, fingerprint: await requestFingerprint(route, input), successStatus: 200, now: deps.now }, run)).output;
      return textResult(withReadableMoney(output ?? null, ctx.household.currency, locale));
    });
    return outcome.ok ? outcome.value : textResult({ error: outcome.error }, true);
  }

  return {
    names: entries.map((entry) => entry.name),
    async list(actor) {
      const offered = isReadOnlyActor(actor) ? entries.filter(onlyReads) : entries;
      const { scoped, accessible } = await moduleFilter(deps, actor);
      return offered.filter((entry) => accessible(entry.moduleId)).map((entry) => (scoped ? entry.listed.scoped : entry.listed.open));
    },
    async call(name, args, call) {
      const entry = byName.get(name);
      return entry ? execute(entry, args, call) : null;
    },
    prompts: createPromptCatalog(deps, guarded, available),
    resources: createResourceCatalog(deps, guarded, available),
  };
}
