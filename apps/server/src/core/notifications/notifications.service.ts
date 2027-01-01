import type { Kysely } from "kysely";
import type { Notification, NotificationListInput, NotificationMarkReadInput, NotificationMarkReadOutput, Page } from "@fogarr/core/contract";
import { MODULE_IDS, NotFoundError, isModuleId, type EntityRef, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { instantFromDb, jsonb, keysetPage, tenantDb, toPage, type DB, type TenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { entityReadersFrom, readableDocumentIds, unreadableEntities } from "@/core/document-access";
import { loadVisibilityRules, membersWhoSee, whereRefVisible, type VisibilityRule } from "@/core/entity-visibility";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission, requireWritingActor } from "@/core/permissions";
import { isMailActive } from "@/core/mail";
import { isChatActive, kickChatDelivery } from "./chat/state";
import { kickEmailDelivery } from "./email/state";
import { isPushActive, kickPushDelivery } from "./push/state";
import { admits, isAccountNotice, ownerOf, type OptionalChannel } from "./scope";

// Notificaciones, canal `IN_APP` (docs/spec/01-nucleo.md, apartado 3.10; 02-arquitectura-modular.md,
// apartado 6.5). Una notificación es una fila de `core_notification` por destinatario:
//
//  - SE ESCRIBE EN LA TRANSACCIÓN DE QUIEN AVISA (`notify(ctx, …, { tx })`): si la escritura se
//    deshace, el aviso no existe.
//  - SE GUARDAN CLAVES Y PARÁMETROS, no texto: el título y el cuerpo se traducen al servir la
//    bandeja, al idioma de la petición. Los nombres de persona no se guardan (`{ member }`).
//  - LA BANDEJA ES PROPIA: toda lectura y todo marcado filtran por el miembro que llama; la
//    notificación de otra persona responde 404, igual que una que no existe.
//  - NO SE AVISA DE LO QUE NO SE PUEDE VER: quien no tiene acceso al módulo del aviso no lo
//    recibe, y si lo pierde después deja de verlo.
//
// Canal `PUSH` (RF-NUC-91, `./push`): con `FOGARR_PUSH=expo`, la fila de un destinatario con
// algún dispositivo con avisos activados nace con `pushStatus = PENDING` y la entrega el
// trabajo `core.notifications.deliver`, nunca esta petición. Un tipo que solo va dentro de
// fogarr lo pide con `push: false`.
//
// Canal `EMAIL` (RF-NUC-92, `./email`): con `FOGARR_SMTP_URL`, `emailStatus = PENDING` y una espera
// por si se lee antes. Lo que cada persona ha apagado (RF-NUC-94, `./scope`) se decide aquí y se
// vuelve a mirar al entregar.

export class NotificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotificationError";
  }
}

/** Retención de la bandeja (RF-NUC-90): 90 días. */
export const NOTIFICATION_RETENTION_MS = 90 * 24 * 60 * 60_000;

/**
 * Valor de un parámetro del texto. Un miembro se guarda por su identificador (`{ member }`) y
 * se resuelve al leer con el nombre que tenga entonces (un miembro anonimizado deja de
 * aparecer con su nombre); un texto traducible, por su clave y, si los lleva, sus propios
 * parámetros (`{ i18n, params }`: el título de un recordatorio de un módulo). NUNCA tokens,
 * contraseñas, correos ni otros secretos: los parámetros se guardan y se sirven tal cual.
 */
export type NotificationParam = string | number | { i18n: string; params?: Record<string, string | number> } | { member: string };

export interface NotifyInput {
  /** `<ownerId>.<suceso>`, p. ej. `expenses.settlement.requested`. */
  type: string;
  /** Identificadores de miembro, o `"all"`: todos los miembros activos con cuenta salvo el autor. */
  recipients: readonly string[] | "all";
  titleKey: string;
  bodyKey: string;
  params?: Record<string, NotificationParam>;
  /** Entidad a la que lleva el aviso. */
  ref?: EntityRef;
  /** Con la misma clave y el mismo destinatario solo existe UNA notificación (RF-NUC-96). */
  dedupeKey?: string;
  /**
   * `false`: el aviso se queda dentro de fogarr y nunca sale por push, por correo ni por
   * chat, aunque el destinatario tenga por dónde recibirlo. Por defecto, `true`.
   */
  push?: boolean;
  /** `false`: nunca por correo. `push: false` lo implica: es «solo dentro de fogarr». Por defecto, `true`. */
  email?: boolean;
  /** No sale de fogarr (push, correo ni chat) antes de ese instante; en la bandeja está desde el principio. */
  deliverAfter?: Date;
}

