import { z } from "zod";
import { DEVICE_PLATFORMS } from "../kernel/device-policy";
import { ATTACHMENT_QUOTA_MAX_MB, BACKUP_KINDS, HOUSEHOLD_CREATION_POLICIES, STATUS_CHECK_IDS, STATUS_LEVELS, STATUS_REASONS } from "../kernel/instance-policy";
import { HOUSEHOLD_STATUSES, HOUSEHOLD_TYPES } from "../kernel/roles";
import { openEnum } from "../lib/open-enum";
import { base } from "./base";
import { pageOf, pageQuerySchema } from "./pagination";
import { emailSchema, PASSWORD_MAX_LENGTH, SETUP_LOCALES } from "./schemas";

// Administración de la instancia (docs/spec/01-nucleo.md, apartado 5.4; RF-NUC-05, 18, 67, 68 y
// 133). Toda ruta lleva `meta({ admin: true })`: la cadena de guardas exige una SESIÓN WEB de un
// administrador activo y a cualquier otro (también sin sesión) le responde 404, como a una ruta
// que no existe. Nada de aquí devuelve contenido de un hogar.

const idParam = z.string().min(1).max(64);
const userParams = z.object({ userId: idParam });

/** Confirma quién administra con SU contraseña. */
export const adminConfirmationInputSchema = z.object({ password: z.string().min(1).max(PASSWORD_MAX_LENGTH) });
export type AdminConfirmationInput = z.infer<typeof adminConfirmationInputSchema>;

export const adminConfirmationOutputSchema = z.object({ confirmedUntil: z.string() });
export type AdminConfirmationOutput = z.infer<typeof adminConfirmationOutputSchema>;

export const adminUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  createdAt: z.string(),
  /** Como mucho una hora de retraso; `null` si no ha entrado desde que se anota. */
  lastSeenAt: z.string().nullable(),
  /** Desde cuándo está desactivada, o `null`. */
  disabledAt: z.string().nullable(),
  isInstanceAdmin: z.boolean(),
  twoFactorEnabled: z.boolean(),
  /** Creada por un administrador y sin forma de entrar todavía: no ha usado su enlace. */
  pendingPassword: z.boolean(),
  /** Hogares en los que es miembro activo, sin contar el personal. */
  householdCount: z.number().int(),
  /** De ellos, los que tienen más gente con cuenta y en los que es el único propietario. Solo el número. */
  soleOwnerCount: z.number().int(),
  /** Dispositivos vinculados y claves de API vivos. */
  deviceCount: z.number().int(),
  apiKeyCount: z.number().int(),
  /** Es quien hace la petición. */
  isSelf: z.boolean(),
  /** @since 58 Perfil de Hermes que le lleva los avisos a Telegram; `null`: ninguno. Falta si la instancia no usa Hermes. */
  chatProfile: z.string().nullable().optional(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

export const adminUserListInputSchema = pageQuerySchema.extend({
  /** Busca en el nombre y el correo. */
  q: z.string().trim().max(100).optional(),
});
export type AdminUserListInput = z.infer<typeof adminUserListInputSchema>;

export const adminUserCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  email: emailSchema,
  locale: z.enum(SETUP_LOCALES).optional(),
});
export type AdminUserCreateInput = z.infer<typeof adminUserCreateInputSchema>;

/** Un enlace de un solo uso para fijar la contraseña. Se devuelve UNA vez: no se guarda ni se registra. */
export const adminPasswordLinkSchema = z.object({ url: z.string(), expiresAt: z.string() });
export type AdminPasswordLink = z.infer<typeof adminPasswordLinkSchema>;

export const adminUserCreatedSchema = z.object({ user: adminUserSchema, link: adminPasswordLinkSchema });
export type AdminUserCreated = z.infer<typeof adminUserCreatedSchema>;

/** Nombre de un perfil de Hermes. */
export const CHAT_PROFILE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Un cambio por petición: así cada uno tiene su confirmación y su rastro. */
export const adminUserUpdateInputSchema = z
  .object({
    disabled: z.boolean().optional(),
    isInstanceAdmin: z.boolean().optional(),
    /** Solo `true`: quita el segundo factor a quien ha perdido el teléfono y los códigos. */
    removeTwoFactor: z.literal(true).optional(),
    /** @since 58 Perfil de Hermes que habla con esta persona; `null` deja de avisarla por Telegram. */
    chatProfile: z.string().trim().regex(CHAT_PROFILE_PATTERN).nullable().optional(),
  })
  .refine((value) => Object.values(value).filter((field) => field !== undefined).length === 1, { message: "indica un único cambio" });
