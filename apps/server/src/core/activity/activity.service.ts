import type { ActivityEntry, ActivityListInput, Page } from "@fogarr/core/contract";
import { isModuleId, type ModuleId } from "@fogarr/core/kernel";
import { instantFromDb, keysetPage, toPage } from "@/core/db";
import { deletedReadableDocumentIds, unreadableEntities, whereDocumentActivityVisible } from "@/core/document-access";
import type { HouseholdContext } from "@/core/kernel";
import { textParamsOf } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import type { ActivityChanges } from "@/core/events";
import { loadActivityVisibility, whereActivityVisible } from "./visibility";

// Lectura del registro de actividad (docs/spec/01-nucleo.md, apartado 3.12). La tabla solo
// se lee aquí y solo se escribe desde el bus de eventos; no hay ninguna función que edite o
// borre entradas. Todo va por el cliente acotado: una entrada de otro hogar no existe.

export interface ListActivityOptions {
  /** Traduce una clave i18n al idioma del lector (el servidor compone el resumen). */
  translate: (key: string, params?: Record<string, string | number>) => string;
  /** Módulos cuyo acceso para este miembro es `NONE` (`core_member_module_access`): su actividad no se le enseña. */
  hiddenModules: readonly ModuleId[];
}

const COLUMNS = ["id", "actorMemberId", "actorKind", "event", "refModule", "refType", "refId", "summaryKey", "summaryParams", "changes", "createdAt"] as const;

/** Propietario de un evento: su primer segmento (`expenses.expense.created` → `expenses`). */
const ownerOf = (event: string) => event.slice(0, event.indexOf("."));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lo guardado en `summaryParams` (`SummaryParam` por clave), leído sin fiarse de su forma. */
function paramsOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function memberIdsOf(params: Record<string, unknown>): string[] {
  return Object.values(params).flatMap((param) => (isRecord(param) && typeof param["member"] === "string" ? [param["member"]] : []));
}

/**
 * Cronología del hogar, de lo más reciente a lo más antiguo, paginada por cursor
 * (`contract.core.activity.list`). El resumen sale ya traducido al idioma del lector. No se
 * enseñan las entradas de un módulo al que el miembro no tiene acceso (`NONE`); las de un
 * módulo desactivado en el hogar SÍ se siguen viendo (RF-NUC-58). Tampoco, las de una entidad
 * que hoy no ve, como una lista que pasó a privada (`./visibility`), ni las de un documento que
 * no puede leer (`@/core/document-access`).
 */
export async function listActivity(ctx: HouseholdContext, input: ActivityListInput, options: ListActivityOptions): Promise<Page<ActivityEntry>> {
  requirePermission(ctx, "core.activity.read");
  const rules = await loadActivityVisibility();
  // Lo de un documento, solo para quien puede leerlo; de uno ya borrado, para quien podría leer
  // hoy uno de su tipo y su entidad de origen (RF-NUC-167; decisión 3 de la propuesta).
  const deletedDocuments = await deletedReadableDocumentIds(ctx.db, ctx);
  let query = ctx.db
    .selectFrom("core_activity")
    .select(COLUMNS)
    .where((eb) => whereActivityVisible(eb, rules, ctx.member.id))
    .where((eb) => whereDocumentActivityVisible(eb, ctx.db, ctx, deletedDocuments));
  if (input.module !== undefined) query = query.where("event", "like", `${input.module}.%`);
  if (input.member !== undefined) query = query.where("actorMemberId", "=", input.member);
  if (input.refModule !== undefined) query = query.where("refModule", "=", input.refModule);
  if (input.refType !== undefined) query = query.where("refType", "=", input.refType);
  if (input.refId !== undefined) query = query.where("refId", "=", input.refId);
  // Lo de una entidad con permiso de lectura propio (un contrato), también si lo anotó el núcleo
  // (marcar su recordatorio deja su título), solo para quien lo tiene.
  for (const { moduleId, entityType } of unreadableEntities(ctx)) {
    query = query.where((eb) => eb.or([eb("refModule", "is", null), eb("refModule", "<>", moduleId), eb("refType", "is", null), eb("refType", "<>", entityType)]));
  }
  for (const hidden of options.hiddenModules) {
    query = query
      .where("event", "not like", `${hidden}.%`)
      .where((eb) => eb.or([eb("refModule", "is", null), eb("refModule", "<>", hidden)]));
  }
  const rows = await keysetPage(query, {
    table: "core_activity",
    orderBy: [
      { column: "createdAt", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();

  // Nombres ACTUALES de los miembros que aparecen (como actor o en el resumen), de una vez.
  const memberIds = new Set<string>();
  for (const row of rows) {
    if (row.actorMemberId) memberIds.add(row.actorMemberId);
    for (const id of memberIdsOf(paramsOf(row.summaryParams))) memberIds.add(id);
  }
  const members =
    memberIds.size === 0
      ? []
      : await ctx.db.selectFrom("core_member").select(["id", "displayName"]).where("id", "in", [...memberIds]).execute();
  const names = new Map(members.map((member) => [member.id, member.displayName]));
  const { translate } = options;

  const resolve = (param: unknown): string | number => {
    if (typeof param === "string" || typeof param === "number") return param;
    if (!isRecord(param)) return "";
    if (typeof param["i18n"] === "string") return translate(param["i18n"], textParamsOf(param["params"]));
    if (typeof param["member"] === "string") return names.get(param["member"]) ?? translate("core.member.former");
    return "";
  };

  return toPage(rows, input, (row): ActivityEntry => {
    const params = Object.fromEntries(Object.entries(paramsOf(row.summaryParams)).map(([key, value]) => [key, resolve(value)]));
    const summary = translate(row.summaryKey, params);
    const owner = ownerOf(row.event);
    const actorName = row.actorMemberId ? names.get(row.actorMemberId) : undefined;
    return {
      id: row.id,
      event: row.event,
      module: owner === "core" || isModuleId(owner) ? owner : "core",
      actorKind: row.actorKind,
      actor: row.actorMemberId && actorName !== undefined ? { memberId: row.actorMemberId, displayName: actorName } : null,
      // Un evento sin texto (un módulo que aún no lo ha escrito) no enseña la clave cruda.
      summary: summary === row.summaryKey ? translate("core.activity.fallback") : summary,
      ref: row.refModule && row.refType && row.refId ? { moduleId: row.refModule, entityType: row.refType, entityId: row.refId } : null,
      changes: isRecord(row.changes) ? (row.changes as ActivityChanges) : null,
      createdAt: instantFromDb(row.createdAt),
    };
  });
}