/** Quién avisa, cuando no hay `HouseholdContext` (el canje de una invitación). */
export interface NotifySource {
  householdId: string;
  /** Cliente acotado al hogar, DENTRO de la transacción de la escritura. */
  db: TenantDb;
  /** Miembro autor de la acción: no recibe su propio aviso con `recipients: "all"`. */
  actorMemberId: string | null;
  now: Date;
  /**
   * La misma transacción, sin acotar. La pasa quien avisa con filas de la cuenta BLOQUEADAS: pedir otra
   * conexión con ellas retenidas puede dejar el `Pool` sin salida si las demás las están esperando.
   */
  rootDb?: Kysely<DB>;
}

export interface NotificationsConfig {
  descriptors?: readonly ModuleDescriptor[];
  /** Módulos retirados de la instancia (`FOGARR_DISABLED_MODULES`): no avisan. */
  disabledModules?: readonly ModuleId[];
  /** ¿Existe la clave en los mensajes de `es`? Sin ella no se comprueban las claves. */
  hasMessage?: (key: string) => boolean;
}

/** Lo que se espera a que se lea o se resuelva antes de enviarlo por correo. */
export const EMAIL_WAIT_MS = 15 * 60_000;

let config: Required<Pick<NotificationsConfig, "descriptors" | "disabledModules">> & Pick<NotificationsConfig, "hasMessage"> = {
  descriptors: [],
  disabledModules: [],
};

/** La llama `src/bootstrap.ts` una vez, con los descriptores del registro y los textos. */
export function configureNotifications(next: NotificationsConfig): void {
  config = {
    descriptors: next.descriptors ?? [],
    disabledModules: next.disabledModules ?? [],
    ...(next.hasMessage ? { hasMessage: next.hasMessage } : {}),
  };
}

export const notificationsConfig = () => config;

const TYPE_PATTERN = /^[a-z]+(\.[A-Za-z][A-Za-z0-9]*)+$/;
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
const MAX_TEXT_PARAM = 200;
const MAX_DEDUPE_KEY = 200;