export type AdminUserUpdateInput = z.infer<typeof adminUserUpdateInputSchema>;

export const adminUserUpdateOutputSchema = z.object({
  user: adminUserSchema,
  /** Lo que se ha cortado al aplicarlo. */
  revoked: z.object({ sessions: z.number().int(), devices: z.number().int(), apiKeys: z.number().int() }),
});
export type AdminUserUpdateOutput = z.infer<typeof adminUserUpdateOutputSchema>;

/** Dispositivo de otra persona: ni IP ni *tokens*. */
export const adminDeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  platform: openEnum(DEVICE_PLATFORMS),
  appVersion: z.string(),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminDevice = z.infer<typeof adminDeviceSchema>;

export const adminHouseholdSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: openEnum(HOUSEHOLD_TYPES),
  status: openEnum(HOUSEHOLD_STATUSES),
  /** Miembros activos, con y sin cuenta. */
  memberCount: z.number().int(),
  /** Bytes de los adjuntos sin borrar. */
  attachmentBytes: z.number().int(),
  /** Cuota propia, en MB; `null`: la de la instancia. */
  attachmentQuotaMb: z.number().int().nullable(),
  createdAt: z.string(),
  /** Solo en los personales, que se llaman todos igual: de quién es. */
  personalOf: z.object({ userId: z.string(), name: z.string() }).nullable(),
  /** @since 50 Cuándo se borrará, si está a la espera (RF-NUC-28). */
  removalDueAt: z.string().nullable().optional(),
});
export type AdminHousehold = z.infer<typeof adminHouseholdSchema>;

const quotaMbSchema = z.number().int().min(1).max(ATTACHMENT_QUOTA_MAX_MB).nullable();

export const adminHouseholdUpdateInputSchema = z.object({ attachmentQuotaMb: quotaMbSchema });

/** Ajustes que se cambian desde la web. */
export const instanceSettingsInputSchema = z.object({
  householdCreation: z.enum(HOUSEHOLD_CREATION_POLICIES),
  /** Cuota de los hogares sin cuota propia, en MB; `null`: sin límite. */
  defaultAttachmentQuotaMb: quotaMbSchema,
});
export type InstanceSettingsInput = z.infer<typeof instanceSettingsInputSchema>;

export const instanceSettingsSchema = z.object({
  householdCreation: openEnum(HOUSEHOLD_CREATION_POLICIES),
  defaultAttachmentQuotaMb: z.number().int().nullable(),
  /** Lo que se fija con variables de entorno, solo para verlo. Ningún secreto. */
  environment: z.object({
    instanceName: z.string(),
    /** `FOGARR_REGISTRATION` */
    registration: z.string(),
    maxMembers: z.number().int(),
    maxUploadMb: z.number().int(),
    disabledModules: z.array(z.string()),
  }),
});
export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;

export const adminBackupSchema = z.object({
  file: z.string(),
  kind: openEnum(BACKUP_KINDS),
  /** Versión de fogarr que la hizo (en `pre-migrate`, la anterior a la actualización). */
  version: z.string(),
  createdAt: z.string(),
  sizeBytes: z.number().int(),
  /** Lleva también los ficheros adjuntos (solo las que se hacen con `--with-attachments`). */
  includesAttachments: z.boolean(),
});
export type AdminBackup = z.infer<typeof adminBackupSchema>;

export const adminBackupsSchema = z.object({
  /** Copias terminadas que hay en la carpeta, la más reciente primero. */
  items: z.array(adminBackupSchema),
  /** Expresión cron de la automática, o `null` si está desactivada. */
  schedule: z.string().nullable(),
  timezone: z.string(),
  /** Cuántas automáticas se conservan. */
  keep: z.number().int(),
  /** Cuántas de las pedidas desde `/admin/backups` (`kind: "web"`) se conservan. */
  webKeep: z.number().int(),
  /** Resultado del último intento, también si falló; `null` si no ha habido ninguno. */
  last: z.object({ ok: z.boolean(), kind: openEnum(BACKUP_KINDS), at: z.string(), error: z.string().nullable() }).nullable(),
  /** Una copia pedida desde aquí y sin terminar. */
  pending: z.object({ requestedAt: z.string() }).nullable(),
});
export type AdminBackups = z.infer<typeof adminBackupsSchema>;

export const adminBackupRequestedSchema = z.object({ requestedAt: z.string() });

