import { z } from "zod";
import { isPlainDate } from "../lib/dates";
import { pageOf, pageQuerySchema } from "./pagination";
import { MODULE_IDS } from "../kernel/entity-ref";
import { LIST_PROPOSAL_QUANTITY_MAX, LIST_PROPOSAL_STATUSES, LIST_PROPOSAL_TEXT_MAX, listProposalSchema } from "../kernel/list-proposals";
import { API_KEY_EXPIRY_DAYS, API_KEY_NAME_MAX_LENGTH } from "../kernel/api-key-policy";
import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_PLATFORMS,
  PAIR_STATE_PATTERN,
  PKCE_CHALLENGE_PATTERN,
  PKCE_METHOD,
  PKCE_VERIFIER_PATTERN,
  normalizePairingCode,
  parseDevicePlatform,
} from "../kernel/device-policy";
import { CREATABLE_HOUSEHOLD_TYPES } from "../kernel/household-policy";
import { INVITE_MAX_USES, INVITE_ROLES, INVITE_STATUSES, REGISTRATION_POLICIES } from "../kernel/invite-policy";
import { ASSIGNABLE_ROLES, MANAGED_MEMBER_ROLES } from "../kernel/member-policy";
import { MAX_SAVED_BAR_MODULES } from "../kernel/personalization";
import {
  isReminderDate,
  isReminderInstant,
  REMINDER_ANCHORS,
  REMINDER_MAX_ASSIGNEES,
  REMINDER_MAX_EVERY,
  REMINDER_MAX_LEAD_MINUTES,
  REMINDER_MAX_LEAD_TIMES,
  REMINDER_NOTES_MAX_LENGTH,
  REMINDER_MAX_OVERDUE_MINUTES,
  REMINDER_MIN_OVERDUE_MINUTES,
  REMINDER_MISSED_POLICIES,
  REMINDER_STATUSES,
  REMINDER_TITLE_MAX_LENGTH,
  REMINDER_UNITS,
} from "../kernel/reminder-policy";
import { ROTATION_MAX_MEMBERS, ROTATION_MODES } from "../lib/rotation";
import { HOUSEHOLD_STATUSES, HOUSEHOLD_TYPES, MEMBER_ROLES, MEMBER_STATUSES } from "../kernel/roles";
import {
  CALENDAR_ENTRY_SOURCES,
  CALENDAR_PROVIDER_ERRORS,
  CALENDAR_SOURCES,
} from "../kernel/calendar-policy";
import { SEARCH_MAX_GROUP_ITEMS, SEARCH_MAX_LENGTH, SEARCH_MIN_LENGTH, SEARCH_PROVIDER_ERRORS } from "../kernel/search-policy";
import {
  ATTACHMENT_ROLES,
  ATTACHMENT_STORED_TYPES,
  ATTACHMENT_TITLE_MAX_LENGTH,
} from "../lib/attachments";
import { openEnum } from "../lib/open-enum";
import { isSingleEmoji } from "../lib/text";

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
    /** @since 4 Política de registro de la instancia (`FOGARR_REGISTRATION`, RF-NUC-10). */
    registration: openEnum(REGISTRATION_POLICIES).optional(),
    /** @since 7 ¿Se puede emparejar la aplicación? (`FOGARR_DEVICE_PAIRING`, RF-NUC-153). */
    devicePairing: z.boolean().optional(),
    /** @since 49 ¿Envía correo? Sin él no hay «he olvidado la contraseña» ni envío de invitaciones (RF-NUC-92). */
    mail: z.boolean().optional(),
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

const widgetIdSchema = z.string().max(100).regex(/^[a-z][a-z0-9]*\.[a-zA-Z0-9]+$/);
const dashboardArrangementSchema = z.object({ order: z.array(widgetIdSchema).max(200), hidden: z.array(widgetIdSchema).max(200) });

/**
 * Preferencias del miembro que valen para todos sus clientes (RF-NUC-65); `null`, lo original. Pueden
 * nombrar widgets y módulos que hoy no se ven: cada cliente decide con `arrangeWidgets` y `barModules`.
 */
export const memberPreferencesSchema = z.object({
  /** Orden de los widgets y cuáles están ocultos. */
  dashboard: z.object({ order: z.array(z.string()), hidden: z.array(z.string()) }).nullable(),
  /** Módulos elegidos para la barra inferior, en orden. Se enseñan los tres primeros que se puedan ver. */
  bar: z.array(z.string()).nullable(),
});
export type MemberPreferences = z.infer<typeof memberPreferencesSchema>;

/** `members.setPreferences`: lo que no se envía no cambia; `null` vuelve a lo original. */
export const memberPreferencesInputSchema = z.object({
  dashboard: dashboardArrangementSchema.nullable().optional(),
  bar: z.array(z.string().max(40).regex(/^[a-z][a-z0-9]*$/)).min(1).max(MAX_SAVED_BAR_MODULES).nullable().optional(),
});
export type MemberPreferencesInput = z.infer<typeof memberPreferencesInputSchema>;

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
  /** @since 43 Espacio de los adjuntos sin borrar y cuota que vale para el hogar; `null`, sin límite (RF-NUC-77). */
  attachmentUsage: z.object({ usedBytes: z.number().int(), quotaBytes: z.number().int().nullable() }).optional(),
  /** @since 45 ¿Tengo abierta en este hogar la tarjeta «Primeros pasos» (RF-NUC-04)? */
  firstSteps: z.boolean().optional(),
  /** @since 54 MI panel y MI barra inferior en este hogar (RF-NUC-65). */
  preferences: memberPreferencesSchema.optional(),
});
export type HouseholdDetail = z.infer<typeof householdDetailSchema>;

/** Primeros pasos que existen hoy (RF-NUC-04); el de las notificaciones llegará con la aplicación publicada. */
export const FIRST_STEPS = ["invite", "pairDevice"] as const;
export type FirstStepId = (typeof FIRST_STEPS)[number];

/** `firstSteps.get` y `firstSteps.close`: los pasos que me tocan a MÍ en este hogar, en orden. */
export const firstStepsSchema = z.object({
  /** `false`: la tarjeta está cerrada (o nunca se abrió) y no vuelve a aparecer. */
  open: z.boolean(),
  steps: z.array(z.object({ id: openEnum(FIRST_STEPS), done: z.boolean() })),
});
export type FirstSteps = z.infer<typeof firstStepsSchema>;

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
export const setupStatusSchema = z.object({
  required: z.boolean(),
  /** @since 45 El asistente pide el código de instalación (RF-NUC-03). Solo viene mientras `required`. */
  tokenRequired: z.boolean().optional(),
});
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
  /** @since 45 Código de instalación (RF-NUC-03): obligatorio si `setup.status` da `tokenRequired`. */
  setupToken: z.string().trim().max(256).optional(),
});
/** `POST /api/v1/setup/code`. @since 45 */
export const setupCheckCodeInputSchema = z.object({ setupToken: z.string().trim().max(256) });
/** Siempre `true`: un código que no vale es un 403 `SETUP_TOKEN_REQUIRED`. */
export const setupCheckCodeOutputSchema = z.object({ valid: z.literal(true) });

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
  /** Un emoji, o `null` (sin avatar, o con un avatar de imagen: `imageAttachment`). */
  image: z.string().nullable(),
  /**
   * @since 6 Avatar con imagen (RF-NUC-12): un adjunto del hogar PERSONAL del usuario, que se
   * pide con `attachments.content`. `null` si no hay imagen.
   */
  imageAttachment: z.object({ householdId: z.string(), attachmentId: z.string() }).nullable().optional(),
  locale: z.string().nullable(),
  isInstanceAdmin: z.boolean(),
  /** @since 43 ¿Puede crear hogares? (`householdCreation`, RF-NUC-22). */
  canCreateHouseholds: z.boolean().optional(),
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
  /** @since 9 ¿Tengo notificaciones sin leer en este hogar? Solo lo trae `households.list`. */
  hasUnreadNotifications: z.boolean().optional(),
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

/**
 * Estados que se pueden pedir con `households.setStatus` (RF-NUC-25). `SETTLING` («saldando
 * cuentas») desde la revisión 23; las transiciones válidas las decide `canTransitionStatus`.
 */
export const REQUESTABLE_HOUSEHOLD_STATUSES = ["ACTIVE", "SETTLING", "ARCHIVED"] as const;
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
  /** @since 50 La mía: hace falta para dar el rol `OWNER` o quitárselo a otra persona (RF-NUC-35). */
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH).optional(),
});
export type MemberUpdateInput = z.infer<typeof memberUpdateInputSchema>;