/** Módulos de los que depende ver un aviso: el propietario del tipo y el de la entidad. */
export function modulesOf(type: string, refModule: string | null | undefined): ModuleId[] {
  const modules = new Set<ModuleId>();
  const owner = ownerOf(type);
  if (isModuleId(owner)) modules.add(owner);
  if (refModule && isModuleId(refModule)) modules.add(refModule);
  return [...modules];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `{ member }` o `{ i18n, params? }`, y nada más. */
function isReferenceParam(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { member, i18n, params, ...rest } = value;
  if (Object.keys(rest).length > 0) return false;
  if (typeof member === "string") return i18n === undefined && params === undefined;
  if (typeof i18n !== "string" || member !== undefined) return false;
  if (params === undefined) return true;
  return isRecord(params) && Object.values(params).every((item) => (typeof item === "number" ? Number.isFinite(item) : typeof item === "string" && item.length <= MAX_TEXT_PARAM));
}

function assertValid(input: NotifyInput): void {
  const owner = ownerOf(input.type);
  if (!TYPE_PATTERN.test(input.type) || (owner !== "core" && !isModuleId(owner))) {
    throw new NotificationError(`Tipo de notificación no válido: ${input.type}`);
  }
  for (const key of [input.titleKey, input.bodyKey]) {
    if (!KEY_PATTERN.test(key)) throw new NotificationError("El título y el cuerpo de una notificación son claves i18n, no texto");
    if (config.hasMessage && !config.hasMessage(key)) throw new NotificationError(`Clave i18n de notificación sin texto en «es»: ${key}`);
  }
  // Solo el nombre del parámetro llega al mensaje: su valor, nunca.
  for (const [name, value] of Object.entries<unknown>(input.params ?? {})) {
    const valid =
      typeof value === "number"
        ? Number.isFinite(value)
        : typeof value === "string"
          ? value.length <= MAX_TEXT_PARAM
          : isReferenceParam(value);
    if (!valid) throw new NotificationError(`Parámetro de notificación no válido: ${name}`);
  }
  if (input.dedupeKey !== undefined && (input.dedupeKey.length === 0 || input.dedupeKey.length > MAX_DEDUPE_KEY)) {
    throw new NotificationError("dedupeKey no válida");
  }
}

/**
 * Crea una notificación por destinatario desde un origen explícito. Solo para servicios del
 * núcleo que escriben sin contexto de hogar; el resto usa `notify(ctx, …)`.
 */
export async function notifyFrom(source: NotifySource, input: NotifyInput): Promise<void> {
  assertValid(input);
  const { db, now } = source;

  // Solo miembros ACTIVOS CON CUENTA de este hogar (RF-NUC-32): un identificador de otro
  // hogar, de un miembro sin cuenta o de alguien que ya salió no recibe nada.
  const members = await db.selectFrom("core_member").select(["id", "userId"]).where("status", "=", "ACTIVE").where("userId", "is not", null).execute();
  let recipients = members.map((member) => member.id);
  if (input.recipients === "all") {
    // El autor no recibe la notificación de su propia acción (RF-NUC-96).
    recipients = recipients.filter((id) => id !== source.actorMemberId);
  } else {
    const wanted = new Set(input.recipients);
    recipients = recipients.filter((id) => wanted.has(id));
  }

  const modules = modulesOf(input.type, input.ref?.moduleId);
  if (modules.length > 0 && recipients.length > 0) {
    // Un módulo desactivado en el hogar o retirado de la instancia no avisa a nadie (RF-NUC-58).
    if (modules.some((moduleId) => config.disabledModules.includes(moduleId))) return;
    const enabled = await db.selectFrom("core_household_module").select("moduleId").where("moduleId", "in", modules).where("enabled", "=", true).execute();
    if (enabled.length < modules.length) return;
    // Quien no tiene acceso al módulo (`NONE`) no recibe sus avisos (RF-NUC-36).
    const denied = await db
      .selectFrom("core_member_module_access")
      .select("memberId")
      .where("moduleId", "in", modules)
      .where("access", "=", "NONE")
      .execute();
    const excluded = new Set(denied.map((row) => row.memberId));
    recipients = recipients.filter((id) => !excluded.has(id));
  }
  // Ni quien no ve la entidad de la que se avisa (una lista privada), aunque esté asignado.
  recipients = await membersWhoSee(db, input.ref ?? null, recipients);
  if (recipients.length === 0) return;

  const channels = await channelsOf(source, input, members, recipients);
  const heldUntil = input.deliverAfter && input.deliverAfter > now ? input.deliverAfter : null;
  const emailNextAttemptAt = isAccountNotice(input.type) ? heldUntil : new Date(Math.max(now.getTime() + EMAIL_WAIT_MS, heldUntil?.getTime() ?? 0));

  // Sin duplicados (RF-NUC-96): el índice único parcial (hogar, destinatario, dedupeKey)
  // decide; dos llamadas simultáneas dejan una sola fila.
  const inserted = await db
    .insertInto("core_notification")
    .values(
      recipients.map((recipientMemberId) => ({
        id: createId(),
        recipientMemberId,
        type: input.type,
        titleKey: input.titleKey,
        bodyKey: input.bodyKey,
        params: jsonb(input.params ?? {}),
        refModule: input.ref?.moduleId ?? null,
        refType: input.ref?.entityType ?? null,
        refId: input.ref?.entityId ?? null,
        dedupeKey: input.dedupeKey ?? null,
        ...(channels.push.has(recipientMemberId) ? { pushStatus: "PENDING" as const, pushNextAttemptAt: heldUntil } : { pushStatus: "SKIPPED" as const, pushNextAttemptAt: null }),
        ...(channels.email.has(recipientMemberId) ? { emailStatus: "PENDING" as const, emailNextAttemptAt } : { emailStatus: "SKIPPED" as const, emailNextAttemptAt: null }),
        ...(channels.chat.has(recipientMemberId) ? { chatStatus: "PENDING" as const, chatNextAttemptAt: heldUntil } : { chatStatus: "SKIPPED" as const, chatNextAttemptAt: null }),
        createdAt: now,
      })),
    )
    .onConflict((conflict) => conflict.doNothing())
    .returning(["pushStatus", "emailStatus", "chatStatus"])
    .execute();
  // Un duplicado (`dedupeKey`) no se inserta y tampoco se vuelve a enviar.
  if (heldUntil !== null) return; // Lo recoge el trabajo de cada minuto cuando llegue su hora.
  if (inserted.some((row) => row.pushStatus === "PENDING")) kickPushDelivery();
  if (inserted.some((row) => row.chatStatus === "PENDING")) kickChatDelivery();
  if (emailNextAttemptAt === null && inserted.some((row) => row.emailStatus === "PENDING")) kickEmailDelivery();
}

/** Destinatarios a los que este aviso sale además por push, por correo y por chat: canal activo, medio al que enviarlo y sin haberlo apagado. */
async function channelsOf(
  source: NotifySource,
  input: NotifyInput,
  members: readonly { id: string; userId: string | null }[],
  recipients: readonly string[],
): Promise<Record<"push" | "email" | "chat", Set<string>>> {
  const none = { push: new Set<string>(), email: new Set<string>(), chat: new Set<string>() };
  const push = input.push !== false && isPushActive();
  const email = input.push !== false && input.email !== false && isMailActive();
  const chat = input.push !== false && isChatActive();
  if (!push && !email && !chat) return none;
  const wanted = new Set(recipients);
  const accounts = members.flatMap((member) => (member.userId !== null && wanted.has(member.id) ? [{ memberId: member.id, userId: member.userId }] : []));
  const preferences = await source.db
    .selectFrom("core_notification_preference")
    .select(["userId", "scope", "channel", "enabled"])
    .where("userId", "in", accounts.map((account) => account.userId))
    .execute();
  const willing = (channel: OptionalChannel) => accounts.filter(({ userId }) => admits(preferences.filter((row) => row.userId === userId), input.type, channel));
  const [forPush, forEmail, forChat] = [push ? willing("PUSH") : [], email ? willing("EMAIL") : [], chat ? willing("CHAT") : []];

  // Los dispositivos y las cuentas son del usuario (tablas globales): se leen sin acotar, fuera de
  // la transacción de quien avisa salvo que la dé (`source.rootDb`).
  const root = source.rootDb ?? getRootDb();
  const devices =
    forPush.length === 0
      ? []
      : await root
          .selectFrom("core_device")
          .select("userId")
          .distinct()
          .where("userId", "in", forPush.map((account) => account.userId))
          .where("revokedAt", "is", null)
          .where("pushToken", "is not", null)
          .execute();
  const mailboxes =
    forEmail.length === 0
      ? []
      : await root
          .selectFrom("core_user")
          .select("id")
          .where("id", "in", forEmail.map((account) => account.userId))
          .where("disabledAt", "is", null)
          .where("email", "is not", null)
          .execute();
  const chats =
    forChat.length === 0
      ? []
      : await root
          .selectFrom("core_user")
          .select("id")
          .where("id", "in", forChat.map((account) => account.userId))
          .where("disabledAt", "is", null)
          .where("chatProfile", "is not", null)
          .execute();
  const pick = (from: typeof accounts, userIds: Set<string>) => new Set(from.filter((account) => userIds.has(account.userId)).map((account) => account.memberId));
  return {
    push: pick(forPush, new Set(devices.map((device) => device.userId))),
    email: pick(forEmail, new Set(mailboxes.map((user) => user.id))),
    chat: pick(forChat, new Set(chats.map((user) => user.id))),
  };
}

/**
 * Lo que decía un aviso ya se ha resuelto: si aún esperaba para salir por push, por correo o por
 * chat, no sale. En la transacción de la escritura que lo resuelve y ANTES de crear otro aviso de
 * lo mismo. La bandeja no cambia.
 */
export async function cancelPendingDelivery(tx: TenantDb, { types, ref }: { types: readonly string[]; ref: EntityRef }): Promise<void> {
  const about = () => tx.updateTable("core_notification").where("type", "in", [...types]).where("refModule", "=", ref.moduleId).where("refType", "=", ref.entityType).where("refId", "=", ref.entityId);
  await about().set({ pushStatus: "SKIPPED", pushNextAttemptAt: null }).where("pushStatus", "=", "PENDING").execute();
  await about().set({ emailStatus: "SKIPPED", emailNextAttemptAt: null }).where("emailStatus", "=", "PENDING").execute();
  await about().set({ chatStatus: "SKIPPED", chatNextAttemptAt: null }).where("chatStatus", "=", "PENDING").execute();
}

/**
 * Avisa a miembros del hogar (02-arquitectura-modular.md, apartado 6.5). Se llama DENTRO de la
 * transacción de la escritura, pasando su cliente en `tx`:
 *
 *   await ctx.db.transaction(async (tx) => {
 *     await tx.insertInto("expenses_settlement").values(…).execute();
 *     await notify(ctx, { type: "expenses.settlement.requested", recipients: [memberId], … }, { tx });
 *   });
 *
 * Sin `tx` usa `ctx.db`: el aviso no es atómico con la escritura. `titleKey` y `bodyKey` son
 * claves i18n con texto en `es`; los parámetros nunca llevan secretos.
 */
export async function notify(ctx: HouseholdContext, input: NotifyInput, options: { tx?: TenantDb } = {}): Promise<void> {
  await notifyFrom({ householdId: ctx.householdId, db: options.tx ?? ctx.db, actorMemberId: ctx.member.id, now: ctx.now }, input);
}

// ---------------------------------------------------------------------------------------
// Bandeja

export interface ReadNotificationsOptions {
  /** Traduce una clave i18n al idioma de la petición (el servidor compone el texto). */
  translate: (key: string, params?: Record<string, string | number>) => string;
}

const COLUMNS = ["id", "type", "titleKey", "bodyKey", "params", "refModule", "refType", "refId", "readAt", "createdAt"] as const;

/** Destino de los avisos del núcleo, relativo a `/h/{householdId}`. */
const CORE_PATHS: Record<string, string> = { member: "/settings/members", household: "/settings", reminder: "/reminders", export: "/settings/export", document: "/documents", contact: "/contacts" };
/** Destino de los avisos de la CUENTA (`ref.entityType = "account"`), por `ref.entityId`: no son de ningún hogar. */
const ACCOUNT_PATHS: Record<string, string> = { security: "/account/security", backups: "/admin/backups" };

export function pathOf(householdId: string, ref: EntityRef | null): string | null {
  if (!ref) return null;
  if (ref.moduleId === "core" && ref.entityType === "account") return ACCOUNT_PATHS[ref.entityId] ?? null;
  const relative =
    ref.moduleId === "core"
      ? CORE_PATHS[ref.entityType]
      : config.descriptors
          .find((descriptor) => descriptor.id === ref.moduleId)
          ?.entities.find((entity) => entity.type === ref.entityType)
          ?.href(ref.entityId);
  if (relative === undefined) return null;
  // Un documento o un contacto se abren por su id (RF-NUC-75, RF-NUC-165).
  if (ref.moduleId === "core" && ref.entityType === "document") return `/h/${householdId}/documents?open=${encodeURIComponent(ref.entityId)}`;
  if (ref.moduleId === "core" && ref.entityType === "contact") return `/h/${householdId}/contacts/${encodeURIComponent(ref.entityId)}`;
  return `/h/${householdId}${relative}`;
}

/** Módulos cuyos avisos no ve este miembro: inactivos en el hogar o con acceso `NONE`. */
const hiddenModulesOf = (ctx: HouseholdContext) => MODULE_IDS.filter((moduleId) => !ctx.canAccessModule(moduleId));

/** Mis notificaciones visibles en el hogar: ÚNICO filtro de todas las lecturas y del marcado. */
function mine(ctx: HouseholdContext, rules: readonly VisibilityRule[], db: TenantDb = ctx.db) {
  let query = db.selectFrom("core_notification").where("recipientMemberId", "=", ctx.member.id);
  for (const hidden of hiddenModulesOf(ctx)) {
    query = query.where("type", "not like", `${hidden}.%`).where((eb) => eb.or([eb("refModule", "is", null), eb("refModule", "<>", hidden)]));
  }
  for (const { moduleId, entityType } of unreadableEntities(ctx)) {
    query = query.where((eb) => eb.or([eb("refModule", "is", null), eb("refModule", "<>", moduleId), eb("refType", "<>", entityType)]));
  }
  // Dejar de ver la entidad (una lista que pasa a privada) también quita sus avisos.
  query = query.where((eb) => whereRefVisible(eb, rules, ctx.member.id));
  // El aviso de un documento solo lo ve quien HOY puede leerlo (RF-NUC-75 d): perder el permiso
  // también lo quita de la bandeja.
  return query.where((eb) =>
    eb.or([eb("refModule", "is", null), eb("refModule", "<>", "core"), eb("refType", "<>", "document"), eb("refId", "in", readableDocumentIds(db, ctx))]),
  );
}

export interface NotificationRow {
  id: string;
  type: string;
  titleKey: string;
  bodyKey: string;
  params: unknown;
  refModule: string | null;
  refType: string | null;
  refId: string | null;
  readAt: Date | null;
  createdAt: Date;
}

/** Parámetros guardados de un texto traducible anidado: solo textos y números. */
export function textParamsOf(value: unknown): Record<string, string | number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string | number] => typeof entry[1] === "string" || typeof entry[1] === "number"));
}

