import { z } from "zod";
import { MODULE_IDS } from "../kernel/entity-ref";
import { CREATABLE_HOUSEHOLD_TYPES } from "../kernel/household-policy";
import { ASSIGNABLE_ROLES, MANAGED_MEMBER_ROLES } from "../kernel/member-policy";
import { HOUSEHOLD_STATUSES, HOUSEHOLD_TYPES, MEMBER_ROLES, MEMBER_STATUSES } from "../kernel/roles";
import { openEnum } from "../lib/open-enum";

/** `GET /api/v1/meta`: identidad del servidor y negociación de versiones. */
export const serverMetaSchema = z.object({
  app: z.literal("fogarr"),
  serverVersion: z.string(),
  api: z.object({
    version: z.number().int(),
    revision: z.number().int(),
    minClientRevision: z.number().int(),
  }),
  instanceName: z.string(),
  features: z.object({
    push: openEnum(["expo", "off"]),
    ocr: z.boolean(),
    ephemeral: z.boolean(),
    oidc: z.boolean(),
  }),
});
export type ServerMeta = z.infer<typeof serverMetaSchema>;

/** Módulo de un hogar, con `name` e `icon` ya resueltos por el servidor. */
export const householdModuleSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
  /** `false` si el tipo de hogar no admite el módulo. */
  allowed: z.boolean(),
  name: z.string(),
  icon: z.string(),
  version: z.number().int(),
});
export type HouseholdModule = z.infer<typeof householdModuleSchema>;

/** `households.get`: hogar, mi miembro, módulos y permisos efectivos. */
export const householdDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: openEnum(HOUSEHOLD_TYPES),
  status: openEnum(HOUSEHOLD_STATUSES),
  timezone: z.string(),
  currency: z.string(),
  locale: z.string(),
  /** @since 3 Emoji o nombre de icono; `null` si no se ha elegido. */
  icon: z.string().nullable().optional(),
  member: z.object({
    id: z.string(),
    displayName: z.string(),
    role: openEnum(MEMBER_ROLES),
  }),
  modules: z.array(householdModuleSchema),
  permissions: z.array(z.string()),
});
export type HouseholdDetail = z.infer<typeof householdDetailSchema>;

/** Longitud de la contraseña (03-tenancy-y-seguridad.md, 5.1): mínimo 10, sin reglas de composición. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Correo normalizado: sin espacios alrededor y en minúsculas (RF-NUC-10). */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

/** `GET /api/v1/setup`: solo dice si falta completar el asistente; nunca cuántos usuarios hay. */
export const setupStatusSchema = z.object({ required: z.boolean() });
export type SetupStatus = z.infer<typeof setupStatusSchema>;

/** `POST /api/v1/setup`: cuenta del administrador, su primer hogar y los módulos a activar. */
/**
 * Idiomas que admite el asistente: los de `@fogarr/core/i18n` (`LOCALES`). El contrato no
 * importa `i18n`, así que la lista se repite aquí y `schemas.test.ts` comprueba que coincide.
 */
export const SETUP_LOCALES = ["es", "gl", "en"] as const;

export const setupRunInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  email: emailSchema,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  household: z.object({
    name: z.string().trim().min(1).max(60),
    /** Zona horaria IANA, p. ej. "Europe/Madrid". */
    timezone: z.string().min(1).max(64),
    /** ISO 4217. */
    currency: z.string().regex(/^[A-Z]{3}$/),
    locale: z.enum(SETUP_LOCALES),
  }),
  /** Módulos del hogar `HOME`; si se omite, los que cada descriptor activa por defecto. */
  modules: z.array(z.enum(MODULE_IDS)).max(MODULE_IDS.length).optional(),
});
export type SetupRunInput = z.infer<typeof setupRunInputSchema>;

export const setupRunOutputSchema = z.object({
  userId: z.string(),
  /** El hogar `HOME` recién creado: la web entra en `/h/{householdId}`. */
  householdId: z.string(),
  personalHouseholdId: z.string(),
});
export type SetupRunOutput = z.infer<typeof setupRunOutputSchema>;

/** `GET /api/v1/me`: el usuario de la sesión y los hogares en los que es miembro activo. */
export const meSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  image: z.string().nullable(),
  locale: z.string().nullable(),
  isInstanceAdmin: z.boolean(),
  /** Por antigüedad del hogar, el más antiguo primero. */
  households: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      type: openEnum(HOUSEHOLD_TYPES),
      status: openEnum(HOUSEHOLD_STATUSES),
      role: openEnum(MEMBER_ROLES),
    }),
  ),
});
export type Me = z.infer<typeof meSchema>;