export const memberRemoveInputSchema = z.object({
  /** Sustituye el nombre por «Antiguo miembro». Solo se aplica a miembros sin cuenta. */
  anonymize: z.boolean().optional(),
  /** @since 50 La mía: hace falta para expulsar a un `OWNER` (RF-NUC-35). */
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH).optional(),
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

// ---------------------------------------------------------------------------------------
// Invitaciones y registro (revisión 4; docs/spec/01-nucleo.md, apartados 3.2, 3.5 y 5)

export const INVITE_KINDS = ["MEMBER", "GUEST"] as const;

/** Invitación de un hogar, tal como la ve quien la gestiona. NUNCA lleva el token ni su hash. */
export const inviteSchema = z.object({
  id: z.string(),
  /** Los 8 primeros caracteres del token: sirven para reconocer el enlace, no para usarlo. */
  tokenPrefix: z.string(),
  kind: openEnum(INVITE_KINDS),
  /** Rol que concede al canjearla. */
  role: openEnum(MEMBER_ROLES),
  maxUses: z.number().int(),
  usedCount: z.number().int(),
  expiresAt: z.string(),
  status: openEnum(INVITE_STATUSES),
  /** Miembro que la creó; `null` si ya no existe. */
  createdBy: z.object({ memberId: z.string(), displayName: z.string() }).nullable(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
  /** Miembro sin cuenta cuya ficha ocupará quien la canjee (RF-NUC-33). @since 47 */
  claimMember: z.object({ memberId: z.string(), displayName: z.string() }).nullable(),
  /** @since 49 A quién se envió por correo, o `null`. Solo informativo: el enlace no queda ligado a él. */
  sentToEmail: z.string().nullable().optional(),
});
export type Invite = z.infer<typeof inviteSchema>;

/** `invites.create` (RF-NUC-45). El servidor comprueba que `expiresAt` es futura y a 30 días como mucho. */
export const inviteCreateInputSchema = z.object({
  /** Por defecto `MEMBER`. `ADMIN` solo lo concede un `OWNER`. */
  role: z.enum(INVITE_ROLES).optional(),
  expiresAt: z.iso.datetime(),
  /** Por defecto 1. */
  maxUses: z.number().int().min(1).max(INVITE_MAX_USES).optional(),
  /**
   * Vincular a un miembro sin cuenta (RF-NUC-33): quien la canjee ocupa su ficha. Es de un solo uso y
   * concede el rol que ese miembro ya tiene: con ella no se admiten ni `role` ni `maxUses` (422). @since 47
   */
  claimMemberId: z.string().min(1).max(64).optional(),
  /** @since 49 Envía además el enlace a este correo (RF-NUC-49). Sin correo en la instancia, 403 `FEATURE_DISABLED`. */
  email: emailSchema.optional(),
});
export type InviteCreateInput = z.infer<typeof inviteCreateInputSchema>;

/** Respuesta de `invites.create`: la ÚNICA vez que el token viaja en claro. */
export const inviteCreatedSchema = inviteSchema.extend({
  token: z.string(),
  /** @since 49 Solo si se pidió enviarla: `false`, el enlace existe pero el correo no ha salido. */
  emailSent: z.boolean().optional(),
});
export type InviteCreated = z.infer<typeof inviteCreatedSchema>;

/** El token llega siempre en el cuerpo, nunca en la URL de la API (RF-NUC-47). */
const inviteTokenSchema = z.string().min(1).max(200);

export const invitePreviewInputSchema = z.object({ token: inviteTokenSchema });

export const INVITE_PREVIEW_STATUSES = ["valid", "revoked", "expired", "exhausted", "closed", "claimed"] as const;

/**
 * `invites.preview`: no consume usos ni une a nadie. Sin sesión solo dice el estado del
 * enlace; el hogar, quién invita y el rol solo viajan con sesión y con el enlace válido.
 */
export const invitePreviewSchema = z.object({
  status: openEnum(INVITE_PREVIEW_STATUSES),
  kind: openEnum(INVITE_KINDS).optional(),
  household: z.object({ name: z.string(), type: openEnum(HOUSEHOLD_TYPES) }).optional(),
  /** Nombre en el hogar de quien creó la invitación. */
  invitedBy: z.string().optional(),
  role: openEnum(MEMBER_ROLES).optional(),
  /** Solo con sesión: quien pregunta ya es miembro activo del hogar. */
  alreadyMember: z.boolean().optional(),
  /** Solo si `alreadyMember`: el hogar al que ya pertenece. */
  householdId: z.string().optional(),
  /**
   * El enlace vincula a la ficha de alguien que ya está en el hogar (RF-NUC-33). Viaja también SIN
   * sesión, para avisar antes de crear la cuenta; el nombre, solo con ella. @since 47
   */
  claim: z.boolean().optional(),
  /** De quién es la ficha. Solo con sesión y enlace válido. @since 47 */
  claimMember: z.object({ displayName: z.string() }).optional(),
});
export type InvitePreview = z.infer<typeof invitePreviewSchema>;

export const inviteClaimInputSchema = z.object({ token: inviteTokenSchema });

/** `invites.claim`: `alreadyMember` indica que no se ha consumido ningún uso (RF-NUC-48). */
export const inviteClaimSchema = z.object({ householdId: z.string(), alreadyMember: z.boolean() });
export type InviteClaim = z.infer<typeof inviteClaimSchema>;

/** `registration.register` (RF-NUC-10): mismas reglas de nombre, correo y contraseña que el asistente. */
export const registerInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  email: emailSchema,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  locale: z.enum(SETUP_LOCALES).optional(),
  /** Obligatorio con `FOGARR_REGISTRATION=invite`: una invitación `MEMBER` válida. No se consume. */
  inviteToken: inviteTokenSchema.optional(),
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

/**
 * La respuesta es SIEMPRE la misma, exista o no una cuenta con ese correo: no dice si se ha
 * creado nada y no abre sesión. Quien se registra inicia sesión después.
 */
export const registerOutputSchema = z.object({ accepted: z.literal(true) });
export type RegisterOutput = z.infer<typeof registerOutputSchema>;

// ---------------------------------------------------------------------------------------
// Cuenta: perfil y contraseña (revisión 5; docs/spec/01-nucleo.md, RF-NUC-12 y RF-NUC-13)

const passwordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

/**
 * `me.update` (RF-NUC-12): solo cambia lo que se envía, y solo estos campos. El correo, la
 * administración de la instancia y la desactivación NO se cambian por aquí: cualquier otro
 * campo del cuerpo se descarta sin leerlo.
 */
export const meUpdateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    /** Avatar: UN emoji; `null` lo quita. Fijar un emoji retira el avatar de imagen. */
    image: z
      .string()
      .trim()
      .refine(isSingleEmoji, { message: "Debe ser un único emoji" })
      .nullable()
      .optional(),
    /**
     * @since 6 Avatar con imagen: el `id` de un adjunto que el propio usuario ha subido a su
     * hogar PERSONAL; `null` lo quita. El adjunto anterior se borra. No se puede enviar a la
     * vez que un emoji en `image`.
     */
    imageAttachmentId: z.string().min(1).max(64).nullable().optional(),
    locale: z.enum(SETUP_LOCALES).optional(),
    /**
     * Con `name`: renombra también al usuario en sus hogares (sus miembros activos de hogares
     * no archivados). Sin ello, los miembros que ya existen conservan su nombre.
     */
    applyNameToHouseholds: z.boolean().optional(),
  })
  .refine((input) => !(typeof input.image === "string" && typeof input.imageAttachmentId === "string"), {
    message: "El avatar es un emoji o una imagen, no las dos cosas",
    path: ["imageAttachmentId"],
  });
export type MeUpdateInput = z.infer<typeof meUpdateInputSchema>;

