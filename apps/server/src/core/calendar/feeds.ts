import type { CalendarEntry, CalendarFeed, CalendarFeedCreated, CalendarFeedCreateInput, CalendarFeedListOutput, CalendarFeedRevokeOutput } from "@fogarr/core/contract";
import {
  CALENDAR_FEED_FUTURE_DAYS,
  CALENDAR_FEED_MAX_PER_MEMBER,
  CALENDAR_FEED_PAST_DAYS,
  CALENDAR_SOURCES,
  ForbiddenError,
  NotFoundError,
  PolicyError,
  RateLimitedError,
  type CalendarSource,
} from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { formatMoney } from "@fogarr/core/lib/money";
import { instantFromDb, jsonb, type TenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
// Directo a `context` y no a `@/core/households`: `members.service` (que está en ese índice)
// importa este fichero para borrar los feeds en la baja, y así no hay ciclo entre los dos.
import { isWebSession, type HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { CALENDAR_FEED_DOWNLOAD_RULE, CALENDAR_FEED_FAILURE_RULE, clientKey, consumeRateLimit } from "@/core/rate-limit";
import { listAgenda } from "./agenda";
import { calendarConfig } from "./config";
import { renderIcs, type IcsEvent } from "./ics";
import { feedTokenLookup, generateFeedToken } from "./token";

// Feeds ICS de la agenda (docs/spec/01-nucleo.md, RF-NUC-105; decisiones en
// docs/cambios/2026-12-20-agenda-del-hogar.md). Un feed es de UN miembro en UN hogar: la lista,
// el alta y la revocación usan el cliente acotado y solo ven los del propio miembro. La
// descarga es pública (el token es la credencial) y se resuelve con los permisos y módulos del
// momento de cada descarga. El token nunca se guarda, se registra ni se devuelve dos veces.

/** `lastAccessedAt` se anota como mucho una vez por hora: no hay una escritura por descarga. */
const LAST_ACCESS_THROTTLE_MS = 60 * 60_000;
/** Duración de un elemento con hora de inicio y sin hora de fin. */
const DEFAULT_EVENT_MS = 30 * 60_000;

export interface FeedDownload {
  /**
   * `text/calendar`, SIN `charset`: el contrato valida el tipo exacto (`mime(["text/calendar"])`)
   * y un parámetro haría fallar la respuesta. RFC 5545 ya fija UTF-8 como juego por defecto.
   */
  file: File;
}

/** Lo que guarda `filters` (jsonb). Se lee a la defensiva: lo que no encaje se ignora. */
interface FeedFilters {
  modules: CalendarSource[] | null;
  onlyMine: boolean;
  includeAmounts: boolean;
}

function parseFilters(value: unknown): FeedFilters {
  const raw = (value !== null && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const modules = Array.isArray(raw["modules"])
    ? raw["modules"].filter((item): item is CalendarSource => typeof item === "string" && (CALENDAR_SOURCES as readonly string[]).includes(item))
    : null;
  return {
    // Una lista que se quedara vacía (fuentes que ya no existen) no se convierte en «todas».
    modules,
    onlyMine: raw["onlyMine"] === true,
    includeAmounts: raw["includeAmounts"] === true,
  };
}

interface FeedRow {
  id: string;
  name: string;
  tokenPrefix: string;
  filters: unknown;
  createdAt: Date;
  lastAccessedAt: Date | null;
}

const FEED_COLUMNS = ["id", "name", "tokenPrefix", "filters", "createdAt", "lastAccessedAt"] as const;

function toFeed(row: FeedRow): CalendarFeed {
  const filters = parseFilters(row.filters);
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    modules: filters.modules,
    onlyMine: filters.onlyMine,
    includeAmounts: filters.includeAmounts,
    createdAt: instantFromDb(row.createdAt) as string,
    lastAccessedAt: instantFromDb(row.lastAccessedAt),
  };
}

/** Mis feeds sin revocar en este hogar, el más reciente primero. Nunca el token ni su hash. */
export async function listCalendarFeeds(ctx: HouseholdContext): Promise<CalendarFeedListOutput> {
  requirePermission(ctx, "core.calendar.read");
  const rows = await ctx.db
    .selectFrom("core_calendar_feed")
    .select(FEED_COLUMNS)
    .where("memberId", "=", ctx.member.id)
    .where("revokedAt", "is", null)
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .execute();
  return { items: rows.map(toFeed) };
}

/**
 * Crea un feed y devuelve su URL, la única vez que se ve. Exige sesión web: un feed es una
 * credencial nueva y ni una clave de API ni un dispositivo pueden crearlas (decisión 2). El
 * máximo de feeds vivos se comprueba con un bloqueo por miembro: dos altas simultáneas en el
 * último hueco dejan pasar a una.
 */
export async function createCalendarFeed(ctx: HouseholdContext, input: CalendarFeedCreateInput): Promise<CalendarFeedCreated> {
  requirePermission(ctx, "core.calendar.read");
  if (!isWebSession(ctx.actor)) throw new ForbiddenError("Crear un calendario suscrito exige una sesión web");
  const token = generateFeedToken();
  const filters = {
    ...(input.modules ? { modules: [...new Set(input.modules)] } : {}),
    ...(input.onlyMine ? { onlyMine: true } : {}),
    ...(input.includeAmounts ? { includeAmounts: true } : {}),
  };
  const row: FeedRow = { id: createId(), name: input.name, tokenPrefix: token.prefix, filters, createdAt: ctx.now, lastAccessedAt: null };
  await ctx.db.transaction(async (tx) => {
    await tx.lockKey(`core.calendarFeed:${ctx.member.id}`);
    const alive = await tx.selectFrom("core_calendar_feed").select("id").where("memberId", "=", ctx.member.id).where("revokedAt", "is", null).execute();
    if (alive.length >= CALENDAR_FEED_MAX_PER_MEMBER) {
      throw new PolicyError("CALENDAR_FEED_LIMIT", "Has llegado al máximo de calendarios suscritos", { max: CALENDAR_FEED_MAX_PER_MEMBER });
    }
    await tx
      .insertInto("core_calendar_feed")
      .values({
        id: row.id,
        memberId: ctx.member.id,
        tokenHash: token.hash,
        tokenPrefix: token.prefix,
        name: row.name,
        filters: jsonb(filters),
        createdAt: ctx.now,
      })
      .execute();
  });
  return { feed: toFeed(row), url: `${calendarConfig().publicUrl}/api/v1/calendar/feed/${token.value}.ics` };
}

/**
 * Revoca un feed propio. El de otro miembro u hogar, o uno que no existe, responde 404. Uno YA
 * revocado también responde 404 (conservador): para la API ha dejado de existir, igual que en
 * la lista, y así revocar no confirma que un id revocado fue alguna vez de este miembro.
 */
export async function revokeCalendarFeed(ctx: HouseholdContext, feedId: string): Promise<CalendarFeedRevokeOutput> {
  requirePermission(ctx, "core.calendar.read");
  const revoked = await ctx.db
    .updateTable("core_calendar_feed")
    .set({ revokedAt: ctx.now })
    .where("id", "=", feedId)
    .where("memberId", "=", ctx.member.id)
    .where("revokedAt", "is", null)
    .returning("id")
    .executeTakeFirst();
  if (!revoked) throw new NotFoundError("Calendario no encontrado");
  return { id: revoked.id, revoked: true };
}

/** Efectos de una baja (RF-NUC-39): borra los feeds del miembro en ese hogar, en la transacción de la baja. */
export async function deleteMemberCalendarFeeds(tx: TenantDb, memberId: string): Promise<void> {
  await tx.deleteFrom("core_calendar_feed").where("memberId", "=", memberId).execute();
}

// ------------------------------------------------------------------ Descarga pública

/** Solo los permisos `…read`; cualquier otro se deniega como si el rol no llegara. */
export function readOnlyContext(ctx: HouseholdContext): HouseholdContext {
  const isRead = (permission: string) => permission.endsWith(".read");
  return {
    ...ctx,
    can: (permission) => isRead(permission) && ctx.can(permission),
    denial: (permission) => (isRead(permission) ? ctx.denial(permission) : "role"),
  };
}

/**
 * Anota un fallo de la IP y lanza el error que toca: 404 mientras no pase del límite; después,
 * 429 con `retryAfterSeconds`. Un token válido nunca se bloquea por los fallos de su red.
 */
async function failure(clientIp: string | null, now: Date): Promise<never> {
  const verdict = await consumeRateLimit(`calendar-feed-failure:${clientKey(clientIp)}`, CALENDAR_FEED_FAILURE_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
  throw new NotFoundError("Calendario no encontrado");
}

/**
 * Descarga pública: el token (`fgc_….ics`) es la credencial. Desconocido, revocado, de alguien
 * que ya no es miembro activo, de una cuenta desactivada o sin permiso para ver la agenda: el
 * mismo 404 (y cuenta como fallo de la IP). El contenido sale con los permisos y los módulos
 * del momento de la descarga, en el idioma y la zona del hogar, sin notas ni nombres de
 * miembros (decisión 4). Un hogar archivado sirve un calendario vacío válido (decisión 5).
 */
export async function downloadCalendarFeed(token: string, request: { clientIp: string | null; now: Date }): Promise<FeedDownload> {
  const { now } = request;
  const hash = feedTokenLookup(token);
  if (!hash) return failure(request.clientIp, now);

  // Sin contexto todavía: el feed se busca con el Kysely SIN acotar, solo por su hash (índice
  // único). A partir de aquí todo lo del hogar se lee con el `householdId` de esa fila.
  const root = getRootDb();
  const feed = await root
    .selectFrom("core_calendar_feed as f")
    .innerJoin("core_member as m", (join) => join.onRef("m.householdId", "=", "f.householdId").onRef("m.id", "=", "f.memberId"))
    .leftJoin("core_user as u", "u.id", "m.userId")
    .select(["f.id", "f.householdId", "f.memberId", "f.name", "f.filters", "f.revokedAt", "f.lastAccessedAt", "m.status as memberStatus", "m.userId", "u.disabledAt", "u.isGuest"])
    .where("f.tokenHash", "=", hash)
    .executeTakeFirst();
  if (!feed || feed.revokedAt !== null) return failure(request.clientIp, now);
  if (feed.memberStatus !== "ACTIVE" || feed.userId === null || feed.disabledAt !== null || feed.isGuest === true) return failure(request.clientIp, now);

  const config = calendarConfig();
  let ctx: HouseholdContext;
  try {
    // Actor sintético de SOLO LECTURA: el usuario dueño del feed. La pertenencia, el rol y los
    // accesos por módulo se leen ahora, no al crear el feed. No es una sesión web y el contexto
    // niega todo permiso que no sea de lectura: un proveedor de un módulo que llamase a un
    // servicio de escritura con él recibe 403, aunque la petición llegue sin sesión.
    const loaded = await config.loadHouseholdContext({ kind: "user", userId: feed.userId, deviceId: null, readOnly: true }, feed.householdId, now);
    ctx = readOnlyContext(loaded.ctx);
  } catch (error) {
    if (error instanceof NotFoundError) return failure(request.clientIp, now);
    throw error;
  }
  if (ctx.member.id !== feed.memberId || !ctx.can("core.calendar.read")) return failure(request.clientIp, now);

  const verdict = await consumeRateLimit(`calendar-feed:${feed.id}`, CALENDAR_FEED_DOWNLOAD_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiadas descargas de este calendario", { retryAfterSeconds: verdict.retryAfterSeconds });

  // Como mucho una escritura por hora: la condición está en el propio UPDATE.
  if (feed.lastAccessedAt === null || now.getTime() - feed.lastAccessedAt.getTime() >= LAST_ACCESS_THROTTLE_MS) {
    await ctx.db
      .updateTable("core_calendar_feed")
      .set({ lastAccessedAt: now })
      .where("id", "=", feed.id)
      .where((eb) => eb.or([eb("lastAccessedAt", "is", null), eb("lastAccessedAt", "<=", new Date(now.getTime() - LAST_ACCESS_THROTTLE_MS))]))
      .execute();
  }

  const filters = parseFilters(feed.filters);
  const household = ctx.household;
  const events: IcsEvent[] = [];
  // Hogar archivado: sus recordatorios están en pausa; el feed sigue siendo válido, pero vacío.
  if (household.status !== "ARCHIVED") {
    const today = todayIn(household.timezone, now);
    const translate = config.translator(household.locale);
    // Los proveedores que fallan o tardan no rompen el feed: sus elementos simplemente no están.
    const { items } = await listAgenda(
      ctx,
      {
        from: addToPlainDate(today, { days: -CALENDAR_FEED_PAST_DAYS }),
        to: addToPlainDate(today, { days: CALENDAR_FEED_FUTURE_DAYS }),
        modules: filters.modules ?? undefined,
        memberId: filters.onlyMine ? feed.memberId : undefined,
        includeOverdue: false,
        includeAmounts: filters.includeAmounts,
      },
      { translate },
    );
    for (const entry of items) {
      const event = toIcsEvent(entry, { publicUrl: config.publicUrl, locale: household.locale, includeAmounts: filters.includeAmounts });
      if (event) events.push(event);
    }
  }

  const body = renderIcs({ name: `${feed.name} · ${household.name}`, timezone: household.timezone, now, events });
  return { file: new File([body], "fogarr.ics", { type: "text/calendar" }) };
}

/**
 * Un elemento de la agenda como VEVENT. Solo título, fecha y enlace: nunca notas ni miembros.
 * - Día completo: `DTSTART;VALUE=DATE` y `DTEND` del día siguiente (exclusivo).
 * - Con hora: en UTC; sin `endsAt` (o con uno que no sea posterior), dura 30 minutos, para que
 *   el cliente lo pinte como una cita corta y no como un instante invisible.
 * - Importe: solo si el feed lo pidió, AL FINAL DEL TÍTULO («ITV · 45,00 €»), formateado en el
 *   idioma del hogar. En el título y no en DESCRIPTION porque los calendarios del móvil apenas
 *   enseñan la descripción y quien lo pide quiere verlo de un vistazo.
 * Un elemento con fechas que no se pueden interpretar se omite (no rompe el feed).
 */
export function toIcsEvent(entry: CalendarEntry, options: { publicUrl: string; locale: string; includeAmounts: boolean }): IcsEvent | null {
  let start: IcsEvent["start"];
  let end: IcsEvent["end"];
  if (entry.allDay || entry.startsAt === null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return null;
    start = { date: entry.date };
    end = { date: addToPlainDate(entry.date, { days: 1 }) };
  } else {
    const startsAt = new Date(entry.startsAt);
    if (Number.isNaN(startsAt.getTime())) return null;
    const endsAt = entry.endsAt === null ? null : new Date(entry.endsAt);
    start = { instant: startsAt };
    end = { instant: endsAt !== null && endsAt.getTime() > startsAt.getTime() ? endsAt : new Date(startsAt.getTime() + DEFAULT_EVENT_MS) };
  }
  let summary = entry.title;
  if (options.includeAmounts && entry.amount) {
    try {
      summary = `${summary} · ${formatMoney(entry.amount.cents, entry.amount.currency, options.locale)}`;
    } catch {
      // Importe o moneda que no se pueden formatear: el título sin importe.
    }
  }
  return {
    uid: `${entry.id}@fogarr`,
    summary,
    start,
    end,
    url: entry.path ? `${options.publicUrl}${entry.path.startsWith("/") ? "" : "/"}${entry.path}` : undefined,
  };
}