// ---------------------------------------------------------------------------------------
// Hogares, miembros y módulos (revisión 3; docs/spec/01-nucleo.md, apartado 5.2)

const householdNameSchema = z.string().trim().min(1).max(60);
/** Zona horaria IANA; el servidor comprueba que existe. */
const timezoneSchema = z.string().min(1).max(64);
const currencySchema = z.string().regex(/^[A-Z]{3}$/);

/** Un hogar del usuario, con su rol en él (`households.list`, `households.create`). */
export const householdSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  type: openEnum(HOUSEHOLD_TYPES),
  status: openEnum(HOUSEHOLD_STATUSES),
  icon: z.string().nullable(),
  role: openEnum(MEMBER_ROLES),
  /** Miembros activos, con y sin cuenta. */
  memberCount: z.number().int(),
});
export type HouseholdSummary = z.infer<typeof householdSummarySchema>;

/** `households.create`. Lo que se omite toma el valor por defecto de la instancia. */
export const householdCreateInputSchema = z.object({
  name: householdNameSchema,
  /** `EPHEMERAL` está reservado: responde 403 `FEATURE_DISABLED`. `PERSONAL` no se crea a mano. */
  type: z.enum(CREATABLE_HOUSEHOLD_TYPES),
  timezone: timezoneSchema.optional(),
  currency: currencySchema.optional(),
  locale: z.enum(SETUP_LOCALES).optional(),
});
export type HouseholdCreateInput = z.infer<typeof householdCreateInputSchema>;

/** `households.update`: solo cambia lo que se envía. La moneda no se cambia por aquí todavía. */
export const householdUpdateInputSchema = z.object({
  name: householdNameSchema.optional(),
  timezone: timezoneSchema.optional(),
  locale: z.enum(SETUP_LOCALES).optional(),
  /** Emoji o nombre de icono; `null` lo quita. */
  icon: z.string().trim().min(1).max(32).nullable().optional(),
});
export type HouseholdUpdateInput = z.infer<typeof householdUpdateInputSchema>;

/** Estados que se pueden pedir con `households.setStatus`. `SETTLING` llegará con Gastos. */
export const REQUESTABLE_HOUSEHOLD_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
export const householdSetStatusInputSchema = z.object({ status: z.enum(REQUESTABLE_HOUSEHOLD_STATUSES) });
export type HouseholdSetStatusInput = z.infer<typeof householdSetStatusInputSchema>;

/** Miembro de un hogar. Nunca lleva correo ni datos de la cuenta. */
export const memberSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  avatar: z.string().nullable(),
  color: z.string().nullable(),
  role: openEnum(MEMBER_ROLES),
  status: openEnum(MEMBER_STATUSES),
  /** `false` en los miembros sin cuenta (niños, mayores): no inician sesión. */
  hasAccount: z.boolean(),
  /** Es el miembro de quien hace la petición. */
  isSelf: z.boolean(),
  joinedAt: z.string(),
  leftAt: z.string().nullable(),
});
export type Member = z.infer<typeof memberSchema>;

export const memberListInputSchema = z.object({
  /** Incluye también a quienes salieron o fueron expulsados. */
  includeInactive: z
    // En la URL llega como texto: `?includeInactive=true`.
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .optional(),
});

const displayNameSchema = z.string().trim().min(1).max(60);

/** `members.create`: miembro sin cuenta (RF-NUC-32). */
export const memberCreateInputSchema = z.object({
  displayName: displayNameSchema,
  role: z.enum(MANAGED_MEMBER_ROLES).optional(),
});
export type MemberCreateInput = z.infer<typeof memberCreateInputSchema>;

/** `members.update`: nombre (el propio o, con `core.member.manage`, el de cualquiera) y rol. */
export const memberUpdateInputSchema = z.object({
  displayName: displayNameSchema.optional(),
  role: z.enum(ASSIGNABLE_ROLES).optional(),
});
export type MemberUpdateInput = z.infer<typeof memberUpdateInputSchema>;

export const memberRemoveInputSchema = z.object({
  /** Sustituye el nombre por «Antiguo miembro». Solo se aplica a miembros sin cuenta. */
  anonymize: z.boolean().optional(),
});

/** `members.remove`: cómo ha quedado el miembro y si el nombre se anonimizó DE VERDAD. */
export const memberRemoveOutputSchema = z.object({
  id: z.string(),
  status: openEnum(MEMBER_STATUSES),
  anonymized: z.boolean(),
});
export type MemberRemoveOutput = z.infer<typeof memberRemoveOutputSchema>;

export const moduleSetInputSchema = z.object({ enabled: z.boolean() });
export type ModuleSetInput = z.infer<typeof moduleSetInputSchema>;