/** `me.changePassword` (RF-NUC-13): la nueva sigue las reglas del asistente (10 a 128 caracteres). */
export const changePasswordInputSchema = z.object({
  /** Sin longitud mínima: una contraseña heredada puede ser más corta que las de ahora. */
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: passwordSchema,
  /**
   * @since 7 «Desvincular también todos los dispositivos» (RF-NUC-13). Si se omite vale
   * `true`: la casilla está marcada por defecto.
   */
  revokeDevices: z.boolean().optional(),
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

export const changePasswordOutputSchema = z.object({
  /** Sesiones cerradas: todas las del usuario menos la que hace el cambio. */
  revokedSessions: z.number().int(),
  /** @since 7 Dispositivos desvinculados (0 si se pidió conservarlos). */
  revokedDevices: z.number().int().optional(),
  /** @since 11 Claves de API revocadas: todas las vivas de la cuenta. */
  revokedApiKeys: z.number().int().optional(),
});
export type ChangePasswordOutput = z.infer<typeof changePasswordOutputSchema>;

/** `passwordReset.complete`: el token llega en el cuerpo, nunca en la URL de la API. */
export const passwordResetCompleteInputSchema = z.object({
  token: z.string().min(1).max(200),
  password: passwordSchema,
});
export type PasswordResetCompleteInput = z.infer<typeof passwordResetCompleteInputSchema>;

/** `passwordReset.request` («he olvidado la contraseña»). */
export const passwordResetRequestInputSchema = z.object({ email: emailSchema });
export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestInputSchema>;

/** Siempre lo mismo: no dice si el correo tiene cuenta. */
export const passwordResetRequestOutputSchema = z.object({ accepted: z.literal(true) });
export type PasswordResetRequestOutput = z.infer<typeof passwordResetRequestOutputSchema>;

/** No abre sesión: quien restablece entra después con la contraseña nueva. */
export const passwordResetCompleteOutputSchema = z.object({ reset: z.literal(true) });
export type PasswordResetCompleteOutput = z.infer<typeof passwordResetCompleteOutputSchema>;

// ---------------------------------------------------------------------------------------
// Verificar y cambiar mi correo (revisión 57; docs/spec/01-nucleo.md, RF-NUC-176 y RF-NUC-177)

/** `password`: la actual. Sin ella solo en una cuenta que no tiene. */
export const emailChangeInputSchema = z.object({ email: emailSchema, password: z.string().min(1).max(PASSWORD_MAX_LENGTH).optional() });
export type EmailChangeInput = z.infer<typeof emailChangeInputSchema>;

/** Siempre lo mismo: no dice si la dirección es ya de otra cuenta. */
export const emailLinkRequestOutputSchema = z.object({ accepted: z.literal(true) });
export type EmailLinkRequestOutput = z.infer<typeof emailLinkRequestOutputSchema>;

export const emailConfirmInputSchema = z.object({ token: z.string().min(1).max(200) });
export type EmailConfirmInput = z.infer<typeof emailConfirmInputSchema>;

/** `changed`: el enlace era el de un cambio; si no, solo verificaba el correo que ya tenía. */
export const emailConfirmOutputSchema = z.object({ email: z.string(), changed: z.boolean() });
export type EmailConfirmOutput = z.infer<typeof emailConfirmOutputSchema>;

// ---------------------------------------------------------------------------------------
// Segundo factor y SSO (revisión 28; docs/spec/01-nucleo.md, RF-NUC-15 y RF-NUC-16)

/** `me.security`: qué protege mi cuenta. Nunca el secreto ni los códigos. */
export const accountSecuritySchema = z.object({
  /** La cuenta tiene contraseña. Una creada por SSO no la tiene, y no puede activar el segundo factor. */
  hasPassword: z.boolean(),
  twoFactor: z.object({
    enabled: z.boolean(),
    /** Códigos de recuperación sin usar (0 si no está activo). */
    recoveryCodesLeft: z.number().int(),
  }),
  sso: z.object({
    /** La instancia tiene un proveedor configurado (`FOGARR_OIDC_*`). */
    available: z.boolean(),
    /** Mi cuenta está vinculada a ese proveedor. */
    linked: z.boolean(),
  }),
  /** @since 57 Mi correo (RF-NUC-176 y RF-NUC-177). Sin verificar no se pierde nada: solo se indica. */
  email: z
    .object({
      address: z.string().nullable(),
      verified: z.boolean(),
      /** Dirección nueva que espera a que se abra su enlace; `null` si no hay ninguna. */
      pendingAddress: z.string().nullable(),
    })
    .optional(),
});
export type AccountSecurity = z.infer<typeof accountSecuritySchema>;

/** Contraseña ACTUAL: sin mínimo, una heredada puede ser más corta que las de ahora. */
const currentPasswordSchema = z.string().min(1).max(PASSWORD_MAX_LENGTH);
/** Código de la aplicación de autenticación (6 cifras) o de recuperación; se admiten espacios y guiones. */
const secondFactorCodeSchema = z.string().trim().min(6).max(40);

export const twoFactorStartInputSchema = z.object({ password: currentPasswordSchema });
export type TwoFactorStartInput = z.infer<typeof twoFactorStartInputSchema>;

/** Se devuelve una vez; hasta confirmar un código no protege nada. Empezar de nuevo lo sustituye. */
export const twoFactorStartOutputSchema = z.object({
  /** Secreto en base32, para teclearlo si no se puede escanear el QR. */
  secret: z.string(),
  /** `otpauth://totp/…`: el contenido del QR, que dibuja la web. */
  otpauthUri: z.string(),
});
export type TwoFactorStartOutput = z.infer<typeof twoFactorStartOutputSchema>;

export const twoFactorConfirmInputSchema = z.object({ code: secondFactorCodeSchema });
export type TwoFactorConfirmInput = z.infer<typeof twoFactorConfirmInputSchema>;

/** Los códigos en claro se devuelven UNA sola vez; el servidor solo guarda sus hashes. */
export const recoveryCodesOutputSchema = z.object({ recoveryCodes: z.array(z.string()) });
export type RecoveryCodesOutput = z.infer<typeof recoveryCodesOutputSchema>;

export const twoFactorConfirmOutputSchema = recoveryCodesOutputSchema.extend({
  /** Sesiones web cerradas: todas las del usuario menos la que lo activa. */
  revokedSessions: z.number().int(),
});
export type TwoFactorConfirmOutput = z.infer<typeof twoFactorConfirmOutputSchema>;

/** Quitar el segundo factor o cambiar sus códigos: la contraseña Y un código (o uno de recuperación). */
export const twoFactorProofInputSchema = z.object({ password: currentPasswordSchema, code: secondFactorCodeSchema });
export type TwoFactorProofInput = z.infer<typeof twoFactorProofInputSchema>;

export const twoFactorDisableOutputSchema = z.object({ disabled: z.literal(true) });
export type TwoFactorDisableOutput = z.infer<typeof twoFactorDisableOutputSchema>;

/**
 * Por qué no se ha podido entrar o vincular con SSO: el servidor lo pone en `?ssoError=` al
 * volver a la web. Lista CERRADA: nunca se reenvía lo que diga el proveedor.
 *  - `not_allowed`: no hay cuenta y no se puede crear; `not_linked`: hay una cuenta con ese
 *    correo, pero hay que entrar con la contraseña y vincularla; `email_unverified`: el
 *    proveedor no confirma el correo.
 */
export const SSO_ERRORS = [
  "not_allowed",
  "not_linked",
  "email_unverified",
  "email_mismatch",
  "already_linked",
  "cancelled",
  "expired",
  "unavailable",
  "rate_limited",
  "failed",
] as const;
export type SsoError = (typeof SSO_ERRORS)[number];

export const ssoUnlinkInputSchema = z.object({ password: currentPasswordSchema });
export type SsoUnlinkInput = z.infer<typeof ssoUnlinkInputSchema>;
export const ssoUnlinkOutputSchema = z.object({ unlinked: z.literal(true) });
export type SsoUnlinkOutput = z.infer<typeof ssoUnlinkOutputSchema>;

// ---------------------------------------------------------------------------------------
// Adjuntos (revisión 6; docs/spec/01-nucleo.md, apartados 3.8 y 5.3)

/**
 * Un adjunto. No lleva ruta ni URL: su contenido se pide con `attachments.content`. El
 * nombre es el que dijo quien lo subió, ya saneado: es un texto para enseñar, nunca una ruta.
 */
export const attachmentSchema = z.object({
  id: z.string(),
  /** Tipo REAL almacenado: toda imagen se guarda como `image/webp`. */
  mimeType: openEnum(ATTACHMENT_STORED_TYPES),
  /** Tamaño del fichero almacenado (el que se descarga). */
  sizeBytes: z.number().int(),
  /** Medidas en píxeles; `null` si no es una imagen. */
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  /** Hay miniatura (`variant=thumb`): solo las imágenes. */
  hasThumb: z.boolean(),
  originalName: z.string(),
  title: z.string().nullable(),
  uploadedByMemberId: z.string().nullable(),
  createdAt: z.string(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/**
 * `attachments.upload`: `multipart/form-data` con el fichero y, si acaso, un título. El
 * tamaño y el tipo NO se validan aquí: los decide el servicio leyendo el contenido (413
 * `PAYLOAD_TOO_LARGE`, 422 `UNSUPPORTED_FILE_TYPE`); la extensión y el `Content-Type` que
 * diga el cliente se ignoran.
 */
export const attachmentUploadInputSchema = z.object({
  file: z.file(),
  title: z.string().trim().min(1).max(ATTACHMENT_TITLE_MAX_LENGTH).optional(),
});
export type AttachmentUploadInput = z.infer<typeof attachmentUploadInputSchema>;

/** `attachments.list`: los adjuntos enlazados a UNA entidad (`EntityRef`), opcionalmente de un papel. */
export const attachmentListInputSchema = z.object({
  refModule: z.enum(["core", ...MODULE_IDS]),
  refType: z.string().min(1).max(64),
  refId: z.string().min(1).max(64),
  role: z.enum(ATTACHMENT_ROLES).optional(),
});
export type AttachmentListInput = z.infer<typeof attachmentListInputSchema>;

export const ATTACHMENT_VARIANTS = ["original", "thumb"] as const;
export type AttachmentVariant = (typeof ATTACHMENT_VARIANTS)[number];

export const attachmentContentInputSchema = z.object({
  /** Por defecto, `original`. */
  variant: z.enum(ATTACHMENT_VARIANTS).optional(),
});

/**
 * `attachments.content`: el fichero, con las cabeceras que impiden que el navegador lo
 * interprete como otra cosa. El `Content-Type` solo puede ser uno de la lista cerrada.
 */
export const attachmentContentOutputSchema = z.object({
  headers: z.object({
    "content-disposition": z.string(),
    "cache-control": z.string(),
    "x-content-type-options": z.literal("nosniff"),
  }),
  body: z.file().mime([...ATTACHMENT_STORED_TYPES]),
});

export const attachmentRemoveOutputSchema = z.object({ id: z.string(), removed: z.literal(true) });
export type AttachmentRemoveOutput = z.infer<typeof attachmentRemoveOutputSchema>;

// ---------------------------------------------------------------------------------------
// Dispositivos: emparejamiento y credenciales (RF-NUC-153 a RF-NUC-156).

const deviceNameSchema = z.string().trim().min(1).max(DEVICE_NAME_MAX_LENGTH);

/**
 * `devices.createPairing`. Flujo B (QR): sin campos. Flujo A (`/pair`): el reto PKCE, el
 * nombre y la plataforma del dispositivo, los TRES juntos. El método es siempre S256:
 * `plain` no se admite.
 */
export const pairingCreateInputSchema = z
  .object({
    codeChallenge: z.string().regex(PKCE_CHALLENGE_PATTERN).optional(),
    codeChallengeMethod: z.literal(PKCE_METHOD).optional(),
    deviceName: deviceNameSchema.optional(),
    platform: z.enum(DEVICE_PLATFORMS).optional(),
  })
  .refine(
    (input) => {
      const given = [input.codeChallenge, input.deviceName, input.platform].filter((value) => value !== undefined).length;
      return given === 0 || given === 3;
    },
    { message: "El reto, el nombre y la plataforma van juntos", path: ["codeChallenge"] },
  )
  .refine((input) => input.codeChallengeMethod === undefined || input.codeChallenge !== undefined, {
    message: "El método solo acompaña a un reto",
    path: ["codeChallengeMethod"],
  });
export type PairingCreateInput = z.infer<typeof pairingCreateInputSchema>;

/** El código en claro se devuelve UNA vez; el servidor solo guarda su sha256. */
export const pairingCreatedSchema = z.object({
  code: z.string(),
  expiresAt: z.string(),
  /** `FOGARR_URL` sin barra final: la dirección que el QR dice a la aplicación. */
  serverUrl: z.string(),
});
export type PairingCreated = z.infer<typeof pairingCreatedSchema>;

/** Lo que la aplicación dice de sí misma al canjear. En el flujo A, nombre y plataforma son los que el usuario aprobó en `/pair`. */
export const deviceInfoSchema = z.object({
  name: deviceNameSchema.optional(),
  platform: z.enum(DEVICE_PLATFORMS).optional(),
  appVersion: z.string().trim().min(1).max(40).optional(),
  appBuild: z.string().trim().min(1).max(40).optional(),
  osVersion: z.string().trim().min(1).max(40).optional(),
  /** Revisión del contrato con la que se compiló la aplicación. */
  apiRevision: z.number().int().min(0).max(1_000_000).optional(),
  locale: z.string().trim().min(2).max(35).optional(),
});
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;

/** `devices.token`: canjea un código de emparejamiento o renueva con el *token* de refresco. */
export const deviceTokenInputSchema = z.discriminatedUnion("grant", [
  z.object({
    grant: z.literal("pairing_code"),
    code: z.string().min(1).max(64),
    codeVerifier: z.string().min(1).max(128).optional(),
    device: deviceInfoSchema.optional(),
  }),
  z.object({
    grant: z.literal("refresh_token"),
    refreshToken: z.string().min(1).max(128),
  }),
]);
export type DeviceTokenInput = z.infer<typeof deviceTokenInputSchema>;

/** Credenciales de dispositivo (RF-NUC-155). Los dos *tokens* solo existen en esta respuesta. */
export const deviceCredentialsSchema = z.object({
  deviceId: z.string(),
  accessToken: z.string(),
  accessTokenExpiresAt: z.string(),
  refreshToken: z.string(),
  user: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string().nullable(),
    locale: z.string().nullable(),
  }),
});
export type DeviceCredentials = z.infer<typeof deviceCredentialsSchema>;

/** Un dispositivo emparejado, tal como se lista. Nunca lleva *tokens*, ni sus hashes, ni la IP. */
export const deviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  platform: openEnum(DEVICE_PLATFORMS),
  appVersion: z.string(),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
  /** Avisos push activados en ese dispositivo. */
  pushEnabled: z.boolean(),
  /** Es el dispositivo que hace la petición (siempre `false` desde la web). */
  current: z.boolean(),
});
export type Device = z.infer<typeof deviceSchema>;

export const deviceRemoveOutputSchema = z.object({ id: z.string(), revoked: z.literal(true) });
export type DeviceRemoveOutput = z.infer<typeof deviceRemoveOutputSchema>;

/**
 * *Token* push de Expo (`ExponentPushToken[…]` o `ExpoPushToken[…]`), RF-NUC-91 a. Es SECRETO:
 * el servidor lo guarda para enviar y nunca lo devuelve ni lo registra.
 */
export const EXPO_PUSH_TOKEN_PATTERN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/;

/** Fila de los recordatorios en las preferencias; las demás son módulos. */
export const REMINDERS_SCOPE = "reminders";

/**
 * Tipos de aviso con fila propia, aparte de la de su módulo: los que alguien querría apagar sin perder los
 * demás. El ámbito es el propio tipo.
 */
export const OWN_ROW_NOTICES = ["expenses.expense.created"] as const;
export type OwnRowNotice = (typeof OWN_ROW_NOTICES)[number];

/** Mis preferencias de avisos en un hogar (RF-NUC-94). La bandeja no está: no se puede desactivar. */
export const householdNotificationPreferencesSchema = z.object({
  householdId: z.string(),
  name: z.string(),
  type: openEnum(HOUSEHOLD_TYPES),
  icon: z.string().nullable(),
  /** «Silenciar este hogar»: ni push, ni correo, ni Telegram. Las filas conservan lo elegido. */
  muted: z.boolean(),
  /** «Recordatorios», un módulo activo y accesible por fila y, tras el suyo, los tipos con fila propia; el nombre, ya traducido. */
  rows: z.array(z.object({ scope: z.string(), name: z.string(), icon: z.string(), push: z.boolean(), email: z.boolean(), /** @since 58 */ chat: z.boolean() })),
});
export type HouseholdNotificationPreferences = z.infer<typeof householdNotificationPreferencesSchema>;

export const notificationPreferencesSchema = z.object({
  /** Canales que existen en esta instancia: la columna de uno que no, no se enseña. */
  channels: z.object({
    push: z.boolean(),
    email: z.boolean(),
    /** @since 58 Telegram a través de Hermes: solo con un perfil asignado a MI cuenta. */
    chat: z.boolean(),
  }),
  /** Mis dispositivos con los avisos activados. */
  pushDeviceCount: z.number().int(),
  households: z.array(householdNotificationPreferencesSchema),
});
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

/** `notificationPreferences.set`: cambia solo lo que se indica, en UN hogar. */
export const notificationPreferencesSetInputSchema = z.object({
  householdId: z.string().min(1).max(64),
  muted: z.boolean().optional(),
  rows: z
    .array(z.object({ /** @since 61 `expenses.expense.created` */ scope: z.enum([REMINDERS_SCOPE, ...MODULE_IDS, ...OWN_ROW_NOTICES]), push: z.boolean().optional(), email: z.boolean().optional(), /** @since 58 */ chat: z.boolean().optional() }))
    .max(20)
    .optional(),
});
export type NotificationPreferencesSetInput = z.infer<typeof notificationPreferencesSetInputSchema>;

/** `devices.setPushToken`: el *token* push de ESTE dispositivo. */
export const pushTokenInputSchema = z.object({ token: z.string().max(256).regex(EXPO_PUSH_TOKEN_PATTERN) });
export type PushTokenInput = z.infer<typeof pushTokenInputSchema>;

/** `devices.setPushToken` y `devices.clearPushToken`: si el dispositivo queda con los avisos activados. */
export const pushTokenOutputSchema = z.object({ pushEnabled: z.boolean() });
export type PushTokenOutput = z.infer<typeof pushTokenOutputSchema>;

/** `devices.testPush`: el aviso de prueba se ha encolado (se envía en segundo plano). */
export const testPushOutputSchema = z.object({ queued: z.boolean() });
export type TestPushOutput = z.infer<typeof testPushOutputSchema>;

/**
 * Parámetros de `/pair?challenge=…&state=…&device=…&platform=…` (RF-NUC-153), validados
 * antes de enseñar nada. `method`, si viene, solo puede ser S256.
 */
export const pairRequestSchema = z.object({
  challenge: z.string().regex(PKCE_CHALLENGE_PATTERN),
  state: z.string().regex(PAIR_STATE_PATTERN),
  device: deviceNameSchema,
  platform: z.string().transform((value, context) => {
    const platform = parseDevicePlatform(value);
    if (platform === null) {
      context.addIssue({ code: "custom", message: "Plataforma desconocida" });
      return z.NEVER;
    }
    return platform;
  }),
  method: z.literal(PKCE_METHOD).optional(),
});
export type PairRequest = z.infer<typeof pairRequestSchema>;

/** Contenido del QR y de un enlace `fogarr://pair?server=…&code=…` (RF-NUC-154), ya troceado. */
export const pairLinkSchema = z.object({
  server: z.url({ protocol: /^https?$/ }),
  code: z.string().transform((value, context) => {
    const code = normalizePairingCode(value);
    if (code === null) {
      context.addIssue({ code: "custom", message: "Código no válido" });
      return z.NEVER;
    }
    return code;
  }),
});
export type PairLink = z.infer<typeof pairLinkSchema>;

/** Retorno del flujo A, `fogarr://pair?code=…&state=…`. */
export const pairReturnSchema = z.object({
  code: z.string().min(1).max(64),
  state: z.string().regex(PAIR_STATE_PATTERN),
});
export type PairReturn = z.infer<typeof pairReturnSchema>;

export { PKCE_VERIFIER_PATTERN };

/** Quién originó una entrada de actividad: una persona, un invitado, una clave de API o el sistema. */
export const ACTIVITY_ACTOR_KINDS = ["user", "guest", "api", "system"] as const;

const ownerEnum = z.enum(["core", ...MODULE_IDS]);

/** `activity.list`: filtros opcionales y paginación por cursor. */
export const activityListInputSchema = pageQuerySchema.extend({
  /** Propietario del evento: `core` o un módulo. */
  module: ownerEnum.optional(),
  /** Miembro que originó la entrada. */
  member: z.string().min(1).max(64).optional(),
  refModule: ownerEnum.optional(),
  refType: z.string().min(1).max(64).optional(),
  refId: z.string().min(1).max(64).optional(),
});
export type ActivityListInput = z.infer<typeof activityListInputSchema>;

/**
 * Entrada del registro de actividad del hogar (RF-NUC-110). `summary` llega ya traducido al
 * idioma del lector. Nunca lleva tokens, correos ni secretos.
 */
export const activityEntrySchema = z.object({
  id: z.string(),
  /** Nombre del evento, p. ej. `core.member.joined`. */
  event: z.string(),
  /** Propietario del evento: `core` o el identificador de un módulo. */
  module: z.string(),
  actorKind: openEnum(ACTIVITY_ACTOR_KINDS),
  /** Miembro que lo originó, con su nombre ACTUAL; `null` si fue el sistema o el miembro ya no existe. */
  actor: z.object({ memberId: z.string(), displayName: z.string() }).nullable(),
  summary: z.string(),
  /** Entidad a la que se refiere, si la hay. */
  ref: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }).nullable(),
  /** `{ campo: { from, to } }` cuando el emisor lo aporta. */
  changes: z.record(z.string(), z.object({ from: z.unknown(), to: z.unknown() })).nullable(),
  /**
   * Los cambios listos para pintar (RF-NUC-112): nombre del campo y sus valores ya traducidos y
   * con formato. `from` y `to` a la vez `null`: el campo cambió, pero su valor no se enseña. Un
   * campo que el servidor no sabe nombrar no sale. @since 46
   */
  details: z.array(z.object({ field: z.string(), label: z.string(), from: z.string().nullable(), to: z.string().nullable() })).optional(),
  createdAt: z.string(),
});
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

