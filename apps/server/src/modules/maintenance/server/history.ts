import { sql, type Expression, type SqlBool } from "kysely";
import type { PageQuery } from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import { isPlainDate } from "@fogarr/core/lib/dates";
import type { HistoryEntry } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdContext } from "@/core/kernel";
import { interventionQuery, toInterventions } from "./intervention-records";
import { issuesById, type HistoryScope } from "./issue-records";

// Historial mezclado de trabajos e incidencias (RF-MAN-40 y RF-MAN-44), de lo último a lo más
// antiguo. Un solo orden para las dos tablas: día, instante en que se apuntó, tipo e `id`. El cursor
// lleva esa clave entera y no solo un `id`: la página siguiente empieza donde debe aunque
// entretanto se haya borrado la última fila vista.

/** A igual día e instante (resolver con un trabajo), el trabajo antes que la incidencia. */
const RANK = { INTERVENTION: 1, ISSUE: 0 } as const;

interface Key {
  type: keyof typeof RANK;
  id: string;
  date: string;
  createdAt: Date;
}

const encode = (key: Key) => [key.date, key.createdAt.getTime(), RANK[key.type], key.id].join("~");

/** `null`: no es un cursor de esta lista. */
function decode(cursor: string): Key | null {
  const match = /^([1-9]\d{3}-\d{2}-\d{2})~(\d{1,14})~([01])~(.{1,64})$/s.exec(cursor);
  if (!match || !isPlainDate(match[1] as string)) return null;
  return { date: match[1] as string, createdAt: new Date(Number(match[2])), type: match[3] === "1" ? "INTERVENTION" : "ISSUE", id: match[4] as string };
}

/** «Después de» el cursor en el orden de la lista, que va entero de mayor a menor. */
const after = (key: Key, type: Key["type"], columns: { date: Expression<unknown>; createdAt: Expression<unknown>; id: Expression<unknown> }) =>
  sql<SqlBool>`(${columns.date}, ${columns.createdAt}, ${RANK[type]}::int, ${columns.id}) < (${key.date}::date, ${key.createdAt.toISOString()}::timestamptz, ${RANK[key.type]}::int, ${key.id}::text)`;

const byKey = (a: Key, b: Key) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : b.createdAt.getTime() - a.createdAt.getTime() || RANK[b.type] - RANK[a.type]);

/** Una página. Quien llama ya ha comprobado `maintenance.intervention.read` y que el elemento o el contacto existe. */
export async function historyPage(ctx: HouseholdContext, scope: HistoryScope, query: PageQuery): Promise<{ items: HistoryEntry[]; nextCursor: string | null }> {
  const cursor = query.cursor === undefined ? undefined : decode(query.cursor);
  if (cursor === null) return { items: [], nextCursor: null };
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const [column, value] = "assetId" in scope ? (["assetId", scope.assetId] as const) : (["contactId", scope.contactId] as const);

  let interventions = ctx.db.selectFrom("maintenance_intervention").select(["id", "createdAt", "performedOn as date"]).where(column, "=", value);
  if (cursor) interventions = interventions.where((eb) => after(cursor, "INTERVENTION", { date: eb.ref("performedOn"), createdAt: eb.ref("createdAt"), id: eb.ref("id") }));
  // El día de una incidencia es el de su alta en la zona horaria del hogar.
  const reportedOn = (createdAt: Expression<Date>) => sql<string>`(${createdAt} at time zone ${ctx.household.timezone}::text)::date`;
  let issues = ctx.db.selectFrom("maintenance_issue").select((eb) => ["id", "createdAt", reportedOn(eb.ref("createdAt")).as("date")]).where(column, "=", value);
  if (cursor) issues = issues.where((eb) => after(cursor, "ISSUE", { date: reportedOn(eb.ref("createdAt")), createdAt: eb.ref("createdAt"), id: eb.ref("id") }));

  const [workKeys, issueKeys] = await Promise.all([
    interventions.orderBy("date", "desc").orderBy("createdAt", "desc").orderBy("id", "desc").limit(limit + 1).execute(),
    ctx.can("maintenance.issue.read") ? issues.orderBy("date", "desc").orderBy("createdAt", "desc").orderBy("id", "desc").limit(limit + 1).execute() : [],
  ]);
  // Cada lista viene ya en orden, y el `id` solo desempata dentro de una: `sort` es estable.
  const keys = [...workKeys.map((row): Key => ({ ...row, type: "INTERVENTION" })), ...issueKeys.map((row): Key => ({ ...row, type: "ISSUE" }))].sort(byKey);
  const page = keys.slice(0, limit);
  const last = page.at(-1);

  const workIds = page.filter((key) => key.type === "INTERVENTION").map((key) => key.id);
  const works = new Map((workIds.length > 0 ? await toInterventions(ctx, await interventionQuery(ctx.db).where("id", "in", workIds).execute()) : []).map((item) => [item.id, item]));
  const reported = new Map((await issuesById(ctx, page.filter((key) => key.type === "ISSUE").map((key) => key.id))).map((item) => [item.id, item]));
  const items = page.flatMap(({ type, id, date }): HistoryEntry[] => {
    const intervention = type === "INTERVENTION" ? works.get(id) : undefined;
    const issue = type === "ISSUE" ? reported.get(id) : undefined;
    return intervention || issue ? [{ type, date, intervention: intervention ?? null, issue: issue ?? null }] : [];
  });
  return { items, nextCursor: keys.length > limit && last ? encode(last) : null };
}