export const instanceStatusSchema = z.object({
  checkedAt: z.string(),
  checks: z.array(
    z.object({
      id: openEnum(STATUS_CHECK_IDS),
      level: openEnum(STATUS_LEVELS),
      reason: openEnum(STATUS_REASONS),
      params: z.record(z.string(), z.union([z.string(), z.number()])),
    }),
  ),
  /** Espacio en bytes; `null` lo que no se ha podido medir. */
  storage: z.object({
    freeBytes: z.number().nullable(),
    totalBytes: z.number().nullable(),
    attachmentBytes: z.number(),
    backupBytes: z.number().nullable(),
    databaseBytes: z.number(),
  }),
});
export type InstanceStatus = z.infer<typeof instanceStatusSchema>;

/** Qué falló al enviar un correo. El texto lo pone el cliente. Nunca lleva lo que dijo el servidor SMTP. */
export const MAIL_ERROR_CODES = ["CONNECTION", "TIMEOUT", "TLS", "AUTH", "SENDER_REJECTED", "RECIPIENT_REJECTED", "REJECTED", "UNEXPECTED"] as const;
export type MailErrorCode = (typeof MAIL_ERROR_CODES)[number];

export const adminMailTestOutputSchema = z.object({
  sent: z.boolean(),
  /** El correo de quien la pide: es el único destino posible. */
  to: z.string(),
  error: openEnum(MAIL_ERROR_CODES).nullable(),
});
export type AdminMailTestOutput = z.infer<typeof adminMailTestOutputSchema>;

/** Por qué Hermes no ha entregado un aviso. El texto lo pone el cliente. */
export const CHAT_ERROR_CODES = ["CONNECTION", "TIMEOUT", "NOT_FOUND", "BUSY", "DELIVERY", "WRONG_ROUTE", "REJECTED", "UNEXPECTED"] as const;
export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number];

export const adminChatTestOutputSchema = z.object({ sent: z.boolean(), error: openEnum(CHAT_ERROR_CODES).nullable() });
export type AdminChatTestOutput = z.infer<typeof adminChatTestOutputSchema>;

const FEATURE_DISABLED_CHAT = { status: 403, message: "Esta instancia no envía avisos a Hermes" } as const;
const LAST_ADMIN = { status: 409, message: "Tiene que quedar al menos un administrador activo" } as const;
const USER_DISABLED = { status: 409, message: "La cuenta está desactivada" } as const;

/**
 * Acción delicada sin una confirmación reciente en esta sesión. `data.method`: `password` (se confirma
 * con `adminConfirmation.confirm`) o `signIn` (la cuenta no tiene contraseña: se confirma volviendo a entrar).
 */
const CONFIRMATION_REQUIRED = { status: 403, message: "Hay que confirmar quién eres" } as const;

const SINCE = 44;