/**
 * Texto ya traducido de unas notificaciones de UN hogar. `db` es el cliente acotado a ese
 * hogar (los nombres de los miembros se leen con él). La usan la bandeja y el envío push con
 * `FOGARR_PUSH_CONTENT=full`.
 */
export async function renderNotifications(
  db: TenantDb,
  householdId: string,
  rows: readonly NotificationRow[],
  { translate }: ReadNotificationsOptions,
): Promise<(row: NotificationRow) => Notification> {
  // Nombres ACTUALES de los miembros que aparecen en los textos, de una vez.
  const memberIds = new Set<string>();
  for (const row of rows) {
    for (const value of Object.values(isRecord(row.params) ? row.params : {})) {
      if (isRecord(value) && typeof value["member"] === "string") memberIds.add(value["member"]);
    }
  }
  const members = memberIds.size === 0 ? [] : await db.selectFrom("core_member").select(["id", "displayName"]).where("id", "in", [...memberIds]).execute();
  const names = new Map(members.map((member) => [member.id, member.displayName]));

  const resolve = (param: unknown): string | number => {
    if (typeof param === "string" || typeof param === "number") return param;
    if (!isRecord(param)) return "";
    if (typeof param["i18n"] === "string") return translate(param["i18n"], textParamsOf(param["params"]));
    if (typeof param["member"] === "string") return names.get(param["member"]) ?? translate("core.member.former");
    return "";
  };

  return (row) => {
    const params = Object.fromEntries(Object.entries(isRecord(row.params) ? row.params : {}).map(([key, value]) => [key, resolve(value)]));
    const title = translate(row.titleKey, params);
    const body = translate(row.bodyKey, params);
    const owner = ownerOf(row.type);
    const ref: EntityRef | null =
      row.refModule && row.refType && row.refId && (row.refModule === "core" || isModuleId(row.refModule))
        ? { moduleId: row.refModule, entityType: row.refType, entityId: row.refId }
        : null;
    return {
      id: row.id,
      type: row.type,
      module: owner === "core" || isModuleId(owner) ? owner : "core",
      // Un aviso cuyo texto ya no existe (una versión antigua) no enseña la clave cruda.
      title: title === row.titleKey ? translate("core.notifications.fallbackTitle") : title,
      body: body === row.bodyKey ? "" : body,
      path: pathOf(householdId, ref),
      ref,
      readAt: instantFromDb(row.readAt),
      createdAt: instantFromDb(row.createdAt),
    };
  };
}