/** Máximo de identificadores en una llamada a `notifications.markRead`. */
export const NOTIFICATION_MARK_MAX_IDS = 100;

/** `notifications.list`: bandeja propia, paginada por cursor; `unread=true` deja solo las no leídas. */
export const notificationListInputSchema = pageQuerySchema.extend({
  // En la URL llega como texto: `z.coerce.boolean()` daría `true` para "false".
  unread: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .optional(),
});
export type NotificationListInput = z.infer<typeof notificationListInputSchema>;

/**
 * Una notificación de MI bandeja en un hogar (RF-NUC-90). `title` y `body` llegan ya
 * traducidos al idioma de la petición; `path` es la ruta de destino (`/h/{householdId}/…`),
 * válida en la web y en la aplicación. Nunca lleva tokens, correos ni secretos.
 */
export const notificationSchema = z.object({
  id: z.string(),
  /** `<propietario>.<suceso>`, p. ej. `core.member.joined`. */
  type: z.string(),
  /** Propietario del aviso: `core` o el identificador de un módulo. */
  module: z.string(),
  title: z.string(),
  body: z.string(),
  /** Ruta de destino; `null` si el aviso no lleva a ningún sitio. */
  path: z.string().nullable(),
  /** Entidad a la que se refiere, si la hay. */
  ref: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }).nullable(),
  /** Instante en que se marcó como leída; `null` si no se ha leído. */
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof notificationSchema>;

