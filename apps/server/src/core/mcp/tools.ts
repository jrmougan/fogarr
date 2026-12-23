import { z } from "zod";
import { ForbiddenError, isDomainError, PolicyError, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import type { Locale } from "@fogarr/core/i18n";
import type { LoadedHouseholdContext } from "@/core/households";
import { domainErrorMessage, requestFingerprint, runIdempotent } from "@/core/http";
import { pickLocale, type TranslatorFactory } from "@/core/i18n";
import { isReadOnlyActor, type Actor, type McpTool } from "@/core/kernel";
import { apiKeyReadOnly } from "@/core/permissions";
import { coreTools, NO_INPUT, type CoreTool } from "./core-tools";
import { deterministicId, idempotencyKeySchema, validateMcpTools } from "./define";
import { withReadableMoney } from "./money";
import { reminderTools } from "./reminder-tools";
import { calendarTools } from "./calendar-tools";
import { searchTools } from "./search-tools";
import { costTools } from "./cost-tools";
import { contactTools } from "@/core/contacts";

// Catálogo de herramientas y ejecución de UNA llamada (docs/spec/01-nucleo.md, RF-NUC-144). Es el
// equivalente, para MCP, de la cadena de guardas de `@/core/http`, en el mismo orden:
//
//   entrada → contexto de hogar (404) → módulo activo → permiso → idempotencia → servicio
//   → traducción de errores → importes legibles

export interface McpDeps {
  loadHouseholdContext(actor: Actor, householdId: string, now: Date): Promise<LoadedHouseholdContext>;
  translator: TranslatorFactory;
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly ModuleId[];
  defaultLocale: Locale;
  now(): Date;
  logger: { info(payload: object, message: string): void; error(payload: object, message: string): void };
}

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

export interface McpCall {
  actor: Actor;
  requestId?: string;
  acceptLanguage: string | null;
  signal: AbortSignal;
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
}

const householdIdSchema = z.string().min(1).max(64);
const HOUSEHOLD_ID = householdIdSchema.describe("Id del hogar (core_list_households).");
const SCOPED_HOUSEHOLD_ID = householdIdSchema.optional().describe("Id del hogar. Se puede omitir: esta clave está limitada a uno.");

function listedTool(source: { name: string; title: string; description: string }, input: z.ZodObject, hints: Omit<ListedTool["annotations"], "title">): ListedTool {
  const schema = z.toJSONSchema(input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete schema["$schema"];
  return { name: source.name, title: source.title, description: source.description, inputSchema: { ...schema, type: "object" }, annotations: { title: source.title, ...hints } };
}

function coreEntry(core: CoreTool): CatalogEntry {
  const open = z.strictObject(core.household ? { householdId: HOUSEHOLD_ID } : {});
  const scoped = z.strictObject(core.household ? { householdId: SCOPED_HOUSEHOLD_ID } : NO_INPUT.shape);
  const hints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  return { name: core.name, moduleId: "core", core, input: { open, scoped }, listed: { open: listedTool(core, open, hints), scoped: listedTool(core, scoped, hints) } };
}

function toolEntry(moduleId: ModuleId | "core", tool: McpTool): CatalogEntry {
  const key = tool.access === "read" ? {} : { idempotencyKey: tool.idempotencyKey === "required" ? idempotencyKeySchema : idempotencyKeySchema.optional() };
  const open = z.strictObject({ householdId: HOUSEHOLD_ID, ...tool.input.shape, ...key });
  const scoped = z.strictObject({ householdId: SCOPED_HOUSEHOLD_ID, ...tool.input.shape, ...key });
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
 * Monta el catálogo con las herramientas del núcleo y las de los módulos NO retirados en la
 * instancia. Lanza si alguna no cumple las reglas de `validateMcpTools`.
 */
export function createMcpCatalog(deps: McpDeps, moduleTools: ReadonlyArray<{ moduleId: ModuleId; tools: readonly McpTool[] }>): McpCatalog {
  const problems = moduleTools.flatMap(({ moduleId, tools }) => {
    const descriptor = deps.descriptors.find((item) => item.id === moduleId);
    return descriptor ? validateMcpTools(descriptor, tools) : [`${moduleId}: herramientas de un módulo desconocido`];
  });
  if (problems.length > 0) throw new Error(`Herramientas MCP no válidas:\n- ${problems.join("\n- ")}`);

  const entries: CatalogEntry[] = [
    ...coreTools.map(coreEntry),
    ...[...reminderTools, ...calendarTools, ...costTools, ...searchTools].map((tool) => toolEntry("core", tool)),
    ...contactTools.map((tool) => toolEntry("core", tool)),
    ...moduleTools.filter(({ moduleId }) => !deps.disabledModules.includes(moduleId)).flatMap(({ moduleId, tools }) => tools.map((tool) => toolEntry(moduleId, tool))),
  ];
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  async function execute(entry: CatalogEntry, args: unknown, call: McpCall): Promise<McpToolResult> {
    const { actor } = call;
    const scope = actor.apiKey?.householdId ?? null;
    let locale = pickLocale({ acceptLanguage: call.acceptLanguage, fallback: deps.defaultLocale });
    const fail = (code: string, message: string, data?: Record<string, unknown>) => {
      outcome = code;
      return textResult({ error: { code, message, ...(data ? { data } : {}) } }, true);
    };
    const startedAt = performance.now();
    let outcome = "ok";
    try {
      // Lo primero, y por lo que HACE la herramienta: hay escrituras cuyo permiso acaba en `.read`.
      if (isReadOnlyActor(actor) && !onlyReads(entry)) throw apiKeyReadOnly();
      const parsed = (scope === null ? entry.input.open : entry.input.scoped).safeParse(args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message }));
        return fail("VALIDATION_ERROR", deps.translator(locale)("errors.VALIDATION_ERROR"), { issues });
      }
      const { householdId: requested, idempotencyKey, ...input } = parsed.data as { householdId?: string; idempotencyKey?: string };
      const now = deps.now();
      const load = (householdId: string) => deps.loadHouseholdContext(actor, householdId, now);

      let household: LoadedHouseholdContext | null = null;
      if (entry.tool || entry.core?.household) {
        // Con la clave limitada, pedir OTRO hogar es el mismo «no encontrado» que uno ajeno.
        household = await load(requested ?? (scope as string));
        locale = pickLocale({ acceptLanguage: call.acceptLanguage, fallback: household.ctx.household.locale });
        if (entry.moduleId !== "core" && !household.source.modules.some((row) => row.moduleId === entry.moduleId && row.enabled)) {
          throw new PolicyError("MODULE_DISABLED", "Módulo inactivo en ese hogar", { module: entry.moduleId });
        }
        const permission = entry.tool?.permission ?? entry.core?.permission;
        const denial = permission ? household.ctx.denial(permission) : null;
        if (denial === "archived") throw new PolicyError("HOUSEHOLD_NOT_WRITABLE", "El hogar está archivado");
        if (denial === "readOnly") throw apiKeyReadOnly();
        if (denial !== null) throw new ForbiddenError("Sin permiso", { permission });
      }
      const t = deps.translator(locale);

      if (entry.core) return textResult(await entry.core.run({ actor, t, descriptors: deps.descriptors, disabledModules: deps.disabledModules, load }, household));

      const { tool } = entry;
      const { ctx } = household as LoadedHouseholdContext;
      if (!tool || !actor.userId) throw new Error(`Herramienta sin manejador: ${entry.name}`);
      const { userId } = actor;
      const run = () =>
        tool.handler(ctx, input as never, {
          t,
          signal: call.signal,
          clientId: (suffix = "") => (idempotencyKey === undefined ? undefined : deterministicId([ctx.householdId, userId, tool.name, idempotencyKey, String(suffix)])),
        });
      const route = `mcp.${tool.name}`;
      const output =
        tool.access === "read" || idempotencyKey === undefined
          ? await run()
          : (await runIdempotent({ db: ctx.db, actorUserId: userId, route, key: idempotencyKey, fingerprint: await requestFingerprint(route, input), successStatus: 200, now: deps.now }, run)).output;
      return textResult(withReadableMoney(output ?? null, ctx.household.currency, locale));
    } catch (error) {
      const t = deps.translator(locale);
      if (isDomainError(error)) return fail(error.code, domainErrorMessage(t, error.code, entry.moduleId), error.data);
      deps.logger.error({ requestId: call.requestId, tool: entry.name, err: error }, "error no controlado en una herramienta MCP");
      return fail("INTERNAL_ERROR", t("errors.unknown"));
    } finally {
      // Nunca los argumentos ni la respuesta: llevan importes y nombres.
      deps.logger.info({ tool: entry.name, outcome, ms: Math.round(performance.now() - startedAt) }, "herramienta MCP");
    }
  }

  return {
    names: entries.map((entry) => entry.name),
    async list(actor) {
      const scope = actor.apiKey?.householdId ?? null;
      const offered = isReadOnlyActor(actor) ? entries.filter(onlyReads) : entries;
      if (scope === null) return offered.map((entry) => entry.listed.open);
      const { ctx } = await deps.loadHouseholdContext(actor, scope, deps.now());
      return offered.filter((entry) => entry.moduleId === "core" || ctx.canAccessModule(entry.moduleId)).map((entry) => entry.listed.scoped);
    },
    async call(name, args, call) {
      const entry = byName.get(name);
      return entry ? execute(entry, args, call) : null;
    },
  };
}