/**
 * Mi bandeja en el hogar, de la notificación más reciente a la más antigua, paginada por
 * cursor (`contract.core.notifications.list`). Título y cuerpo salen ya traducidos.
 */
export async function listNotifications(ctx: HouseholdContext, input: NotificationListInput, options: ReadNotificationsOptions): Promise<Page<Notification>> {
  requirePermission(ctx, "core.notification.read");
  let query = mine(ctx, await loadVisibilityRules()).select(COLUMNS);
  if (input.unread) query = query.where("readAt", "is", null);
  const rows = await keysetPage(query, {
    table: "core_notification",
    orderBy: [
      { column: "createdAt", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  return toPage(rows, input, await renderNotifications(ctx.db, ctx.householdId, rows, options));
}

/** Una notificación MÍA (`contract.core.notifications.get`); la de otra persona, 404. */
export async function getNotification(ctx: HouseholdContext, notificationId: string, options: ReadNotificationsOptions): Promise<Notification> {
  requirePermission(ctx, "core.notification.read");
  const row = await mine(ctx, await loadVisibilityRules()).select(COLUMNS).where("id", "=", notificationId).executeTakeFirst();
  if (!row) throw new NotFoundError("Notificación no encontrada");
  return (await renderNotifications(ctx.db, ctx.householdId, [row], options))(row);
}

async function unreadOf(ctx: HouseholdContext, db: TenantDb = ctx.db): Promise<number> {
  const row = await mine(ctx, await loadVisibilityRules(), db)
    .select((eb) => eb.fn.countAll().as("count"))
    .where("readAt", "is", null)
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

/** Mis notificaciones sin leer en el hogar: el contador de la campana (RF-NUC-63). */
export async function countUnreadNotifications(ctx: HouseholdContext): Promise<{ count: number }> {
  requirePermission(ctx, "core.notification.read");
  return { count: await unreadOf(ctx) };
}

/**
 * Marca como leídas las notificaciones indicadas o, sin `ids`, todas las mías del hogar
 * («Marcar todo como leído»). Con `ids`, si alguna no es mía (o no existe) responde 404 y no
 * marca ninguna. Repetirlo es inocuo: una ya leída conserva su `readAt`.
 */
export async function markNotificationsRead(ctx: HouseholdContext, input: NotificationMarkReadInput): Promise<NotificationMarkReadOutput> {
  // El permiso acaba en `read`, pero esto escribe: una clave de solo lectura no puede (RF-NUC-141).
  requireWritingActor(ctx.actor);
  requirePermission(ctx, "core.notification.read");
  const rules = await loadVisibilityRules();
  return ctx.db.transaction(async (tx) => {
    let ids: string[];
    if (input.ids) {
      const wanted = [...new Set(input.ids)];
      const found = await mine(ctx, rules, tx).select(["id", "readAt"]).where("id", "in", wanted).execute();
      if (found.length !== wanted.length) throw new NotFoundError("Notificación no encontrada");
      ids = found.filter((row) => row.readAt === null).map((row) => row.id);
    } else {
      ids = (await mine(ctx, rules, tx).select("id").where("readAt", "is", null).execute()).map((row) => row.id);
    }
    let marked = 0;
    if (ids.length > 0) {
      const result = await tx
        .updateTable("core_notification")
        .set({ readAt: ctx.now })
        .where("recipientMemberId", "=", ctx.member.id)
        .where("id", "in", ids)
        .where("readAt", "is", null)
        .executeTakeFirst();
      marked = Number(result.numUpdatedRows);
    }
    return { marked, unreadCount: await unreadOf(ctx, tx) };
  });
}

/** Lo que hace falta de una notificación para decidir, sin contexto de hogar, si su destinatario la ve. */
export interface VisibilityRow {
  householdId: string;
  recipientMemberId: string;
  type: string;
  refModule: string | null;
  refType: string | null;
  refId: string | null;
}

/**
 * De unas notificaciones de cualquier hogar, las que su destinatario VE hoy: la misma regla
 * que la bandeja (módulo conocido, no retirado de la instancia, activo en el hogar, sin
 * acceso `NONE` del miembro y con el permiso de lectura de la entidad, si lo declara, y viéndola, si no la ve todo el hogar). Lee con el Kysely sin acotar: la usan el selector de hogares y
 * la entrega push, que no tienen contexto de hogar.
 */
export async function visibleNotifications<T extends VisibilityRow>(rows: readonly T[]): Promise<T[]> {
  const pending = rows.filter((row) => modulesOf(row.type, row.refModule).length > 0);
  if (pending.length === 0) return [...rows];
  const root = getRootDb();
  const householdIds = [...new Set(pending.map((row) => row.householdId))];
  const memberIds = [...new Set(pending.map((row) => row.recipientMemberId))];
  const [enabledRows, deniedRows] = await Promise.all([
    root.selectFrom("core_household_module").select(["householdId", "moduleId"]).where("householdId", "in", householdIds).where("enabled", "=", true).execute(),
    root
      .selectFrom("core_member_module_access")
      .select(["householdId", "memberId", "moduleId"])
      .where("householdId", "in", householdIds)
      .where("memberId", "in", memberIds)
      .where("access", "=", "NONE")
      .execute(),
  ]);
  const known = new Set(config.descriptors.map((descriptor) => descriptor.id));
  const enabled = new Set(enabledRows.map((row) => `${row.householdId}:${row.moduleId}`));
  const denied = new Set(deniedRows.map((row) => `${row.householdId}:${row.memberId}:${row.moduleId}`));
  const visible = rows.filter((row) =>
    modulesOf(row.type, row.refModule).every(
      (moduleId) =>
        known.has(moduleId) &&
        !config.disabledModules.includes(moduleId) &&
        enabled.has(`${row.householdId}:${moduleId}`) &&
        !denied.has(`${row.householdId}:${row.recipientMemberId}:${moduleId}`),
    ),
  );
  // Quién puede leer cada tipo de entidad en cada hogar: una consulta por pareja, no por aviso.
  const readers = new Map<string, readonly string[] | null>();
  const readersKey = (row: T) => `${row.householdId}:${row.refModule}:${row.refType}`;
  for (const row of visible) {
    if (row.refModule === null || row.refType === null || readers.has(readersKey(row))) continue;
    readers.set(readersKey(row), await entityReadersFrom(tenantDb(root, row.householdId), row.refModule, row.refType, { disabledModules: config.disabledModules }));
  }
  const readable = visible.filter((row) => readers.get(readersKey(row))?.includes(row.recipientMemberId) ?? true);
  return seenByRecipient(readable);
}

/** Quita las de una entidad que su destinatario no ve: una consulta por entidad, y ninguna si la ve todo el hogar. */
async function seenByRecipient<T extends VisibilityRow>(rows: readonly T[]): Promise<T[]> {
  const root = getRootDb();
  const byEntity = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.householdId}:${row.refModule}:${row.refType}:${row.refId}`;
    byEntity.set(key, [...(byEntity.get(key) ?? []), row]);
  }
  const hidden = new Set<T>();
  for (const group of byEntity.values()) {
    const { householdId, refModule, refType, refId } = group[0] as T;
    if (refModule === null || refType === null || refId === null || !isModuleId(refModule)) continue;
    const seen = await membersWhoSee(tenantDb(root, householdId), { moduleId: refModule, entityType: refType, entityId: refId }, [...new Set(group.map((row) => row.recipientMemberId))]);
    for (const row of group) if (!seen.includes(row.recipientMemberId)) hidden.add(row);
  }
  return rows.filter((row) => !hidden.has(row));
}

/** Nombre traducible del módulo propietario de un aviso (el título del aviso push genérico), o `null` si es del núcleo. */
export function moduleNameKeyOf(type: string): string | null {
  const owner = ownerOf(type);
  if (owner === "core") return null;
  return config.descriptors.find((descriptor) => descriptor.id === owner)?.nameKey ?? null;
}

/**
 * Hogares en los que el usuario tiene notificaciones sin leer: el punto del selector de
 * hogares (RF-NUC-90). No hay contexto de hogar: lee con el Kysely sin acotar, con el
 * `userId` a mano, y aplica la misma regla de visibilidad por módulo que la bandeja.
 */
export async function householdsWithUnread(userId: string): Promise<Set<string>> {
  const rows = await getRootDb()
    .selectFrom("core_notification as n")
    .innerJoin("core_member as m", (join) => join.onRef("m.householdId", "=", "n.householdId").onRef("m.id", "=", "n.recipientMemberId"))
    .where("m.userId", "=", userId)
    .where("m.status", "=", "ACTIVE")
    .where("n.readAt", "is", null)
    .select(["n.householdId", "n.recipientMemberId", "n.type", "n.refModule", "n.refType", "n.refId"])
    .distinct()
    .execute();
  return new Set((await visibleNotifications(rows)).map((row) => row.householdId));
}

/**
 * Retención de la bandeja (RF-NUC-90): borra las notificaciones de más de 90 días, leídas o
 * no, de TODA la instancia. Lo ejecuta el trabajo `core.maintenance.cleanup`.
 */
export async function pruneNotifications(now: Date): Promise<number> {
  const rows = await getRootDb()
    .deleteFrom("core_notification")
    .where("createdAt", "<", new Date(now.getTime() - NOTIFICATION_RETENTION_MS))
    .returning("id")
    .execute();
  return rows.length;
}