/** `notifications.unreadCount`: mis notificaciones sin leer en el hogar. */
export const notificationUnreadCountSchema = z.object({ count: z.number().int() });
export type NotificationUnreadCount = z.infer<typeof notificationUnreadCountSchema>;

/** `notifications.markRead`: sin `ids`, todas las mías de ese hogar. */
export const notificationMarkReadInputSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(NOTIFICATION_MARK_MAX_IDS).optional(),
});
export type NotificationMarkReadInput = z.infer<typeof notificationMarkReadInputSchema>;

export const notificationMarkReadOutputSchema = z.object({
  /** Cuántas han pasado de no leídas a leídas en esta llamada. */
  marked: z.number().int(),
  /** Las que siguen sin leer en el hogar tras la llamada. */
  unreadCount: z.number().int(),
});
export type NotificationMarkReadOutput = z.infer<typeof notificationMarkReadOutputSchema>;

// Claves de API personales (RF-NUC-140).

/**
 * Una clave de API, tal como se lista. Nunca lleva la clave ni su hash: `prefix` (`fgr_` y
 * cuatro caracteres) solo sirve para reconocerla.
 */
export const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  /** Hogar al que está limitada, o `null` si vale para todos los del usuario. */
  household: z.object({ id: z.string(), name: z.string() }).nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  expiresAt: z.string(),
  /** Ya ha caducado: sigue en la lista hasta que se borra, pero no autentica. */
  expired: z.boolean(),
  /** Solo lee: toda escritura responde 403 `API_KEY_READ_ONLY` (RF-NUC-141). @since 47 */
  readOnly: z.boolean(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;

/** `apiKeys.create`. Sin `expiresInDays`, 90 días; sin `householdId`, todos los hogares del usuario. */
export const apiKeyCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(API_KEY_NAME_MAX_LENGTH),
  expiresInDays: z.union([z.literal(API_KEY_EXPIRY_DAYS[0]), z.literal(API_KEY_EXPIRY_DAYS[1]), z.literal(API_KEY_EXPIRY_DAYS[2])]).optional(),
  householdId: z.string().min(1).max(64).optional(),
  /** Por defecto `false`. No se puede cambiar después. @since 47 */
  readOnly: z.boolean().optional(),
});
export type ApiKeyCreateInput = z.infer<typeof apiKeyCreateInputSchema>;

/** La ÚNICA respuesta que lleva la clave en claro (`key`): no se puede volver a pedir. */
export const apiKeyCreatedSchema = apiKeySchema.extend({ key: z.string() });
export type ApiKeyCreated = z.infer<typeof apiKeyCreatedSchema>;

export const apiKeyRemoveOutputSchema = z.object({ id: z.string(), revoked: z.literal(true) });
export type ApiKeyRemoveOutput = z.infer<typeof apiKeyRemoveOutputSchema>;

// Resolución de entidades (RF-NUC-164).

export const ENTITY_RESOLVE_MAX_REFS = 100;

export const entityRefSchema = z.object({
  moduleId: z.enum(["core", ...MODULE_IDS]),
  entityType: z.string().min(1).max(64),
  entityId: z.string().min(1).max(64),
});

/** `entities.resolve`: de 1 a 100 referencias; las repetidas cuentan una vez. */
export const entityResolveInputSchema = z.object({
  refs: z.array(entityRefSchema).min(1).max(ENTITY_RESOLVE_MAX_REFS),
});
export type EntityResolveInput = z.infer<typeof entityResolveInputSchema>;

/**
 * Una entidad resuelta. `title` llega listo para pintar; `href` es la ruta dentro de la web
 * y de la aplicación (`/h/{householdId}/…`); `icon` es un nombre de icono.
 */
export const resolvedEntitySchema = z.object({
  ref: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }),
  title: z.string(),
  subtitle: z.string().optional(),
  icon: z.string(),
  href: z.string(),
});
export type ResolvedEntity = z.infer<typeof resolvedEntitySchema>;

// Exportación del hogar (RF-NUC-134).

export const HOUSEHOLD_EXPORT_STATUSES = ["PENDING", "RUNNING", "READY", "FAILED", "EXPIRED"] as const;
/** Por qué ha fallado: código cerrado, nunca el mensaje de un error interno. */
export const HOUSEHOLD_EXPORT_FAILURES = ["INTERNAL", "NO_SPACE", "NOT_ALLOWED"] as const;

export const householdExportSchema = z.object({
  id: z.string(),
  status: openEnum(HOUSEHOLD_EXPORT_STATUSES),
  /** Solo con `FAILED`. */
  failureCode: openEnum(HOUSEHOLD_EXPORT_FAILURES).nullable(),
  /** `null` si quien la pidió ya no está en el hogar. */
  requestedBy: z.object({ memberId: z.string(), displayName: z.string() }).nullable(),
  /** `true` si está lista y la pidió quien pregunta: solo esa persona la descarga. */
  canDownload: z.boolean(),
  /** Módulos que no se pudieron exportar: el ZIP está incompleto y hay que decirlo. */
  missingModules: z.array(z.string()),
  sizeBytes: z.number().int().nullable(),
  createdAt: z.string(),
  readyAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export type HouseholdExport = z.infer<typeof householdExportSchema>;

export const householdExportCurrentSchema = z.object({ export: householdExportSchema.nullable() });
export type HouseholdExportCurrent = z.infer<typeof householdExportCurrentSchema>;

export const HOUSEHOLD_EXPORT_MIME = "application/zip";

/** El fichero, siempre como descarga y sin caché. */
export const householdExportDownloadSchema = z.object({
  headers: z.object({
    "content-disposition": z.string(),
    "cache-control": z.literal("private, no-store"),
    "x-content-type-options": z.literal("nosniff"),
  }),
  body: z.file().mime([HOUSEHOLD_EXPORT_MIME]),
});

// ---------------------------------------------------------------------------------------
// Costes («gasto asociado»; docs/spec/01-nucleo.md, RF-NUC-125 a RF-NUC-129)

/** `UNLINKED`: sin gasto. `LINKED`: con gasto, que manda. `DETACHED`: su gasto se borró. */
export const COST_STATUSES = ["UNLINKED", "LINKED", "DETACHED"] as const;
/**
 * Por qué un coste no ha quedado enlazado a un gasto:
 * `POLICY`: el hogar no admite gastos en su estado; `FORBIDDEN`: el miembro no puede;
 * `INACTIVE`: el coste tenía gasto pero Gastos está desactivado y no se ha podido actualizar;
 * `INVALID`: solo al pasar a Gastos un coste ya guardado, si el gasto no es válido con esos datos
 * (importe 0, un pagador que ya salió, una fecha futura o un reparto que no se puede recalcular).
 * Un coste YA enlazado no se desenlaza por un rechazo: `COST_LOCKED_*` impide el cambio.
 */
export const COST_NOT_LINKED_REASONS = ["POLICY", "FORBIDDEN", "INACTIVE", "INVALID"] as const;
export const COST_LINK_MAX = 100;
export const COST_DESCRIPTION_MAX = 200;

const costRefSchema = z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() });