export const adminContract = {
  adminConfirmation: {
    confirm: base
      .meta({ admin: true, since: SINCE })
      .errors({ CONFIRMATION_REQUIRED, PASSWORD_INCORRECT: { status: 403, message: "La contraseña no es correcta" } })
      .route({ method: "POST", path: "/admin/confirmation", summary: "Confirma con la contraseña a quien administra: abre las acciones delicadas durante 10 minutos, solo en esta sesión" })
      .input(adminConfirmationInputSchema)
      .output(adminConfirmationOutputSchema),
  },
  adminUsers: {
    list: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "GET", path: "/admin/users", summary: "Cuentas de la instancia, por nombre" })
      .input(adminUserListInputSchema)
      .output(pageOf(adminUserSchema)),
    get: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "GET", path: "/admin/users/{userId}", summary: "Una cuenta de la instancia" })
      .input(userParams)
      .output(adminUserSchema),
    create: base
      .meta({ admin: true, since: SINCE })
      .errors({ CONFIRMATION_REQUIRED, EMAIL_TAKEN: { status: 409, message: "Ya hay una cuenta con ese correo" } })
      .route({ method: "POST", path: "/admin/users", successStatus: 201, summary: "Crea una cuenta y devuelve UNA vez el enlace para fijar su contraseña" })
      .input(adminUserCreateInputSchema)
      .output(adminUserCreatedSchema),
    update: base
      .meta({ admin: true, since: SINCE })
      .errors({ CONFIRMATION_REQUIRED, LAST_ADMIN, USER_DISABLED, CANNOT_DISABLE_SELF: { status: 409, message: "No puedes desactivar tu propia cuenta" }, FEATURE_DISABLED: FEATURE_DISABLED_CHAT, CHAT_PROFILE_TAKEN: { status: 409, message: "Otra cuenta ya usa ese perfil" } })
      .route({ method: "PATCH", path: "/admin/users/{userId}", summary: "Desactiva o reactiva una cuenta, concede o retira la administración, quita su segundo factor o fija su perfil de Hermes" })
      .input(userParams.and(adminUserUpdateInputSchema))
      .output(adminUserUpdateOutputSchema),
    createResetLink: base
      .meta({ admin: true, since: SINCE })
      .errors({ CONFIRMATION_REQUIRED, USER_DISABLED })
      .route({ method: "POST", path: "/admin/users/{userId}/reset-link", successStatus: 201, summary: "Genera un enlace de un solo uso para fijar la contraseña; se devuelve UNA vez" })
      .input(userParams)
      .output(adminPasswordLinkSchema),
    testChat: base
      .meta({ admin: true, since: 58 })
      .errors({ FEATURE_DISABLED: FEATURE_DISABLED_CHAT, CHAT_PROFILE_MISSING: { status: 409, message: "La cuenta no tiene un perfil asignado" } })
      .route({ method: "POST", path: "/admin/users/{userId}/chat-test", summary: "Envía ahora un aviso de prueba a esa persona por Telegram y dice si ha salido" })
      .input(userParams)
      .output(adminChatTestOutputSchema),
  },
  adminDevices: {
    list: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "GET", path: "/admin/users/{userId}/devices", summary: "Dispositivos vinculados de una cuenta" })
      .input(userParams)
      .output(pageOf(adminDeviceSchema)),
    revoke: base
      .meta({ admin: true, since: SINCE })
      .errors({ CONFIRMATION_REQUIRED })
      .route({ method: "DELETE", path: "/admin/users/{userId}/devices/{deviceId}", summary: "Desvincula un dispositivo de una cuenta" })
      .input(userParams.extend({ deviceId: idParam }))
      .output(z.object({ id: z.string(), revoked: z.literal(true) })),
  },
  adminHouseholds: {
    list: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "GET", path: "/admin/households", summary: "Hogares de la instancia, el más reciente primero; nada de su contenido" })
      .input(pageQuerySchema)
      .output(pageOf(adminHouseholdSchema)),
    update: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "PATCH", path: "/admin/households/{targetHouseholdId}", summary: "Fija o quita la cuota de adjuntos de un hogar" })
      // `targetHouseholdId`, no `householdId`: esta ruta NO resuelve el contexto de ese hogar.
      .input(z.object({ targetHouseholdId: idParam }).extend(adminHouseholdUpdateInputSchema.shape))
      .output(adminHouseholdSchema),
  },
  adminSettings: {
    get: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "GET", path: "/admin/settings", summary: "Ajustes de la instancia" })
      .input(z.object({}))
      .output(instanceSettingsSchema),
    set: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "PUT", path: "/admin/settings", summary: "Cambia los ajustes de la instancia" })
      .input(instanceSettingsInputSchema)
      .output(instanceSettingsSchema),
  },
  adminBackups: {
    list: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "GET", path: "/admin/backups", summary: "Copias de seguridad que hay y resultado de la última. No se descargan" })
      .input(z.object({}))
      .output(adminBackupsSchema),
    run: base
      .meta({ admin: true, since: SINCE })
      .errors({
        BACKUP_IN_PROGRESS: { status: 409, message: "Ya hay una copia en marcha" },
        WORKER_UNAVAILABLE: { status: 409, message: "La cola de trabajos no está en marcha" },
      })
      .route({ method: "POST", path: "/admin/backups", successStatus: 202, summary: "Pide una copia de la base de datos; la hace el trabajador" })
      .input(z.object({}).optional())
      .output(adminBackupRequestedSchema),
  },
  adminMail: {
    test: base
      .meta({ admin: true, since: 49 })
      .errors({ FEATURE_DISABLED: { status: 403, message: "Esta instancia no envía correo" } })
      .route({ method: "POST", path: "/admin/mail/test", summary: "Envía ahora un correo de prueba a quien lo pide y dice si ha salido" })
      .input(z.object({}).optional())
      .output(adminMailTestOutputSchema),
  },
  adminStatus: {
    get: base
      .meta({ admin: true, since: SINCE })
      .route({ method: "GET", path: "/admin/status", summary: "Estado del sistema: qué funciona, qué no y por qué. Ningún secreto" })
      .input(z.object({}))
      .output(instanceStatusSchema),
  },
};
