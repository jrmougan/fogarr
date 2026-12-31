import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ForbiddenError, isDomainError, PolicyError, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import type { Locale } from "@fogarr/core/i18n";
import { unstorableText } from "@/core/db";
import type { LoadedHouseholdContext } from "@/core/households";
import { domainErrorMessage } from "@/core/http";
import { pickLocale, type Translate, type TranslatorFactory } from "@/core/i18n";
import { isReadOnlyActor, type Actor } from "@/core/kernel";
import { apiKeyReadOnly } from "@/core/permissions";
import type { CoreToolCall } from "./core-tools";

// Guardas comunes de herramientas, recursos y *prompts* (docs/spec/01-nucleo.md, RF-NUC-144 y 146).
// Es el equivalente, para MCP, de la cadena de guardas de `@/core/http`, en el mismo orden:
//
//   entrada → contexto de hogar (404) → módulo activo → permiso → ejecutar → traducción de errores

export interface McpDeps {
  loadHouseholdContext(actor: Actor, householdId: string, now: Date): Promise<LoadedHouseholdContext>;
  translator: TranslatorFactory;
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly ModuleId[];
  defaultLocale: Locale;
  now(): Date;
  logger: { info(payload: object, message: string): void; error(payload: object, message: string): void };
}

export interface McpCall {
  actor: Actor;
  requestId?: string;
  acceptLanguage: string | null;
  signal: AbortSignal;
}

/** Entrada completa; `scoped`, con `householdId` opcional (clave limitada a un hogar). */
export interface McpInput {
  open: z.ZodObject;
  scoped: z.ZodObject;
}

const householdIdSchema = z.string().min(1).max(64);
const HOUSEHOLD_ID = householdIdSchema.describe("Id del hogar (core_list_households).");
const SCOPED_HOUSEHOLD_ID = householdIdSchema.optional().describe("Id del hogar. Se puede omitir: esta clave está limitada a uno.");

export const withHouseholdId = (shape: z.ZodRawShape): McpInput => ({
  open: z.strictObject({ householdId: HOUSEHOLD_ID, ...shape }),
  scoped: z.strictObject({ householdId: SCOPED_HOUSEHOLD_ID, ...shape }),
});

/** Qué se ejecuta. */
export interface McpTarget {
  kind: "tool" | "resource" | "prompt";
  name: string;
  moduleId: ModuleId | "core";
  /** Es de un hogar: se carga su contexto antes de ejecutar. */
  household: boolean;
  permission?: string | undefined;
  /** `false`: una clave de solo lectura no puede ejecutarlo (RF-NUC-141). */
  onlyReads: boolean;
  input: McpInput;
}

export interface McpGuarded {
  household: LoadedHouseholdContext | null;
  /** Entrada validada, sin `householdId`. */
  input: Record<string, unknown>;
  t: Translate;
  locale: Locale;
  /** Lo que necesitan las funciones del núcleo que no son de un hogar. */
  coreCall: CoreToolCall;
}

export interface McpFailure {
  code: string;
  message: string;
  data?: Record<string, unknown>;
}
export type McpOutcome<T> = { ok: true; value: T } | { ok: false; error: McpFailure };

export type GuardedRun = <T>(target: McpTarget, args: unknown, call: McpCall, body: (guarded: McpGuarded) => Promise<T>) => Promise<McpOutcome<T>>;

const LOG_LABELS = {
  tool: { done: "herramienta MCP", failed: "error no controlado en una herramienta MCP" },
  resource: { done: "recurso MCP", failed: "error no controlado en un recurso MCP" },
  prompt: { done: "prompt MCP", failed: "error no controlado en un prompt MCP" },
} as const;

/** Código de un fallo que no es de dominio: se registra entero y no se cuenta fuera. */
const INTERNAL_ERROR = "INTERNAL_ERROR";