/** Un coste registrado por un módulo. Las rutas llegan completas (`/h/{householdId}/…`). */
export const costSchema = z.object({
  id: z.string(),
  source: costRefSchema,
  subject: costRefSchema,
  amountCents: z.number().int(),
  currency: z.string(),
  date: z.string(),
  description: z.string(),
  categoryHint: z.string().nullable(),
  paidByMemberId: z.string().nullable(),
  status: openEnum(COST_STATUSES),
  /** Su gasto. Nulo si no está enlazado, si Gastos está desactivado o si quien mira no puede verlo. */
  link: z
    .object({
      href: z.string(),
      /** «Ajustar reparto». Nula si quien mira no puede editar el gasto. */
      editHref: z.string().nullable(),
      /** Ya liquidado: cambiar el importe cambia un saldo saldado. */
      settled: z.boolean(),
      splitSummary: z.string(),
      /** @since 41 Documentos del archivador que se irían con ese gasto si quien mira lo borrara con su registro; 0 si el gasto se conservaría. */
      documentCount: z.number().int().min(0).optional(),
    })
    .nullable(),
  /** Solo en la respuesta de la escritura que no pudo enlazarlo (RF-NUC-129). */
  warning: z
    .object({ code: openEnum(["COST_NOT_LINKED"]), reason: openEnum(COST_NOT_LINKED_REASONS) })
    .optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Cost = z.infer<typeof costSchema>;
export type CostWarningReason = (typeof COST_NOT_LINKED_REASONS)[number];

/** `costs.list`: costes imputados a una entidad, del más reciente al más antiguo. */
export const costListInputSchema = pageQuerySchema.extend({
  subjectModule: z.enum(MODULE_IDS),
  subjectType: z.string().min(1).max(64),
  subjectId: z.string().min(1).max(64),
  from: z.string().optional(),
  to: z.string().optional(),
  /** @since 38 Solo los que origina este módulo; `expenses`: los de gastos imputados (RF-NUC-174). */
  sourceModule: z.enum(MODULE_IDS).optional(),
});
export type CostListInput = z.infer<typeof costListInputSchema>;

/** Totales del filtro completo, no de la página. */
export const costSummarySchema = z.object({
  count: z.number().int(),
  totalCents: z.number().int(),
  /** Cuántos se pueden «Pasar a Gastos»: sin enlazar y con importe. */
  linkableCount: z.number().int(),
});
export type CostSummary = z.infer<typeof costSummarySchema>;

/** `costs.link` («Pasar a Gastos»): `costIds` O `subject` (todos los pendientes de la entidad), nunca los dos. */
export const costLinkInputSchema = z.object({
  costIds: z.array(z.string().min(1).max(64)).min(1).max(COST_LINK_MAX).optional(),
  subject: entityRefSchema.optional(),
});
export type CostLinkInput = z.infer<typeof costLinkInputSchema>;

export const costLinkOutputSchema = z.object({
  /** Costes que han quedado enlazados (también los que ya lo estaban). */
  linked: z.array(z.string()),
  failed: z.array(z.object({ costId: z.string(), reason: openEnum(COST_NOT_LINKED_REASONS) })),
  /** Con `subject`: cuántos quedan por intentar (se procesan como mucho 100 por petición). */
  remaining: z.number().int(),
});
export type CostLinkOutput = z.infer<typeof costLinkOutputSchema>;

export const COST_TARGETS_MAX = 50;

/** `costs.targets`: a qué se puede imputar un gasto (RF-NUC-174). */
export const costTargetListInputSchema = z.object({
  q: z.string().trim().max(100).optional(),
  /** Por tipo de entidad; por defecto, 20. */
  limit: z.coerce.number().int().min(1).max(COST_TARGETS_MAX).optional(),
});
export type CostTargetListInput = z.infer<typeof costTargetListInputSchema>;

/** Días de diferencia, por cada lado, con los que un coste del mismo importe puede ser el mismo gasto. */
export const SIMILAR_COST_DAYS = 3;

/**
 * `costs.similar`: antes de imputar un gasto, los costes PROPIOS del destino con el mismo importe y
 * una fecha cercana (RF-NUC-174). Solo para avisar: imputarlo sigue permitido.
 */
export const costSimilarInputSchema = costListInputSchema.pick({ subjectModule: true, subjectType: true, subjectId: true }).extend({
  amountCents: z.coerce.number().int().min(0).max(2_147_483_647),
  date: z.string().refine(isPlainDate),
});
export type CostSimilarInput = z.infer<typeof costSimilarInputSchema>;

/** El registro del módulo, no su gasto. */
export const similarCostSchema = z.object({ source: resolvedEntitySchema, amountCents: z.number().int(), currency: z.string(), date: z.string() });
export type SimilarCost = z.infer<typeof similarCostSchema>;

/** `costs.allocate`. `expectedSubject`: a qué estaba imputado cuando se leyó (`null`, a nada); si ya no es así, 409. */
export const costAllocateInputSchema = z.object({
  expenseId: z.string().min(1).max(64),
  subject: entityRefSchema,
  expectedSubject: entityRefSchema.nullable().optional(),
});
export type CostAllocateInput = z.infer<typeof costAllocateInputSchema>;

/** `costs.deallocate`. `expenseId`: el del gasto, aunque ya se haya borrado (`source.entityId` del coste). */
export const costDeallocateInputSchema = costAllocateInputSchema.pick({ expenseId: true, expectedSubject: true });
export type CostDeallocateInput = z.infer<typeof costDeallocateInputSchema>;

// ---------------------------------------------------------------------------------------
// Propuestas a listas (RF-NUC-170 y RF-NUC-171; RF-LIS-36).

// El estado y la forma de una propuesta viven en el kernel para que `domain/` de Listas los use en
// su réplica sin depender del contrato de rutas.
export {
  LIST_PROPOSAL_NOTE_MAX,
  LIST_PROPOSAL_QUANTITY_MAX,
  LIST_PROPOSAL_STATUSES,
  LIST_PROPOSAL_TEXT_MAX,
  listProposalSchema,
  type ListProposal,
  type ListProposalStatus,
} from "../kernel/list-proposals";

/** Un destino posible al confirmar (RF-LIS-36 CA2): las listas de compra que el miembro ve y en las que puede añadir. */
export const listProposalTargetSchema = z.object({ listId: z.string(), name: z.string(), isDefault: z.boolean() });
export type ListProposalTarget = z.infer<typeof listProposalTargetSchema>;

/**
 * `listProposals.list`: por defecto, las pendientes, de la más reciente a la más antigua. Con
 * `sourceModule`, `sourceType` y `sourceId` (los tres), solo las de esa entidad: la ficha de origen.
 */
export const listProposalListInputSchema = pageQuerySchema.extend({
  status: z.enum(LIST_PROPOSAL_STATUSES).optional(),
  sourceModule: z.enum(MODULE_IDS).optional(),
  sourceType: z.string().min(1).max(64).optional(),
  sourceId: z.string().min(1).max(64).optional(),
});
export type ListProposalListInput = z.infer<typeof listProposalListInputSchema>;

/**
 * Además de la página, `targets` para rellenar la confirmación (vacío si el miembro no puede
 * confirmar) y `canDecide`. Sin Listas activo, todo vacío (RF-NUC-170 g).
 */
export const listProposalListOutputSchema = pageOf(listProposalSchema).extend({
  targets: z.array(listProposalTargetSchema),
  canDecide: z.boolean(),
});
export type ListProposalListOutput = z.infer<typeof listProposalListOutputSchema>;

/** `listProposals.accept`: se puede corregir el texto, la cantidad y la lista; sin lista, la predeterminada. */
export const listProposalAcceptInputSchema = z.object({
  listId: z.string().min(1).max(64).optional(),
  text: z.string().min(1).max(LIST_PROPOSAL_TEXT_MAX).optional(),
  quantity: z.string().max(LIST_PROPOSAL_QUANTITY_MAX).nullable().optional(),
});
export type ListProposalAcceptInput = z.infer<typeof listProposalAcceptInputSchema>;

/** La propuesta ya aceptada y la ruta (dentro del hogar, sin `/h/{id}`) del elemento creado. */
export const listProposalAcceptOutputSchema = z.object({ proposal: listProposalSchema, href: z.string() });
export type ListProposalAcceptOutput = z.infer<typeof listProposalAcceptOutputSchema>;

/**
 * `data` del 409 `PROPOSAL_ALREADY_DECIDED`: cómo quedó y si la decidió quien pregunta. Así, un
 * reintento tras perder la respuesta se reconoce como éxito sin añadir otro elemento.
 */
export const listProposalDecidedDataSchema = z.object({ status: openEnum(LIST_PROPOSAL_STATUSES), decidedByYou: z.boolean() });
export type ListProposalDecidedData = z.infer<typeof listProposalDecidedDataSchema>;

// ---------------------------------------------------------------------------------------
// Recordatorios (RF-NUC-80 a RF-NUC-87).

const reminderDate = z.string().refine(isReminderDate, "Fecha no válida (YYYY-MM-DD, de 1900 a 2199)");
const reminderInstant = z.iso.datetime({ offset: true }).refine((value) => isReminderInstant(new Date(value)), "Fecha fuera de rango (de 1900 a 2199)");
/** PostgreSQL no guarda el carácter nulo en un texto. */
const withoutNul = (value: string) => !value.includes("\0");
const reminderId = z.string().min(1).max(64);

/** Repetición. `until`: última fecha posible, incluida. */
export const reminderRecurrenceSchema = z.object({
  unit: z.enum(REMINDER_UNITS),
  every: z.number().int().min(1).max(REMINDER_MAX_EVERY),
  /** `DUE`: calendario fijo; `COMPLETION`: desde el día en que se hizo. */
  anchor: z.enum(REMINDER_ANCHORS),
  until: reminderDate.nullish(),
  /**
   * Solo con `unit: "WEEK"`: días marcados, 1 = lunes … 7 = domingo, sin repetir (RF-NUC-169 a).
   * Vacíos, repetidos, fuera de rango o con otra unidad los rechaza el servicio con 422.
   * @since 33
   */
  weekdays: z.array(z.number().int()).max(7).nullish(),
});

/** Turno de un recordatorio tal como se sirve (RF-NUC-168). */
export const reminderRotationSchema = z.object({
  id: z.string(),
  mode: openEnum(ROTATION_MODES),
  /** En orden. */
  memberIds: z.array(z.string()),
  anchorDate: z.string().nullable(),
  /** `OCCURRENCE`: a quién le toca ahora; `null` en `DAY` y `WEEK`. */
  currentMemberId: z.string().nullable(),
  /** Quién va después de esta ocurrencia, calculado con `@fogarr/core/lib/rotation`. */
  nextMemberId: z.string().nullable(),
});

/**
 * Turno al crear o editar un recordatorio manual (RF-NUC-168 a y h): miembros activos, en orden y
 * sin repetir; `anchorDate`, obligatoria en `DAY` y `WEEK` (por defecto, el día del vencimiento).
 */
export const reminderRotationInputSchema = z
  .object({
    mode: z.enum(ROTATION_MODES),
    memberIds: z.array(reminderId).min(1).max(ROTATION_MAX_MEMBERS),
    anchorDate: reminderDate.optional(),
  })
  .refine((value) => new Set(value.memberIds).size === value.memberIds.length, { message: "Un miembro aparece dos veces en el turno", path: ["memberIds"] });
export type ReminderRotationInput = z.infer<typeof reminderRotationInputSchema>;

/**
 * Un recordatorio. `title` llega ya en el idioma de la petición. Exactamente uno de `dueDate`
 * (día completo) y `dueAt` (instante); `dueOn` es siempre su día en la zona del hogar.
 */
export const reminderSchema = z.object({
  id: z.string(),
  /** Entidad del módulo que lo creó; `null` en los manuales. */
  ref: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }).nullable(),
  /** Ruta de esa entidad (`/h/{householdId}/…`); `null` en los manuales. */
  path: z.string().nullable(),
  /** `<propietario>.<clave>`; `core.manual` en los manuales. */
  kind: z.string(),
  title: z.string(),
  notes: z.string().nullable(),
  dueDate: z.string().nullable(),
  dueAt: z.string().nullable(),
  dueOn: z.string(),
  recurrence: z
    .object({
      unit: openEnum(REMINDER_UNITS),
      every: z.number().int(),
      anchor: openEnum(REMINDER_ANCHORS),
      until: z.string().nullable(),
      /** Días marcados de una repetición semanal; `null` sin ellos. */
      weekdays: z.array(z.number().int()).nullable().optional(),
    })
    .nullable(),
  /** Minutos de antelación de los avisos. El del propio vencimiento va siempre aparte. */
  leadTimes: z.array(z.number().int()),
  status: openEnum(REMINDER_STATUSES),
  /** Pendiente y pasada su fecha. */
  overdue: z.boolean(),
  /** Aplazado: sin avisos hasta entonces. `null` si no lo está o si ya ha pasado. */
  snoozedUntil: z.string().nullable(),
  /** Vacío: es de todos los que pueden verlo. */
  assigneeMemberIds: z.array(z.string()),
  createdByMemberId: z.string().nullable(),
  /** Cuándo se cerró (hecho u omitido), quién y, si se hizo, qué día. */
  completedAt: z.string().nullable(),
  completedByMemberId: z.string().nullable(),
  completedOn: z.string().nullable(),
  /** Turno (RF-NUC-168); con él, `assigneeMemberIds` es a quien le toca. @since 33 */
  rotation: reminderRotationSchema.nullable().optional(),
  /** Si nadie lo marca: `KEEP` (queda vencido), `SKIP` (se omite solo) o `CONFIRM` (queda sin confirmar). */
  missedPolicy: openEnum(REMINDER_MISSED_POLICIES).optional(),
  /** Con `false`, no sale en «Próximamente» ni en la agenda (RF-NUC-169 d). */
  showInCalendar: z.boolean().optional(),
  /** Minutos tras la hora con los que avisa si sigue sin marcar; `null` sin aviso. */
  overdueNotifyMinutes: z.number().int().nullable().optional(),
  /** ¿Puedo marcarlo (hecho u omitido)? Un recordatorio de rutina de un módulo exige escritura en él (RF-NUC-169 i). */
  canComplete: z.boolean().optional(),
  /**
   * No se completa sin más (RF-NUC-175): hay que guardar un registro del módulo en el formulario de `path`,
   * que lo cierra. `path: null`: no puedo registrarlo (o ya está cerrado). `null`: se completa como siempre. @since 43
   */
  completionForm: z.object({ path: z.string().nullable() }).nullable().optional(),
  /** `false`: no se puede omitir, porque lo que recuerda seguiría pendiente sin avisar (RF-NUC-175 e). @since 59 */
  canSkip: z.boolean().optional(),
  /** ¿Puedo editarlo? Solo los manuales pendientes; por debajo de `ADMIN`, los propios o asignados. */
  canUpdate: z.boolean(),
  canDelete: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Reminder = z.infer<typeof reminderSchema>;

/**
 * `reminders.list`. Sin `status`, los pendientes, por vencimiento; los cerrados (`CLOSED`:
 * hechos y omitidos), de lo último a lo más antiguo. `from` y `to` son días del vencimiento,
 * incluidos. `assignee`: solo los asignados a ese miembro.
 */
export const reminderListInputSchema = z.object({
  ...pageQuerySchema.shape,
  status: z.enum(["PENDING", "DONE", "SKIPPED", "CLOSED", "UNCONFIRMED"]).optional(),
  /** `true`: solo los que salen en el calendario (`showInCalendar`), para «Próximamente». */
  inCalendar: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .optional(),
  from: reminderDate.optional(),
  to: reminderDate.optional(),
  refModule: z.enum(["core", ...MODULE_IDS]).optional(),
  refType: z.string().min(1).max(64).optional(),
  refId: reminderId.optional(),
  assignee: reminderId.optional(),
});
export type ReminderListInput = z.infer<typeof reminderListInputSchema>;

const reminderTitle = z.string().trim().min(1).max(REMINDER_TITLE_MAX_LENGTH).refine(withoutNul, "Carácter no válido");
const reminderNotes = z.string().trim().max(REMINDER_NOTES_MAX_LENGTH).refine(withoutNul, "Carácter no válido");
const reminderLeadTimes = z.array(z.number().int().min(0).max(REMINDER_MAX_LEAD_MINUTES)).max(REMINDER_MAX_LEAD_TIMES);
const reminderAssignees = z.array(reminderId).max(REMINDER_MAX_ASSIGNEES);
const reminderOverdue = z.number().int().min(REMINDER_MIN_OVERDUE_MINUTES).max(REMINDER_MAX_OVERDUE_MINUTES);
/** Un recordatorio manual no puede quedar «sin confirmar»: eso solo lo declaran los módulos. */
const manualMissedPolicy = z.enum(["KEEP", "SKIP"]);

/**
 * `reminders.create`: un recordatorio manual (RF-NUC-84). Exactamente uno de `dueDate` y
 * `dueAt`. Sin `leadTimes`, 7 días y 1 día; en los de día completo son días enteros (1440).
 */
export const reminderCreateInputSchema = z.object({
  title: reminderTitle,
  notes: reminderNotes.optional(),
  dueDate: reminderDate.optional(),
  dueAt: reminderInstant.optional(),
  recurrence: reminderRecurrenceSchema.optional(),
  leadTimes: reminderLeadTimes.optional(),
  assigneeMemberIds: reminderAssignees.optional(),
  /** Por turnos, en lugar de asignados fijos; solo si se repite (RF-NUC-168 h). */
  rotation: reminderRotationInputSchema.optional(),
  /** `SKIP` solo si se repite. Por defecto, `KEEP`. */
  missedPolicy: manualMissedPolicy.optional(),
  showInCalendar: z.boolean().optional(),
  /** Solo con `dueAt`. */
  overdueNotifyMinutes: reminderOverdue.optional(),
});
export type ReminderCreateInput = z.infer<typeof reminderCreateInputSchema>;

/**
 * `reminders.update`: lo que no se envía no cambia; `null` quita notas o repetición. Enviar
 * `dueDate` o `dueAt` sustituye el vencimiento (también su clase) y la serie sigue desde él.
 */
export const reminderUpdateInputSchema = z.object({
  title: reminderTitle.optional(),
  notes: reminderNotes.nullable().optional(),
  dueDate: reminderDate.optional(),
  dueAt: reminderInstant.optional(),
  recurrence: reminderRecurrenceSchema.nullable().optional(),
  leadTimes: reminderLeadTimes.optional(),
  assigneeMemberIds: reminderAssignees.optional(),
  /** `null` quita el turno: quien lo tenía queda como asignado fijo (o los de `assigneeMemberIds`, si llegan). */
  rotation: reminderRotationInputSchema.nullable().optional(),
  missedPolicy: manualMissedPolicy.optional(),
  showInCalendar: z.boolean().optional(),
  overdueNotifyMinutes: reminderOverdue.nullable().optional(),
});
export type ReminderUpdateInput = z.infer<typeof reminderUpdateInputSchema>;

export const reminderRemoveOutputSchema = z.object({ id: z.string(), removed: z.literal(true) });
export type ReminderRemoveOutput = z.infer<typeof reminderRemoveOutputSchema>;

/**
 * `reminders.complete`. Sin `completedOn`, hoy en la zona del hogar. `doneAt` (@since 43): cuándo se dio de
 * verdad una TOMA; sin él, ahora o, si estaba sin confirmar, a su hora prevista. En los demás recordatorios, 422.
 */
export const reminderCompleteInputSchema = z.object({ completedOn: reminderDate.optional(), doneAt: reminderInstant.optional() });
export type ReminderCompleteInput = z.infer<typeof reminderCompleteInputSchema>;

/** El recordatorio cerrado y, si se repite, el que lo sigue. */
export const reminderClosedSchema = z.object({ reminder: reminderSchema, next: reminderSchema.nullable() });
export type ReminderClosed = z.infer<typeof reminderClosedSchema>;

/** `reminders.snooze`. Un día (`YYYY-MM-DD`) son las 09:00 de ese día en la zona del hogar. */
export const reminderSnoozeInputSchema = z.object({ until: z.union([reminderDate, reminderInstant]) });
export type ReminderSnoozeInput = z.infer<typeof reminderSnoozeInputSchema>;

// ---------------------------------------------------------------------------------------
// Sincronización por revisión de hogar (RF-NUC-161)

/** Máximo (y valor por defecto) de cambios por página de `sync.pull`. */
export const SYNC_PAGE_MAX = 1_000;

export const SYNC_OPS = ["UPSERT", "DELETE"] as const;

export const syncPullInputSchema = z.object({
  /** Ámbito: el identificador de un módulo de nivel `replica`. */
  scope: z.string().min(1).max(64),
  /** Última revisión aplicada. Sin ella, instantánea completa. */
  since: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  /** `nextCursor` de la página anterior de una instantánea. Con él, `since` se ignora. */
  cursor: z.string().min(1).max(1_024).optional(),
  limit: z.coerce.number().int().min(1).max(SYNC_PAGE_MAX).optional(),
});
export type SyncPullInput = z.infer<typeof syncPullInputSchema>;

export const syncChangeSchema = z.object({
  /** Un cliente ignora los tipos que no conoce. */
  entityType: z.string(),
  id: z.string(),
  op: z.enum(SYNC_OPS),
  /** Solo en `UPSERT`: la entidad, con el esquema que publica el módulo del ámbito. */
  data: z.unknown().optional(),
});
export type SyncChange = z.infer<typeof syncChangeSchema>;

/**
 * Una página de cambios. Incremental (`reset: false`): se aplica y `revision` pasa a ser el
 * cursor (`since`), también si `hasMore`. Instantánea (`reset: true`): se sigue con `nextCursor`
 * mientras no sea `null`; `revision` solo es un cursor válido al recibir la última página, y
 * entonces sobra de la réplica todo lo que la instantánea no haya traído.
 */
export const syncPageSchema = z.object({
  revision: z.number().int(),
  changes: z.array(syncChangeSchema),
  hasMore: z.boolean(),
  reset: z.boolean(),
  nextCursor: z.string().nullable(),
});
export type SyncPage = z.infer<typeof syncPageSchema>;

// ---------------------------------------------------------------------------------------
// Agenda del hogar (RF-NUC-100 a RF-NUC-105). Vista agregada, sin tabla de eventos.

/** En la URL una lista llega como `a,b`, como un solo valor o repetida: siempre sale una lista. */
const calendarSourcesQuery = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (Array.isArray(value) ? value : value.split(",")).map((item) => item.trim()).filter((item) => item.length > 0))
  .pipe(z.array(z.enum(CALENDAR_SOURCES)).max(CALENDAR_SOURCES.length));

/**
 * `calendar.list`. `from` y `to` son días de la zona del hogar, ambos incluidos, como mucho
 * `CALENDAR_MAX_RANGE_DAYS` (si no, 422). `modules`: solo esas fuentes (`core` son los
 * recordatorios manuales y los del núcleo). `member`: «solo lo mío», SOLO lo asignado a ese
 * miembro (lo que no tiene a nadie asignado no sale). `includeOverdue`: suma los recordatorios pendientes
 * vencidos antes de `from`.
 */
export const calendarListInputSchema = z.object({
  from: reminderDate,
  to: reminderDate,
  modules: calendarSourcesQuery.optional(),
  member: reminderId.optional(),
  includeOverdue: z
    // En la URL llega como texto: `?includeOverdue=true`.
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .optional(),
});
export type CalendarListInput = z.infer<typeof calendarListInputSchema>;

/**
 * Un elemento de la agenda: un recordatorio pendiente o lo que aporta un módulo. `id` es
 * estable (`core:reminder:<id>` o `<moduleId>:<tipo>:<id>[:sufijo]`) y no se repite. `date` es
 * el día (de inicio) en la zona del hogar; `allDay` dice si es de día completo o tiene hora
 * (`startsAt`, y `endsAt` si el módulo la da). `title` llega traducido al idioma de la petición.
 */
export const calendarEntrySchema = z.object({
  id: z.string(),
  source: openEnum(CALENDAR_ENTRY_SOURCES),
  /** `core` en los recordatorios manuales y del núcleo; si no, el módulo de su entidad. */
  moduleId: z.string(),
  kind: z.string(),
  title: z.string(),
  date: z.string(),
  allDay: z.boolean(),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  /** Icono del elemento; `null`: el del módulo. */
  icon: z.string().nullable(),
  /** Miembros implicados (asignados). Vacío: de todos (no sale con «solo lo mío»). */
  memberIds: z.array(z.string()),
  ref: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }).nullable(),
  /** Ruta de su entidad (`/h/{householdId}/…`), o la del recordatorio si es manual. */
  path: z.string().nullable(),
  /** Recordatorio pendiente y pasada su fecha (RF-NUC-85). */
  overdue: z.boolean(),
  /** Ya ocurrió (un trabajo hecho): no sale en «Próximamente». @since 36 */
  done: z.boolean().optional(),
  /** Importe que el módulo asocia al elemento, si lo hay y quien mira puede verlo. */
  amount: z.object({ cents: z.number().int(), currency: z.string() }).nullable(),
  /** El recordatorio completo cuando `source = "reminder"`: para completar, omitir y posponer. */
  reminder: reminderSchema.nullable(),
});
export type CalendarEntry = z.infer<typeof calendarEntrySchema>;

