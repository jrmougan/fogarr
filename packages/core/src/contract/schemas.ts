import { z } from "zod";
import { MODULE_IDS } from "../kernel/entity-ref";
import { CREATABLE_HOUSEHOLD_TYPES } from "../kernel/household-policy";
import { INVITE_MAX_USES, INVITE_ROLES, INVITE_STATUSES, REGISTRATION_POLICIES } from "../kernel/invite-policy";
import { ASSIGNABLE_ROLES, MANAGED_MEMBER_ROLES } from "../kernel/member-policy";
import { HOUSEHOLD_STATUSES, HOUSEHOLD_TYPES, MEMBER_ROLES, MEMBER_STATUSES } from "../kernel/roles";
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
  /** Un emoji, o `null` (sin avatar, o con un avatar de imagen: `imageAttachment`). */
  image: z.string().nullable(),
  /**
   * @since 6 Avatar con imagen (RF-NUC-12): un adjunto del hogar PERSONAL del usuario, que se
   * pide con `attachments.content`. `null` si no hay imagen.
   */
  imageAttachment: z.object({ householdId: z.string(), attachmentId: z.string() }).nullable().optional(),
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
});
export type Invite = z.infer<typeof inviteSchema>;

/** `invites.create` (RF-NUC-45). El servidor comprueba que `expiresAt` es futura y a 30 días como mucho. */
export const inviteCreateInputSchema = z.object({
  /** Por defecto `MEMBER`. `ADMIN` solo lo concede un `OWNER`. */
  role: z.enum(INVITE_ROLES).optional(),
  expiresAt: z.iso.datetime(),
  /** Por defecto 1. */
  maxUses: z.number().int().min(1).max(INVITE_MAX_USES).optional(),
});
export type InviteCreateInput = z.infer<typeof inviteCreateInputSchema>;

/** Respuesta de `invites.create`: la ÚNICA vez que el token viaja en claro. */
export const inviteCreatedSchema = inviteSchema.extend({ token: z.string() });
export type InviteCreated = z.infer<typeof inviteCreatedSchema>;

/** El token llega siempre en el cuerpo, nunca en la URL de la API (RF-NUC-47). */
const inviteTokenSchema = z.string().min(1).max(200);

export const invitePreviewInputSchema = z.object({ token: inviteTokenSchema });

export const INVITE_PREVIEW_STATUSES = ["valid", "revoked", "expired", "exhausted", "closed"] as const;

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
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

export const changePasswordOutputSchema = z.object({
  /** Sesiones cerradas: todas las del usuario menos la que hace el cambio. */
  revokedSessions: z.number().int(),
});
export type ChangePasswordOutput = z.infer<typeof changePasswordOutputSchema>;

/** `passwordReset.complete`: el token llega en el cuerpo, nunca en la URL de la API. */
export const passwordResetCompleteInputSchema = z.object({
  token: z.string().min(1).max(200),
  password: passwordSchema,
});
export type PasswordResetCompleteInput = z.infer<typeof passwordResetCompleteInputSchema>;

/** No abre sesión: quien restablece entra después con la contraseña nueva. */
export const passwordResetCompleteOutputSchema = z.object({ reset: z.literal(true) });
export type PasswordResetCompleteOutput = z.infer<typeof passwordResetCompleteOutputSchema>;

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
