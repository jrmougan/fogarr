import { z } from "zod";
import { MODULE_IDS } from "./entity-ref";
import type { EventDef } from "./module";
import { HOUSEHOLD_STATUSES, HOUSEHOLD_TYPES, MEMBER_ROLES, MODULE_ACCESS_LEVELS } from "./roles";

// Eventos que emite el núcleo (docs/spec/01-nucleo.md, apartado 9.1). Nombre
// `core.<entidad>.<verboEnPasado>`, esquema del payload y si se registra en la actividad del
// hogar. Los payloads son ESTRICTOS: un campo de más (un token, un correo) hace fallar la
// emisión. Solo llevan identificadores, enumerados y cambios de ajustes: nunca secretos.

const id = z.string().min(1).max(64);
const change = z.strictObject({ from: z.unknown(), to: z.unknown() });
const changes = z.record(z.string().min(1).max(64), change);
const entityRef = z.strictObject({ moduleId: z.enum(["core", ...MODULE_IDS]), entityType: z.string().min(1).max(64), entityId: id });

const reminderDone = z.strictObject({
  reminderId: id,
  ref: entityRef.optional(),
  kind: z.string(),
  dedupeKey: z.string().optional(),
  completedOn: z.string().optional(),
  completedByMemberId: id.nullable().optional(),
  nextReminderId: id.optional(),
  // Quién lo cerró (RF-NUC-169 h): `USER`, alguien por las rutas del núcleo; `MODULE`, un
  // servicio del módulo (es su eco y puede ignorarlo); `SYSTEM`, el salto automático.
  origin: z.enum(["USER", "MODULE", "SYSTEM"]).optional(),
});
const cost = z.strictObject({
  costId: id,
  source: entityRef,
  subject: entityRef,
  amountCents: z.number().int(),
  // Quién lo provocó: `MODULE`, el propio módulo de origen (es su eco y puede ignorarlo);
  // `PROVIDER`, una edición o un borrado del gasto en Gastos.
  origin: z.enum(["MODULE", "PROVIDER"]).optional(),
});
const allocation = z.strictObject({ costId: id, source: entityRef, subject: entityRef });
const invite = z.strictObject({ inviteId: id, kind: z.enum(["MEMBER", "GUEST"]), role: z.enum(MEMBER_ROLES) });
const moduleRef = z.strictObject({ moduleId: z.enum(MODULE_IDS) });
// Sin nombres, teléfonos, correos ni direcciones: solo el identificador (RF-NUC-165 g).
const contact = z.strictObject({ contactId: id });
// Lo que hace falta para decidir quién ve la entrada aunque el documento ya no exista
// (apartado 7 de la especificación): su entidad de origen y su tipo. Nunca el título.
const document = z.strictObject({
  documentId: id,
  kind: z.string().min(1).max(80),
  subject: entityRef.nullable(),
});
const exported = z.strictObject({ exportId: id });
// Propuestas a listas (RF-NUC-170 y RF-NUC-171): nunca el texto propuesto.
const proposal = z.strictObject({ proposalId: id, source: entityRef, itemRef: entityRef.optional() });

export const CORE_EVENT_SCHEMAS = {
  "core.household.created": z.strictObject({ householdId: id, type: z.enum(HOUSEHOLD_TYPES) }),
  "core.household.updated": z.strictObject({ changes }),
  "core.household.statusChanged": z.strictObject({ from: z.enum(HOUSEHOLD_STATUSES), to: z.enum(HOUSEHOLD_STATUSES) }),
  "core.household.typeChanged": z.strictObject({ from: z.enum(HOUSEHOLD_TYPES), to: z.enum(HOUSEHOLD_TYPES) }),
  "core.member.joined": z.strictObject({
    memberId: id,
    role: z.enum(MEMBER_ROLES),
    via: z.enum(["setup", "invite", "managed", "claim", "guest"]),
  }),
  "core.member.updated": z.strictObject({ memberId: id, changes }),
  "core.member.left": z.strictObject({ memberId: id, reason: z.enum(["LEFT", "REMOVED", "ACCOUNT_DELETED"]) }),
  "core.member.roleChanged": z.strictObject({ memberId: id, from: z.enum(MEMBER_ROLES), to: z.enum(MEMBER_ROLES) }),
  "core.member.accessChanged": z.strictObject({ memberId: id, moduleId: z.enum(MODULE_IDS), access: z.enum(MODULE_ACCESS_LEVELS) }),
  "core.invite.created": invite,
  "core.invite.revoked": invite,
  "core.module.enabled": moduleRef,
  "core.module.disabled": moduleRef,
  "core.reminder.due": z.strictObject({ reminderId: id, ref: entityRef.optional(), kind: z.string(), leadMinutes: z.number().int() }),
  "core.reminder.completed": reminderDone,
  "core.reminder.skipped": reminderDone,
  // Nadie marcó a tiempo una toma (`missedPolicy: "CONFIRM"`, RF-NUC-169 j).
  "core.reminder.unconfirmed": z.strictObject({ reminderId: id, ref: entityRef.optional(), kind: z.string(), dedupeKey: z.string().optional(), dueAt: z.string(), nextReminderId: id.optional() }),
  "core.attachment.deleted": z.strictObject({ attachmentId: id, refs: z.array(entityRef) }),
  "core.cost.recorded": cost,
  "core.cost.updated": cost,
  "core.cost.removed": cost,
  "core.cost.detached": cost,
  // Alguien imputa un gasto ya creado, o deja de imputarlo (RF-NUC-174). La actividad cuelga del
  // GASTO y solo nombra el módulo de destino: la entidad puede no verla quien ve el gasto.
  "core.cost.allocated": allocation,
  "core.cost.deallocated": allocation,
  "core.export.requested": exported,
  "core.contact.created": contact,
  "core.contact.updated": contact,
  "core.contact.deleted": contact,
  "core.document.created": document,
  "core.document.updated": document,
  "core.document.deleted": document,
  "core.export.completed": exported,
  "core.listProposal.created": proposal,
  "core.listProposal.accepted": proposal,
  "core.listProposal.dismissed": proposal,
} as const;

export type CoreEventName = keyof typeof CORE_EVENT_SCHEMAS;
export type CoreEventPayload<N extends CoreEventName> = z.input<(typeof CORE_EVENT_SCHEMAS)[N]>;

/** Eventos del núcleo que NO se registran en la actividad (columna «Audita» del apartado 9.1). */
const NOT_AUDITED: readonly CoreEventName[] = [
  "core.member.updated",
  "core.reminder.due",
  "core.reminder.unconfirmed",
  "core.attachment.deleted",
  "core.cost.recorded",
  "core.cost.updated",
  "core.cost.removed",
  "core.cost.detached",
  "core.export.completed",
  "core.listProposal.created",
  "core.listProposal.accepted",
  "core.listProposal.dismissed",
  "core.contact.updated",
  "core.document.updated",
];

/** Los eventos del núcleo con la misma forma que los de un descriptor de módulo. */
export const CORE_EVENT_DEFS: readonly EventDef[] = (Object.keys(CORE_EVENT_SCHEMAS) as CoreEventName[]).map((name) => ({
  name,
  schema: CORE_EVENT_SCHEMAS[name],
  audit: !NOT_AUDITED.includes(name),
}));

/** Clave i18n por defecto del resumen de actividad de un evento: `core.member.joined` → `core.activity.member.joined`. */
export function defaultSummaryKey(eventName: string): string {
  const [owner, ...rest] = eventName.split(".");
  return `${owner}.activity.${rest.join(".")}`;
}