/**
 * Resultado de `calendar.list`: los elementos fusionados y ordenados (fecha, hora, título).
 * `errors`, un aviso por cada módulo cuyo proveedor falló o tardó más de 2 s (RF-NUC-104):
 * el resto se pinta igual. `truncated`: se superó el máximo de elementos y faltan los últimos.
 */
export const calendarListOutputSchema = z.object({
  items: z.array(calendarEntrySchema),
  errors: z.array(z.object({ moduleId: z.string(), code: openEnum(CALENDAR_PROVIDER_ERRORS) })),
  truncated: z.boolean(),
});
export type CalendarListOutput = z.infer<typeof calendarListOutputSchema>;

// ---------------------------------------------------------------------------------------
// Búsqueda en el hogar (RF-NUC-120 a RF-NUC-122). Sin índice aparte: cada módulo busca en lo suyo.

/** `search.query`. `limit`: resultados por grupo (5 por defecto). Con menos de 2 caracteres, 400. */
export const searchQueryInputSchema = z.object({
  q: z.string().trim().min(SEARCH_MIN_LENGTH).max(SEARCH_MAX_LENGTH),
  limit: z.coerce.number().int().min(1).max(SEARCH_MAX_GROUP_ITEMS).optional(),
});
export type SearchQueryInput = z.infer<typeof searchQueryInputSchema>;

/** Un resultado: algo que quien busca puede abrir. `href` es completo (`/h/{householdId}/…`). */
export const searchResultSchema = z.object({
  ref: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }),
  title: z.string(),
  subtitle: z.string().nullable(),
  icon: z.string(),
  href: z.string(),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

/**
 * Resultados por grupo: uno por módulo y, del núcleo, uno por tipo (`core.contacts`,
 * `core.documents`…). Un grupo sin resultados no sale. `hasMore`: hay más de los que caben;
 * `moreHref`, la pantalla que los enseña todos, si existe. `errors`: a quién no dio tiempo a
 * preguntar (800 ms) o falló; lo demás se sirve igual (RF-NUC-121).
 */
export const searchQueryOutputSchema = z.object({
  groups: z.array(
    z.object({
      id: z.string(),
      moduleId: z.string(),
      label: z.string(),
      icon: z.string(),
      items: z.array(searchResultSchema),
      hasMore: z.boolean(),
      moreHref: z.string().nullable(),
    }),
  ),
  errors: z.array(z.object({ id: z.string(), moduleId: z.string(), code: openEnum(SEARCH_PROVIDER_ERRORS) })),
});
export type SearchQueryOutput = z.infer<typeof searchQueryOutputSchema>;