export function createGuardedRun(deps: McpDeps): GuardedRun {
  return async (target, args, call, body) => {
    const { actor } = call;
    const scope = actor.apiKey?.householdId ?? null;
    const label = LOG_LABELS[target.kind];
    let locale = pickLocale({ acceptLanguage: call.acceptLanguage, fallback: deps.defaultLocale });
    const fail = (code: string, message: string, data?: Record<string, unknown>) => {
      outcome = code;
      return { ok: false as const, error: { code, message, ...(data ? { data } : {}) } };
    };
    const startedAt = performance.now();
    let outcome = "ok";
    try {
      // Lo primero, y por lo que HACE la herramienta: hay escrituras cuyo permiso acaba en `.read`.
      if (isReadOnlyActor(actor) && !target.onlyReads) throw apiKeyReadOnly();
      const parsed = (scope === null ? target.input.open : target.input.scoped).safeParse(args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message }));
        return fail("VALIDATION_ERROR", deps.translator(locale)("errors.VALIDATION_ERROR"), { issues });
      }
      const { householdId: requested, ...input } = parsed.data as { householdId?: string } & Record<string, unknown>;
      const now = deps.now();
      const load = (householdId: string) => deps.loadHouseholdContext(actor, householdId, now);

      let household: LoadedHouseholdContext | null = null;
      if (target.household) {
        // Con la clave limitada, pedir OTRO hogar es el mismo «no encontrado» que uno ajeno.
        household = await load(requested ?? (scope as string));
        locale = pickLocale({ acceptLanguage: call.acceptLanguage, fallback: household.ctx.household.locale });
        if (target.moduleId !== "core" && !household.source.modules.some((row) => row.moduleId === target.moduleId && row.enabled)) {
          throw new PolicyError("MODULE_DISABLED", "Módulo inactivo en ese hogar", { module: target.moduleId });
        }
        const denial = target.permission ? household.ctx.denial(target.permission) : null;
        if (denial === "archived") throw new PolicyError("HOUSEHOLD_NOT_WRITABLE", "El hogar está archivado");
        if (denial === "readOnly") throw apiKeyReadOnly();
        if (denial !== null) throw new ForbiddenError("Sin permiso", { permission: target.permission });
      }
      const t = deps.translator(locale);
      const coreCall = { actor, t, descriptors: deps.descriptors, disabledModules: deps.disabledModules, load };
      return { ok: true, value: await body({ household, input, t, locale, coreCall }) };
    } catch (failure) {
      const error = unstorableText(failure) ?? failure;
      const t = deps.translator(locale);
      if (isDomainError(error)) {
        // Una herramienta puede decir con cuál seguir (`data.instead`): entonces ese es el mensaje, y no el de la web.
        const instead = error.data?.["instead"];
        return fail(error.code, typeof instead === "string" ? instead : domainErrorMessage(t, error.code, target.moduleId), error.data);
      }
      deps.logger.error({ requestId: call.requestId, [target.kind]: target.name, err: error }, label.failed);
      return fail(INTERNAL_ERROR, t("errors.unknown"));
    } finally {
      // Nunca los argumentos ni la respuesta: llevan importes y nombres.
      deps.logger.info({ [target.kind]: target.name, outcome, ms: Math.round(performance.now() - startedAt) }, label.done);
    }
  };
}

/**
 * Qué módulos se ofrecen a esta clave en las listas: todos si vale para varios hogares; si está
 * limitada a uno, los activos y accesibles en él. Lanza si la persona ya no es miembro de ese hogar.
 * `usable` mira además el permiso en ese hogar.
 */
export async function moduleFilter(deps: McpDeps, actor: Actor): Promise<{ scoped: boolean; accessible(moduleId: ModuleId | "core"): boolean; usable(moduleId: ModuleId, permission: string): boolean }> {
  const scope = actor.apiKey?.householdId ?? null;
  if (scope === null) return { scoped: false, accessible: () => true, usable: () => true };
  const { ctx } = await deps.loadHouseholdContext(actor, scope, deps.now());
  return {
    scoped: true,
    accessible: (moduleId) => moduleId === "core" || ctx.canAccessModule(moduleId),
    usable: (moduleId, permission) => ctx.canAccessModule(moduleId) && ctx.can(permission),
  };
}

/** Código JSON-RPC que la especificación de MCP reserva a un recurso que no existe. */
const RESOURCE_NOT_FOUND = -32002;

/**
 * Un fallo como error del protocolo: los recursos y los *prompts* no tienen el `isError` de las
 * herramientas. El código de dominio va en `data.code`; uno inesperado sale sin ningún detalle.
 */
export function protocolError(kind: "resource" | "prompt", { code, message, data }: McpFailure): McpError {
  if (code === INTERNAL_ERROR) return new McpError(ErrorCode.InternalError, "Internal error");
  const error = new McpError(kind === "resource" && code === "NOT_FOUND" ? RESOURCE_NOT_FOUND : ErrorCode.InvalidParams, message, { ...data, code });
  // El SDK antepone «MCP error -32602:» al construirlo, y el cliente otra vez al recibirlo.
  error.message = message;
  return error;
}
