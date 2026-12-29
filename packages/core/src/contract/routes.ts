import { z } from "zod";
import { adminContract } from "./admin";
import {
  accountRemovalCheckSchema,
  accountRemoveInputSchema,
  accountRemoveOutputSchema,
  householdRemoveInputSchema,
  householdPendingRemovalSchema,
  householdRemoveOutputSchema,
  householdRestoreOutputSchema,
  householdSetTypeInputSchema,
  householdTransferInputSchema,
  securityEventListInputSchema,
  securityEventSchema,
  sessionRemoveOthersOutputSchema,
  sessionRemoveOutputSchema,
  sessionSchema,
} from "./account";
import { base, householdParams, householdRoute } from "./base";
import { pageOf } from "./pagination";
import { COST_ALLOCATION_ERRORS } from "../kernel/cost-policy";
import {
  archiveEntrySchema,
  contactCreateInputSchema,
  contactListInputSchema,
  contactRemoveOutputSchema,
  contactSchema,
  contactUpdateInputSchema,
  contactUsagesSchema,
  documentCreateInputSchema,
  documentListInputSchema,
  documentRemoveOutputSchema,
  documentSchema,
  documentUpdateInputSchema,
} from "./directory";
import {
  accountSecuritySchema,
  activityEntrySchema,
  apiKeyCreatedSchema,
  apiKeyCreateInputSchema,
  apiKeyRemoveOutputSchema,
  apiKeySchema,
  activityListInputSchema,
  attachmentContentInputSchema,
  attachmentContentOutputSchema,
  attachmentListInputSchema,
  attachmentRemoveOutputSchema,
  attachmentSchema,
  attachmentUploadInputSchema,
  calendarListInputSchema,
  searchQueryInputSchema,
  searchQueryOutputSchema,
  calendarListOutputSchema,
  changePasswordInputSchema,
  changePasswordOutputSchema,
  emailChangeInputSchema,
  emailConfirmInputSchema,
  emailConfirmOutputSchema,
  emailLinkRequestOutputSchema,
  costAllocateInputSchema,
  costDeallocateInputSchema,
  costLinkInputSchema,
  costLinkOutputSchema,
  listProposalAcceptInputSchema,
  listProposalAcceptOutputSchema,
  listProposalListInputSchema,
  listProposalListOutputSchema,
  listProposalSchema,
  costListInputSchema,
  costSchema,
  costSummarySchema,
  costSimilarInputSchema,
  costTargetListInputSchema,
  similarCostSchema,
  recoveryCodesOutputSchema,
  ssoUnlinkInputSchema,
  ssoUnlinkOutputSchema,
  twoFactorConfirmInputSchema,
  twoFactorConfirmOutputSchema,
  twoFactorDisableOutputSchema,
  twoFactorProofInputSchema,
  twoFactorStartInputSchema,
  twoFactorStartOutputSchema,
  deviceCredentialsSchema,
  deviceRemoveOutputSchema,
  deviceSchema,
  deviceTokenInputSchema,
  entityResolveInputSchema,
  resolvedEntitySchema,
  householdCreateInputSchema,
  householdDetailSchema,
  householdExportCurrentSchema,
  householdExportDownloadSchema,
  householdExportSchema,
  householdModuleSchema,
  householdSetStatusInputSchema,
  householdSummarySchema,
  householdUpdateInputSchema,
  inviteClaimInputSchema,
  inviteClaimSchema,
  inviteCreatedSchema,
  inviteCreateInputSchema,
  invitePreviewInputSchema,
  invitePreviewSchema,
  inviteSchema,
  memberCreateInputSchema,
  memberListInputSchema,
  memberRemoveInputSchema,
  memberRemoveOutputSchema,
  memberPreferencesInputSchema,
  memberPreferencesSchema,
  memberSchema,
  memberUpdateInputSchema,
  meSchema,
  meUpdateInputSchema,
  moduleSetInputSchema,
  notificationListInputSchema,
  notificationMarkReadInputSchema,
  notificationMarkReadOutputSchema,
  notificationSchema,
  notificationUnreadCountSchema,
  pairingCreatedSchema,
  pairingCreateInputSchema,
  passwordResetCompleteInputSchema,
  passwordResetCompleteOutputSchema,
  passwordResetRequestInputSchema,
  passwordResetRequestOutputSchema,
  householdNotificationPreferencesSchema,
  notificationPreferencesSchema,
  notificationPreferencesSetInputSchema,
  pushTokenInputSchema,
  pushTokenOutputSchema,
  registerInputSchema,
  reminderClosedSchema,
  reminderCompleteInputSchema,
  reminderCreateInputSchema,
  reminderListInputSchema,
  reminderRemoveOutputSchema,
  reminderSchema,
  reminderSnoozeInputSchema,
  reminderUpdateInputSchema,
  registerOutputSchema,
  serverMetaSchema,
  firstStepsSchema,
  setupCheckCodeInputSchema,
  setupCheckCodeOutputSchema,
  setupRunInputSchema,
  setupRunOutputSchema,
  setupStatusSchema,
  syncPageSchema,
  syncPullInputSchema,
  testPushOutputSchema,
} from "./schemas";

/**
 * Rutas del núcleo. El esqueleto define solo las que ya están implementadas de extremo
 * a extremo (un procedimiento del contrato sin implementar no compila en el servidor).
 *
 * TODO(core): añadir, al implementar cada servicio, el resto de procedimientos de
 * docs/spec/01-nucleo.md, apartado 5: `members.leaveCheck/…ModuleAccess/setPreferences`,
 * `modules.…Settings`, `attachments.link/unlink`, `calendar`,
 * `sync`, `realtime`.
 */

/** El tipo de hogar no admite la operación (RF-NUC-20). */
const POLICY_NOT_ALLOWED = { status: 409, message: "Este tipo de hogar no lo permite" } as const;
/** Siempre queda al menos un propietario activo (RF-NUC-35). */
const LAST_OWNER = { status: 409, message: "El hogar no puede quedarse sin propietario" } as const;

/** El hogar ha alcanzado el tope de miembros activos (RF-NUC-31). */
const HOUSEHOLD_FULL = { status: 409, message: "El hogar ha alcanzado el máximo de miembros" } as const;

/** `FOGARR_DEVICE_PAIRING=off` (RF-NUC-153). */
const PASSWORD_INCORRECT = { status: 403, message: "La contraseña actual no es correcta" } as const;
/** Hay que demostrar quién eres (RF-NUC-17 y RF-NUC-28). `data`: `confirmationRequiredDataSchema`. */
const CONFIRMATION_REQUIRED = { status: 403, message: "Hay que confirmar quién eres" } as const;
/** Una invitación para una ficha que ya tiene cuenta (RF-NUC-33). */
const MEMBER_ALREADY_CLAIMED = { status: 409, message: "Ese miembro ya tiene una cuenta" } as const;
const PASSWORD_NOT_SET = { status: 409, message: "Esta cuenta no tiene contraseña" } as const;
const TWO_FACTOR_CODE_INVALID = { status: 403, message: "El código no es correcto o ya se ha usado" } as const;
const TWO_FACTOR_NOT_ENABLED = { status: 409, message: "El segundo factor no está activo" } as const;
const FEATURE_DISABLED = { status: 403, message: "Función no disponible" } as const;

/** Ya está hecho, omitido o cancelado (RF-NUC-83). */
/** Se completa registrando lo que se hizo (RF-NUC-175). `data`: `{ path }`, el formulario, o `null`. */
const REMINDER_NEEDS_RECORD = { status: 409, message: "Este recordatorio se cierra al registrar lo que se hizo" } as const;
/** Omitirlo dejaría pendiente lo que recuerda sin que nadie avise (RF-NUC-175 e). */
const REMINDER_NOT_SKIPPABLE = { status: 409, message: "Este recordatorio no se puede omitir" } as const;
const REMINDER_NOT_PENDING = { status: 409, message: "El recordatorio ya no está pendiente" } as const;
/** Lo creó un módulo: se cambia desde su entidad (RF-NUC-84). */
const REMINDER_NOT_MANUAL = { status: 409, message: "Este recordatorio se gestiona desde su módulo" } as const;

const memberParams = householdParams.extend({ memberId: z.string().min(1).max(64) });
const inviteParams = householdParams.extend({ inviteId: z.string().min(1).max(64) });
const moduleParams = householdParams.extend({ moduleId: z.string().min(1).max(64) });
const attachmentParams = householdParams.extend({ attachmentId: z.string().min(1).max(64) });
const exportParams = householdParams.extend({ exportId: z.string().min(1).max(64) });
const notificationParams = householdParams.extend({ notificationId: z.string().min(1).max(64) });
const reminderParams = householdParams.extend({ reminderId: z.string().min(1).max(64) });
const listProposalParams = householdParams.extend({ proposalId: z.string().min(1).max(64) });
/** Otro miembro ya la aceptó o la descartó (RF-NUC-171 c). `data`: `listProposalDecidedDataSchema`. */
const PROPOSAL_ALREADY_DECIDED = { status: 409, message: "Esta propuesta ya se ha decidido" } as const;
/** Errores de Listas al añadir el elemento (RF-LIS-36 CA4): la propuesta sigue pendiente. */
const LIST_NOT_FOUND = { status: 404, message: "Lista no encontrada" } as const;
const ITEM_LIMIT_REACHED = { status: 422, message: "La lista ha alcanzado el máximo de elementos" } as const;
const contactParams = householdParams.extend({ contactId: z.string().min(1).max(64) });
const documentParams = householdParams.extend({ documentId: z.string().min(1).max(64) });


export const coreContract = {
  meta: {
    get: base
      .meta({ public: true, since: 1 })
      .route({ method: "GET", path: "/meta", summary: "Identidad del servidor y versiones" })
      .input(z.object({}))
      .output(serverMetaSchema),
  },
  setup: {
    status: base
      .meta({ public: true, since: 2 })
      .route({ method: "GET", path: "/setup", summary: "¿Falta completar el asistente de instalación?" })
      .input(z.object({}))
      .output(setupStatusSchema),
    // Comprueba el código en el primer paso, sin crear nada; cuenta para el mismo límite que `run`.
    checkCode: base
      .meta({ public: true, since: 45 })
      .errors({ SETUP_TOKEN_REQUIRED: { status: 403, message: "Hace falta el código de instalación" } })
      .route({ method: "POST", path: "/setup/code", summary: "Comprueba el código de instalación" })
      .input(setupCheckCodeInputSchema)
      .output(setupCheckCodeOutputSchema),
    run: base
      .meta({ public: true, since: 2 })
      .errors({
        SETUP_ALREADY_DONE: { status: 409, message: "La instalación ya se ha completado" },
        SETUP_TOKEN_REQUIRED: { status: 403, message: "Hace falta el código de instalación" },
      })
      .route({
        method: "POST",
        path: "/setup",
        successStatus: 201,
        summary: "Crea el administrador de la instancia, su hogar personal y su primer hogar, e inicia sesión",
      })
      .input(setupRunInputSchema)
      .output(setupRunOutputSchema),
  },
  me: {
    // Ruta de cuenta: exige un actor autenticado y no lleva hogar ni permiso de hogar.
    get: base
      .meta({ since: 2 })
      .route({ method: "GET", path: "/me", summary: "Usuario de la sesión y sus hogares" })
      .input(z.object({}))
      .output(meSchema),
    // Solo la cuenta del actor: la ruta no lleva identificador de usuario.
    update: base
      .meta({ since: 5 })
      .route({ method: "PATCH", path: "/me", summary: "Cambia el nombre, el avatar (un emoji o una imagen) o el idioma de mi cuenta" })
      .input(meUpdateInputSchema)
      .output(meSchema),
    // Exige SESIÓN WEB (ni dispositivo ni clave de API) y la contraseña actual (RF-NUC-13).
    changePassword: base
      .meta({ since: 5 })
      .errors({ PASSWORD_INCORRECT: { status: 403, message: "La contraseña actual no es correcta" } })
      .route({ method: "POST", path: "/me/password", summary: "Cambia mi contraseña y cierra el resto de mis sesiones" })
      .input(changePasswordInputSchema)
      .output(changePasswordOutputSchema),
    // Exige SESIÓN WEB: qué protege mi cuenta (contraseña, segundo factor, SSO).
    security: base
      .meta({ since: 28 })
      .route({ method: "GET", path: "/me/security", summary: "Estado de la seguridad de mi cuenta: contraseña, segundo factor y SSO" })
      .input(z.object({}))
      .output(accountSecuritySchema),
    // Las tres exigen SESIÓN WEB (RF-NUC-176 y RF-NUC-177). Los enlaces solo salen por correo.
    sendEmailVerification: base
      .meta({ since: 57 })
      .errors({ FEATURE_DISABLED })
      .route({ method: "POST", path: "/me/email/verification", successStatus: 202, summary: "Envía a mi correo un enlace para verificarlo" })
      .input(z.object({}))
      .output(emailLinkRequestOutputSchema),
    changeEmail: base
      .meta({ since: 57 })
      .errors({ FEATURE_DISABLED, PASSWORD_INCORRECT, CONFIRMATION_REQUIRED, EMAIL_UNCHANGED: { status: 409, message: "Ese ya es el correo de tu cuenta" } })
      .route({ method: "POST", path: "/me/email", successStatus: 202, summary: "Pide cambiar mi correo: no cambia hasta abrir el enlace que llega al nuevo; la respuesta no dice si es de otra cuenta" })
      .input(emailChangeInputSchema)
      .output(emailLinkRequestOutputSchema),
    // El enlace solo vale con la sesión de SU cuenta; cualquier otro caso responde lo mismo.
    confirmEmail: base
      .meta({ since: 57 })
      .errors({ EMAIL_LINK_INVALID: { status: 403, message: "El enlace no es válido o ha caducado" } })
      .route({ method: "POST", path: "/me/email/confirm", summary: "Usa el enlace de un solo uso que verifica o cambia mi correo" })
      .input(emailConfirmInputSchema)
      .output(emailConfirmOutputSchema),
    // Exige SESIÓN WEB. Historial de seguridad de mi cuenta, lo más reciente primero (RF-NUC-156).
    securityEvents: base
      .meta({ since: 47 })
      .route({ method: "GET", path: "/me/security-events", summary: "Historial de seguridad de mi cuenta" })
      .input(securityEventListInputSchema)
      .output(pageOf(securityEventSchema)),
    removalCheck: base
      .meta({ since: 47 })
      .route({ method: "GET", path: "/me/removal-check", summary: "Qué pasaría al borrar mi cuenta y qué lo impide; no cambia nada" })
      .input(z.object({}))
      .output(accountRemovalCheckSchema),
    // Exige SESIÓN WEB y la contraseña (o, sin ella, haber entrado hace poco). No se deshace.
    remove: base
      .meta({ since: 47 })
      .errors({
        PASSWORD_INCORRECT,
        CONFIRMATION_REQUIRED,
        // `data`: `{ households: [{ id, name }] }`.
        SOLE_OWNER: { status: 409, message: "Eres la única persona propietaria de algún hogar" },
        LAST_ADMIN: { status: 409, message: "Tiene que quedar al menos una persona que administre la instalación" },
      })
      .route({ method: "DELETE", path: "/me", summary: "Borra mi cuenta y mi hogar personal; en los hogares compartidos queda mi ficha, sin cuenta" })
      .input(accountRemoveInputSchema)
      .output(accountRemoveOutputSchema),
  },
  // Sesiones web abiertas de mi cuenta (RF-NUC-14). Exigen SESIÓN WEB; los dispositivos van en `devices`.
  sessions: {
    list: base
      .meta({ since: 47 })
      .route({ method: "GET", path: "/me/sessions", summary: "Mis sesiones web abiertas" })
      .input(z.object({}))
      .output(pageOf(sessionSchema)),
    // La de otra persona, o la propia que hace la petición: 404 y 409.
    remove: base
      .meta({ since: 47 })
      .errors({ CURRENT_SESSION: { status: 409, message: "Esta es la sesión que estás usando: cierra la sesión" } })
      .route({ method: "DELETE", path: "/me/sessions/{sessionId}", summary: "Cierra otra de mis sesiones; su siguiente petición recibe 401" })
      .input(z.object({ sessionId: z.string().min(1).max(64) }))
      .output(sessionRemoveOutputSchema),
    removeOthers: base
      .meta({ since: 47 })
      .route({ method: "POST", path: "/me/sessions/revoke-others", summary: "Cierra todas mis sesiones menos esta" })
      .input(z.object({}))
      .output(sessionRemoveOthersOutputSchema),
  },
  // Segundo factor TOTP (RF-NUC-15). Todas exigen SESIÓN WEB: ni un dispositivo ni una clave
  // de API lo gestionan. El segundo paso del inicio de sesión NO va aquí: es de `/api/auth/*`.
  twoFactor: {
    start: base
      .meta({ since: 28 })
      .errors({ PASSWORD_INCORRECT, PASSWORD_NOT_SET, TWO_FACTOR_ALREADY_ENABLED: { status: 409, message: "El segundo factor ya está activo" } })
      .route({ method: "POST", path: "/me/two-factor", successStatus: 201, summary: "Genera el secreto del segundo factor; no lo activa hasta confirmar un código" })
      .input(twoFactorStartInputSchema)
      .output(twoFactorStartOutputSchema),
    confirm: base
      .meta({ since: 28 })
      .errors({ TWO_FACTOR_CODE_INVALID, TWO_FACTOR_NOT_STARTED: { status: 409, message: "No hay ninguna activación pendiente" } })
      .route({
        method: "POST",
        path: "/me/two-factor/confirm",
        summary: "Activa el segundo factor con un código, cierra el resto de mis sesiones y devuelve UNA vez los códigos de recuperación",
      })
      .input(twoFactorConfirmInputSchema)
      .output(twoFactorConfirmOutputSchema),
    disable: base
      .meta({ since: 28 })
      .errors({ PASSWORD_INCORRECT, TWO_FACTOR_CODE_INVALID, TWO_FACTOR_NOT_ENABLED })
      .route({ method: "POST", path: "/me/two-factor/disable", summary: "Desactiva el segundo factor con la contraseña y un código" })
      .input(twoFactorProofInputSchema)
      .output(twoFactorDisableOutputSchema),
    regenerateRecoveryCodes: base
      .meta({ since: 28 })
      .errors({ PASSWORD_INCORRECT, TWO_FACTOR_CODE_INVALID, TWO_FACTOR_NOT_ENABLED })
      .route({ method: "POST", path: "/me/two-factor/recovery-codes", summary: "Sustituye mis códigos de recuperación; los nuevos se devuelven UNA sola vez" })
      .input(twoFactorProofInputSchema)
      .output(recoveryCodesOutputSchema),
  },
  // Vínculo de mi cuenta con el proveedor de SSO (RF-NUC-16). Vincular es una redirección
  // (`POST /api/auth/link-social`); desvincular exige la contraseña, para no quedarse fuera.
  sso: {
    unlink: base
      .meta({ since: 28 })
      .errors({ PASSWORD_INCORRECT, PASSWORD_NOT_SET, SSO_NOT_LINKED: { status: 409, message: "Tu cuenta no está vinculada" } })
      .route({ method: "POST", path: "/me/sso/unlink", summary: "Desvincula mi cuenta del proveedor de SSO" })
      .input(ssoUnlinkInputSchema)
      .output(ssoUnlinkOutputSchema),
  },
  passwordReset: {
    // Pública y solo web: quien la usa ha perdido el acceso. El enlace lo genera quien
    // administra el servidor (`fogarr user reset-password`); la respuesta a un enlace que no
    // sirve es siempre la misma.
    complete: base
      .meta({ public: true, since: 5 })
      .errors({ RESET_LINK_INVALID: { status: 403, message: "El enlace no es válido o ha caducado" } })
      .route({
        method: "POST",
        path: "/password-reset",
        summary: "Fija una contraseña nueva con un enlace de un solo uso y cierra todas las sesiones; no abre sesión",
      })
      .input(passwordResetCompleteInputSchema)
      .output(passwordResetCompleteOutputSchema),
    // Pública. Responde lo mismo, y sin esperar a nada que dependa de ello, exista o no la cuenta.
    request: base
      .meta({ public: true, since: 49 })
      .errors({ FEATURE_DISABLED })
      .route({ method: "POST", path: "/password-reset/request", successStatus: 202, summary: "«He olvidado la contraseña»: envía un enlace por correo si la cuenta existe; la respuesta no lo dice" })
      .input(passwordResetRequestInputSchema)
      .output(passwordResetRequestOutputSchema),
  },
  // Mis preferencias de avisos (RF-NUC-94). Sesión web o dispositivo; con una clave de API, solo leer.
  notificationPreferences: {
    get: base
      .meta({ since: 49 })
      .route({ method: "GET", path: "/me/notification-preferences", summary: "Mis preferencias de avisos, por hogar" })
      .input(z.object({}))
      .output(notificationPreferencesSchema),
    set: base
      .meta({ since: 49 })
      .route({ method: "PUT", path: "/me/notification-preferences", summary: "Cambia mis preferencias de avisos en un hogar" })
      .input(notificationPreferencesSetInputSchema)
      .output(householdNotificationPreferencesSchema),
  },
  devices: {
    // Exige SESIÓN WEB (ni dispositivo ni clave de API): un dispositivo no empareja otros.
    // Sin entrada, el código es el del QR (RF-NUC-154); con reto PKCE, el de `/pair` (RF-NUC-153).
    createPairing: base
      .meta({ since: 7 })
      .errors({ FEATURE_DISABLED })
      .route({
        method: "POST",
        path: "/devices/pairings",
        successStatus: 201,
        summary: "Crea un código de emparejamiento de un solo uso (5 minutos); se devuelve una sola vez",
      })
      .input(pairingCreateInputSchema)
      .output(pairingCreatedSchema),
    // Pública: quien la llama todavía no tiene credencial (o la suya ha caducado). No usa
    // cookies. Un código que no sirve, por el motivo que sea, responde siempre lo mismo.
    token: base
      .meta({ public: true, since: 7 })
      .errors({
        FEATURE_DISABLED,
        PAIRING_CODE_INVALID: { status: 403, message: "El código no es válido o ha caducado" },
      })
      .route({
        method: "POST",
        path: "/devices/token",
        summary: "Canjea un código de emparejamiento o renueva las credenciales de un dispositivo",
      })
      .input(deviceTokenInputSchema)
      .output(deviceCredentialsSchema),
    list: base
      .meta({ since: 7 })
      .route({ method: "GET", path: "/me/devices", summary: "Mis dispositivos emparejados; nunca los tokens" })
      .input(z.object({}))
      .output(pageOf(deviceSchema)),
    // Solo con credencial de DISPOSITIVO: «Desvincular este dispositivo».
    removeCurrent: base
      .meta({ since: 7 })
      .route({ method: "DELETE", path: "/me/devices/current", summary: "Desvincula el dispositivo que hace la petición" })
      // Un DELETE sin cuerpo ni parámetros llega sin entrada.
      .input(z.object({}).optional())
      .output(deviceRemoveOutputSchema),
    remove: base
      .meta({ since: 7 })
      .route({ method: "DELETE", path: "/me/devices/{deviceId}", summary: "Desvincula uno de mis dispositivos" })
      .input(z.object({ deviceId: z.string().min(1).max(64) }))
      .output(deviceRemoveOutputSchema),
    // Solo con credencial de DISPOSITIVO (RF-NUC-91 a). El *token* es secreto: no se devuelve.
    setPushToken: base
      .meta({ since: 18 })
      .errors({ FEATURE_DISABLED })
      .route({ method: "PUT", path: "/me/devices/current/push-token", summary: "Registra el token push del dispositivo que hace la petición" })
      .input(pushTokenInputSchema)
      .output(pushTokenOutputSchema),
    clearPushToken: base
      .meta({ since: 18 })
      .route({ method: "DELETE", path: "/me/devices/current/push-token", summary: "Borra el token push del dispositivo que hace la petición" })
      .input(z.object({}).optional())
      .output(pushTokenOutputSchema),
    // Sesión web o dispositivo; solo mis dispositivos (el de otra persona, 404).
    testPush: base
      .meta({ since: 18 })
      .errors({ FEATURE_DISABLED, PUSH_NOT_ENABLED: { status: 409, message: "Ese dispositivo no tiene los avisos activados" } })
      .route({
        method: "POST",
        path: "/me/devices/{deviceId}/test-push",
        successStatus: 202,
        summary: "Envía un aviso de prueba a uno de mis dispositivos (en segundo plano)",
      })
      .input(z.object({ deviceId: z.string().min(1).max(64) }))
      .output(testPushOutputSchema),
  },
  // Claves de API personales (RF-NUC-140). Las tres exigen SESIÓN WEB: ni una clave ni una
  // credencial de dispositivo las gestionan. La clave de otra persona responde 404, igual
  // que una que no existe.
  apiKeys: {
    list: base
      .meta({ since: 11 })
      .route({ method: "GET", path: "/me/api-keys", summary: "Mis claves de API sin revocar; nunca la clave ni su hash" })
      .input(z.object({}))
      .output(pageOf(apiKeySchema)),
    create: base
      .meta({ since: 11 })
      .errors({ API_KEY_LIMIT: { status: 409, message: "Has alcanzado el máximo de claves de API" } })
      .route({
        method: "POST",
        path: "/me/api-keys",
        successStatus: 201,
        summary: "Crea una clave de API; la clave en claro se devuelve UNA sola vez",
      })
      .input(apiKeyCreateInputSchema)
      .output(apiKeyCreatedSchema),
    remove: base
      .meta({ since: 11 })
      .route({ method: "DELETE", path: "/me/api-keys/{keyId}", summary: "Revoca una de mis claves de API" })
      .input(z.object({ keyId: z.string().min(1).max(64) }))
      .output(apiKeyRemoveOutputSchema),
  },
  households: {
    // Rutas de cuenta: los hogares del actor. No hay hogar del que pedir permiso.
    list: base
      .meta({ since: 3 })
      .route({ method: "GET", path: "/households", summary: "Hogares en los que soy miembro activo" })
      .input(z.object({}))
      .output(pageOf(householdSummarySchema)),
    create: base
      .meta({ since: 3 })
      .errors({ FEATURE_DISABLED })
      .route({ method: "POST", path: "/households", successStatus: 201, summary: "Crea un hogar; quien lo crea queda como propietario" })
      .input(householdCreateInputSchema)
      .output(householdSummarySchema),
    get: base
      .meta({ module: "core", permission: "core.household.read", since: 1 })
      .route({ method: "GET", path: householdRoute(""), summary: "Hogar, miembro, módulos y permisos" })
      .input(householdParams)
      .output(householdDetailSchema),
    update: base
      .meta({ module: "core", permission: "core.household.update", since: 3 })
      .route({ method: "PATCH", path: householdRoute(""), summary: "Cambia el nombre, la zona horaria, el idioma o el icono" })
      .input(householdParams.extend(householdUpdateInputSchema.shape))
      .output(householdDetailSchema),
    setStatus: base
      .meta({ module: "core", permission: "core.household.archive", since: 3 })
      .errors({
        INVALID_TRANSITION: { status: 409, message: "Cambio de estado no válido" },
        POLICY_NOT_ALLOWED,
      })
      .route({ method: "POST", path: householdRoute("/status"), summary: "Cambia el estado del hogar: activo, saldando cuentas o archivado" })
      .input(householdParams.extend(householdSetStatusInputSchema.shape))
      .output(householdDetailSchema),
    setType: base
      .meta({ module: "core", permission: "core.household.archive", since: 47 })
      .errors({ INVALID_TYPE_CHANGE: { status: 409, message: "Un grupo puede pasar a hogar; ningún otro cambio es posible" } })
      .route({ method: "POST", path: householdRoute("/type"), summary: "Convierte un grupo en hogar; no activa ningún módulo" })
      .input(householdParams.extend(householdSetTypeInputSchema.shape))
      .output(householdDetailSchema),
    transferOwnership: base
      .meta({ module: "core", permission: "core.household.transferOwnership", since: 47 })
      .errors({ POLICY_NOT_ALLOWED, PASSWORD_INCORRECT, CONFIRMATION_REQUIRED })
      .route({ method: "POST", path: householdRoute("/transfer-ownership"), summary: "Pasa la propiedad a otro miembro con cuenta, con la contraseña y sesión web; quien la cede queda como ADMIN" })
      .input(householdParams.extend(householdTransferInputSchema.shape))
      .output(householdDetailSchema),
    // Exige SESIÓN WEB, el nombre escrito y la contraseña. Vale también archivado. Lo
    // cierra ya para todos; se borra a los 7 días (`householdRemovals`).
    remove: base
      .meta({ module: "core", permission: "core.household.delete", since: 47 })
      .errors({
        POLICY_NOT_ALLOWED,
        PASSWORD_INCORRECT,
        CONFIRMATION_REQUIRED,
        CONFIRM_NAME_MISMATCH: { status: 422, message: "El nombre escrito no es el del hogar" },
      })
      .route({ method: "DELETE", path: householdRoute(""), summary: "Cierra el hogar para todos y lo borra a los 7 días, con sus datos y ficheros" })
      .input(householdParams.extend(householdRemoveInputSchema.shape))
      .output(householdRemoveOutputSchema),
  },
  // Hogares a la espera de borrarse. Solo con sesión web, y solo los ven sus propietarios: para lo
  // demás no existen, así que no van en `households.list` ni resuelven el contexto de hogar.
  householdRemovals: {
    list: base
      .meta({ since: 50 })
      .route({ method: "GET", path: "/household-removals", summary: "Hogares míos a la espera de borrarse" })
      .input(z.object({}))
      .output(pageOf(householdPendingRemovalSchema)),
    restore: base
      .meta({ since: 50 })
      .route({ method: "POST", path: "/household-removals/{targetHouseholdId}/restore", summary: "Recupera un hogar a la espera de borrarse, tal como estaba" })
      .input(z.object({ targetHouseholdId: z.string().min(1).max(64) }))
      .output(householdRestoreOutputSchema),
  },
  // Tarjeta «Primeros pasos» de MI miembro en el hogar (RF-NUC-04). Cerrarla es una preferencia
  // propia: vale con ser miembro, también con el hogar archivado, y repetirla es inocuo.
  firstSteps: {
    get: base
      .meta({ module: "core", permission: "core.household.read", since: 45 })
      .route({ method: "GET", path: householdRoute("/first-steps"), summary: "Mis primeros pasos en el hogar y cuáles están hechos" })
      .input(householdParams)
      .output(firstStepsSchema),
    close: base
      .meta({ module: "core", permission: "core.household.read", since: 45 })
      .route({ method: "POST", path: householdRoute("/first-steps/close"), summary: "Cierra para siempre mi tarjeta de primeros pasos en este hogar" })
      .input(householdParams)
      .output(firstStepsSchema),
  },
  members: {
    list: base
      .meta({ module: "core", permission: "core.household.read", since: 3 })
      .route({ method: "GET", path: householdRoute("/members"), summary: "Miembros del hogar, por antigüedad" })
      .input(householdParams.extend(memberListInputSchema.shape))
      .output(pageOf(memberSchema)),
    create: base
      .meta({ module: "core", permission: "core.member.createManaged", since: 3 })
      .errors({
        POLICY_NOT_ALLOWED,
        HOUSEHOLD_FULL,
      })
      .route({ method: "POST", path: householdRoute("/members"), successStatus: 201, summary: "Añade un miembro sin cuenta" })
      .input(householdParams.extend(memberCreateInputSchema.shape))
      .output(memberSchema),
    // «Propio, o `core.member.manage`»: la guarda solo exige ser miembro; el servicio decide
    // según de quién sea la ficha y qué se cambie.
    update: base
      .meta({ module: "core", permission: "core.household.read", since: 3 })
      .errors({ POLICY_NOT_ALLOWED, LAST_OWNER, PASSWORD_INCORRECT, CONFIRMATION_REQUIRED })
      .route({ method: "PATCH", path: householdRoute("/members/{memberId}"), summary: "Cambia el nombre o el rol de un miembro" })
      .input(memberParams.extend(memberUpdateInputSchema.shape))
      .output(memberSchema),
    // Propio = salir del hogar (también archivado); ajeno = expulsar (`core.member.manage`).
    remove: base
      .meta({ module: "core", permission: "core.household.read", since: 3 })
      .errors({ POLICY_NOT_ALLOWED, LAST_OWNER, PASSWORD_INCORRECT, CONFIRMATION_REQUIRED })
      .route({ method: "DELETE", path: householdRoute("/members/{memberId}"), summary: "Salir del hogar o expulsar a un miembro" })
      .input(memberParams.extend(memberRemoveInputSchema.shape))
      .output(memberRemoveOutputSchema),
    // Preferencia personal: solo la mía, también con el hogar archivado. Escribe con un permiso de
    // lectura, así que el servicio exige `requireWritingActor`.
    setPreferences: base
      .meta({ module: "core", permission: "core.household.read", since: 54 })
      .route({ method: "PUT", path: householdRoute("/members/{memberId}/preferences"), summary: "Mi panel (orden y widgets ocultos) y los módulos de mi barra inferior" })
      .input(memberParams.extend(memberPreferencesInputSchema.shape))
      .output(memberPreferencesSchema),
  },
  invites: {
    // Listar y revocar valen también con el hogar archivado (RF-NUC-46), y `core.member.invite`
    // es un permiso de escritura: la guarda solo exige ser miembro y el servicio comprueba el
    // permiso sin la condición del estado del hogar.
    list: base
      .meta({ module: "core", permission: "core.household.read", since: 4 })
      .route({ method: "GET", path: householdRoute("/invites"), summary: "Invitaciones del hogar; nunca el token" })
      .input(householdParams)
      .output(pageOf(inviteSchema)),
    create: base
      .meta({ module: "core", permission: "core.member.invite", since: 4 })
      .errors({ POLICY_NOT_ALLOWED, MEMBER_ALREADY_CLAIMED, FEATURE_DISABLED })
      .route({
        method: "POST",
        path: householdRoute("/invites"),
        successStatus: 201,
        summary: "Crea un enlace de invitación; el token se devuelve una sola vez",
      })
      .input(householdParams.extend(inviteCreateInputSchema.shape))
      .output(inviteCreatedSchema),
    revoke: base
      .meta({ module: "core", permission: "core.household.read", since: 4 })
      .route({ method: "DELETE", path: householdRoute("/invites/{inviteId}"), summary: "Revoca una invitación" })
      .input(inviteParams)
      .output(inviteSchema),
    // Pública (ampliación A22): la página `/i/{token}` no tiene otra forma de saber qué enseñar.
    preview: base
      .meta({ public: true, since: 4 })
      .route({ method: "POST", path: "/invites/preview", summary: "Vista previa de una invitación; no consume usos" })
      .input(invitePreviewInputSchema)
      .output(invitePreviewSchema),
    // Ruta de cuenta: exige un actor autenticado, que todavía no es miembro del hogar.
    claim: base
      .meta({ since: 4 })
      .errors({
        INVITE_REVOKED: { status: 409, message: "La invitación se ha revocado" },
        INVITE_EXPIRED: { status: 409, message: "La invitación ha caducado" },
        INVITE_EXHAUSTED: { status: 409, message: "La invitación ya se ha usado" },
        INVITE_CLOSED: { status: 409, message: "El hogar ya no admite nuevos miembros" },
        MEMBER_REMOVED: { status: 409, message: "Hace falta una invitación nueva" },
        MEMBER_ALREADY_CLAIMED,
        // Quien la abre ya tuvo su propia ficha en el hogar: no se juntan dos (RF-NUC-33).
        CLAIM_HAS_MEMBERSHIP: { status: 409, message: "Ya tienes una ficha en este hogar" },
        HOUSEHOLD_FULL,
      })
      .route({ method: "POST", path: "/invites/claim", summary: "Canjea una invitación: une al usuario de la sesión al hogar" })
      .input(inviteClaimInputSchema)
      .output(inviteClaimSchema),
  },
  registration: {
    register: base
      .meta({ public: true, since: 4 })
      .errors({
        REGISTRATION_CLOSED: { status: 403, message: "El registro está cerrado" },
        INVITE_REQUIRED: { status: 403, message: "Hace falta una invitación válida" },
        HOUSEHOLD_FULL,
      })
      .route({
        method: "POST",
        path: "/register",
        successStatus: 202,
        summary: "Crea una cuenta y, con invitación, la une al hogar consumiendo un uso; no abre sesión ni dice si el correo existía",
      })
      .input(registerInputSchema)
      .output(registerOutputSchema),
  },
  // Exportación del hogar a un ZIP (RF-NUC-134). Vale también con el hogar archivado.
  exports: {
    create: base
      .meta({ module: "core", permission: "core.household.export", since: 30 })
      .errors({ EXPORT_IN_PROGRESS: { status: 409, message: "Ya se está preparando una exportación de este hogar" } })
      .route({ method: "POST", path: householdRoute("/exports"), successStatus: 202, summary: "Pide la exportación completa del hogar; se prepara en segundo plano y sustituye a la anterior" })
      .input(householdParams)
      .output(householdExportSchema),
    getCurrent: base
      .meta({ module: "core", permission: "core.household.export", since: 30 })
      .route({ method: "GET", path: householdRoute("/exports/current"), summary: "La última exportación pedida, o null" })
      .input(householdParams)
      .output(householdExportCurrentSchema),
    // Solo quien la pidió (lleva sus listas privadas): para los demás, 404.
    download: base
      .meta({ module: "core", permission: "core.household.export", since: 30 })
      .route({ method: "GET", path: householdRoute("/exports/{exportId}/download"), outputStructure: "detailed", summary: "El ZIP de una exportación lista y sin caducar" })
      .input(exportParams)
      .output(householdExportDownloadSchema),
  },
  modules: {
    list: base
      .meta({ module: "core", permission: "core.household.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/modules"), summary: "Módulos del hogar y su estado" })
      .input(householdParams)
      .output(pageOf(householdModuleSchema)),
    set: base
      .meta({ module: "core", permission: "core.household.manageModules", since: 3 })
      .errors({ MODULE_NOT_ALLOWED: { status: 409, message: "El tipo de hogar no admite este módulo" } })
      .route({ method: "PUT", path: householdRoute("/modules/{moduleId}"), summary: "Activa o desactiva un módulo en el hogar" })
      .input(moduleParams.extend(moduleSetInputSchema.shape))
      .output(householdModuleSchema),
  },
  attachments: {
    // ÚNICA entrada de ficheros (RF-NUC-70), igual para la web y la aplicación: los
    // procedimientos de los módulos reciben `attachmentIds`, nunca ficheros. Acepta la
    // cabecera `Idempotency-Key`: repetir la subida devuelve el mismo adjunto.
    upload: base
      .meta({ module: "core", permission: "core.attachment.upload", since: 6, offline: true })
      .errors({
        PAYLOAD_TOO_LARGE: { status: 413, message: "El fichero es demasiado grande" },
        QUOTA_EXCEEDED: { status: 413, message: "El hogar no tiene espacio para este fichero" },
        UNSUPPORTED_FILE_TYPE: { status: 422, message: "Tipo de fichero no admitido" },
      })
      .route({
        method: "POST",
        path: householdRoute("/attachments"),
        successStatus: 201,
        summary: "Sube un fichero (JPEG, PNG, WebP o PDF, según su contenido); multipart/form-data",
      })
      .input(householdParams.extend(attachmentUploadInputSchema.shape))
      .output(attachmentSchema),
    // «Acceso a la entidad»: la guarda solo exige ser miembro; el servicio exige además el
    // módulo de la entidad activo y accesible para el miembro (RF-NUC-36).
    list: base
      .meta({ module: "core", permission: "core.household.read", since: 6 })
      .route({ method: "GET", path: householdRoute("/attachments"), summary: "Adjuntos enlazados a una entidad" })
      .input(householdParams.extend(attachmentListInputSchema.shape))
      .output(pageOf(attachmentSchema)),
    // Contenido binario (RF-NUC-71). No hay URL públicas ni firmadas: siempre con actor y hogar.
    content: base
      .meta({ module: "core", permission: "core.household.read", since: 6 })
      .route({
        method: "GET",
        path: householdRoute("/attachments/{attachmentId}/content"),
        outputStructure: "detailed",
        summary: "Contenido de un adjunto: el original o su miniatura (?variant=thumb)",
      })
      .input(attachmentParams.extend(attachmentContentInputSchema.shape))
      .output(attachmentContentOutputSchema),
    // Borrado lógico (RF-NUC-74): propio, o de cualquiera con rol `ADMIN` o superior.
    remove: base
      .meta({ module: "core", permission: "core.attachment.delete", since: 6 })
      .route({ method: "DELETE", path: householdRoute("/attachments/{attachmentId}"), summary: "Borra un adjunto" })
      .input(attachmentParams)
      .output(attachmentRemoveOutputSchema),
  },
  // Resolver entidades (RF-NUC-164): título, icono y ruta de cada `EntityRef` que el miembro
  // puede ver. Lo que no existe, es de un módulo inactivo o no puede ver, se omite sin error.
  entities: {
    resolve: base
      .meta({ module: "core", permission: "core.household.read", since: 11 })
      .route({ method: "POST", path: householdRoute("/entities/resolve"), summary: "Título, icono y ruta de una lista de entidades" })
      .input(householdParams.extend(entityResolveInputSchema.shape))
      .output(pageOf(resolvedEntitySchema)),
  },
  // Registro de actividad (RF-NUC-110): SOLO lectura. Las entradas las escribe el bus de
  // eventos; no hay, ni habrá en `/api/v1`, rutas para crearlas, editarlas o borrarlas.
  activity: {
    list: base
      .meta({ module: "core", permission: "core.activity.read", since: 8 })
      .route({ method: "GET", path: householdRoute("/activity"), summary: "Actividad del hogar, de la más reciente a la más antigua" })
      .input(householdParams.extend(activityListInputSchema.shape))
      .output(pageOf(activityEntrySchema)),
  },
  // Sincronización por revisión de hogar (RF-NUC-161): la usa la réplica local de la aplicación.
  // Exige además el permiso de lectura del módulo del ámbito.
  sync: {
    pull: base
      .meta({ module: "core", permission: "core.household.read", since: 31 })
      .route({ method: "GET", path: householdRoute("/sync"), summary: "Cambios de un ámbito desde una revisión, o su instantánea completa" })
      .input(householdParams.extend(syncPullInputSchema.shape))
      .output(syncPageSchema),
  },
  // Costes de los módulos (RF-NUC-125 a RF-NUC-129). Registrarlos, cambiarlos y borrarlos es
  // cosa del módulo de origen (`@/core/costs` en el servidor): aquí no hay rutas de escritura
  // salvo «Pasar a Gastos» e «Imputar a». El permiso de ver los costes de un módulo lo declara su
  // descriptor (`costs.readPermission`) y el de crear el gasto lo decide el proveedor.
  costs: {
    list: base
      .meta({ module: "core", permission: "core.household.read", since: 29 })
      .route({ method: "GET", path: householdRoute("/costs"), summary: "Costes imputados a una entidad y su total" })
      .input(householdParams.extend(costListInputSchema.shape))
      .output(pageOf(costSchema).extend({ summary: costSummarySchema })),
    link: base
      .meta({ module: "core", permission: "core.household.read", since: 29 })
      .errors({ COST_PROVIDER_INACTIVE: { status: 409, message: "Gastos no está activo en este hogar" } })
      .route({ method: "POST", path: householdRoute("/costs/link"), summary: "«Pasar a Gastos»: crea y enlaza el gasto de unos costes" })
      .input(householdParams.extend(costLinkInputSchema.shape))
      .output(costLinkOutputSchema),
    // Imputar un gasto ya creado a una entidad (RF-NUC-174). Hacen falta poder editar el gasto y
    // registrar costes en el destino: los dos los comprueba el servicio.
    targets: base
      .meta({ module: "core", permission: "core.household.read", since: 38 })
      .route({ method: "GET", path: householdRoute("/costs/targets"), summary: "Entidades a las que el miembro puede imputar un gasto" })
      .input(householdParams.extend(costTargetListInputSchema.shape))
      .output(pageOf(resolvedEntitySchema)),
    similar: base
      .meta({ module: "core", permission: "core.household.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/costs/similar"), summary: "Registros de una entidad con el mismo importe y fecha cercana: el gasto podría estar ya contado" })
      .input(householdParams.extend(costSimilarInputSchema.shape))
      .output(z.object({ items: z.array(similarCostSchema) })),
    allocate: base
      .meta({ module: "core", permission: "core.household.read", since: 38 })
      .errors(COST_ALLOCATION_ERRORS)
      .route({ method: "POST", path: householdRoute("/costs/allocate"), summary: "«Imputar a»: asocia un gasto ya creado a una entidad, o cambia a cuál" })
      .input(householdParams.extend(costAllocateInputSchema.shape))
      .output(costSchema),
    deallocate: base
      .meta({ module: "core", permission: "core.household.read", since: 38 })
      .errors(COST_ALLOCATION_ERRORS)
      .route({ method: "POST", path: householdRoute("/costs/deallocate"), summary: "Deja de imputar un gasto, sin borrarlo" })
      .input(householdParams.extend(costDeallocateInputSchema.shape))
      .output(z.object({ expenseId: z.string() })),
  },
  // Propuestas a listas (RF-NUC-170 y RF-NUC-171; RF-LIS-36). Proponer es cosa del módulo de
  // origen (`@/core/list-proposals` en el servidor): aquí solo se ven, se confirman y se
  // descartan. Los permisos son los del módulo que implementa `providers.listTarget` (Listas):
  // leerlo para verlas y añadir elementos para decidirlas; los comprueba el servicio.
  listProposals: {
    list: base
      .meta({ module: "core", permission: "core.household.read", since: 34 })
      .route({ method: "GET", path: householdRoute("/list-proposals"), summary: "Propuestas a listas y los destinos posibles al confirmarlas" })
      .input(householdParams.extend(listProposalListInputSchema.shape))
      .output(listProposalListOutputSchema),
    accept: base
      .meta({ module: "core", permission: "core.household.read", since: 34 })
      .errors({ PROPOSAL_ALREADY_DECIDED, LIST_NOT_FOUND, ITEM_LIMIT_REACHED })
      .route({ method: "POST", path: householdRoute("/list-proposals/{proposalId}/accept"), summary: "Confirma una propuesta: añade un elemento a la lista" })
      .input(listProposalParams.extend(listProposalAcceptInputSchema.shape))
      .output(listProposalAcceptOutputSchema),
    dismiss: base
      .meta({ module: "core", permission: "core.household.read", since: 34 })
      .errors({ PROPOSAL_ALREADY_DECIDED })
      .route({ method: "POST", path: householdRoute("/list-proposals/{proposalId}/dismiss"), summary: "Descarta una propuesta sin tocar ninguna lista" })
      .input(listProposalParams)
      .output(listProposalSchema),
  },
  // Agenda de contactos del hogar (RF-NUC-165 y RF-NUC-166). Un contacto de otro hogar responde
  // 404, igual que uno que no existe. Ningún dato personal va a la actividad ni a los registros.
  contacts: {
    list: base
      .meta({ module: "core", permission: "core.contact.read", since: 32 })
      .route({ method: "GET", path: householdRoute("/contacts"), summary: "Agenda de contactos del hogar, por nombre" })
      .input(householdParams.extend(contactListInputSchema.shape))
      .output(pageOf(contactSchema)),
    get: base
      .meta({ module: "core", permission: "core.contact.read", since: 32 })
      .route({ method: "GET", path: householdRoute("/contacts/{contactId}"), summary: "Un contacto" })
      .input(contactParams)
      .output(contactSchema),
    create: base
      .meta({ module: "core", permission: "core.contact.create", since: 32 })
      .route({ method: "POST", path: householdRoute("/contacts"), successStatus: 201, summary: "Añade un contacto a la agenda" })
      .input(householdParams.extend(contactCreateInputSchema.shape))
      .output(contactSchema),
    update: base
      .meta({ module: "core", permission: "core.contact.update", since: 32 })
      .route({ method: "PATCH", path: householdRoute("/contacts/{contactId}"), summary: "Cambia los campos enviados de un contacto; también lo archiva o desarchiva" })
      .input(contactParams.extend(contactUpdateInputSchema.shape))
      .output(contactSchema),
    remove: base
      .meta({ module: "core", permission: "core.contact.delete", since: 32 })
      .route({ method: "DELETE", path: householdRoute("/contacts/{contactId}"), summary: "Borra un contacto y deja vacías sus referencias" })
      .input(contactParams)
      .output(contactRemoveOutputSchema),
    usages: base
      .meta({ module: "core", permission: "core.contact.read", since: 32 })
      .route({ method: "GET", path: householdRoute("/contacts/{contactId}/usages"), summary: "Dónde se usa un contacto" })
      .input(contactParams)
      .output(contactUsagesSchema),
  },
  // Archivador del hogar (RF-NUC-75, RF-NUC-76 y RF-NUC-167). La guarda exige `core.document.*`;
  // el servicio exige además, para lo que tiene entidad de origen, el acceso a su módulo y el
  // permiso de su tipo. Lo que el miembro no puede leer responde 404, igual que lo que no existe.
  documents: {
    list: base
      .meta({ module: "core", permission: "core.document.read", since: 32 })
      .route({ method: "GET", path: householdRoute("/documents"), summary: "Archivador: documentos y ficheros de las entidades de los módulos" })
      .input(householdParams.extend(documentListInputSchema.shape))
      .output(pageOf(archiveEntrySchema)),
    get: base
      .meta({ module: "core", permission: "core.document.read", since: 32 })
      .route({ method: "GET", path: householdRoute("/documents/{documentId}"), summary: "Un documento con sus ficheros" })
      .input(documentParams)
      .output(documentSchema),
    create: base
      .meta({ module: "core", permission: "core.document.create", since: 32 })
      .route({ method: "POST", path: householdRoute("/documents"), successStatus: 201, summary: "Crea un documento con ficheros ya subidos" })
      .input(householdParams.extend(documentCreateInputSchema.shape))
      .output(documentSchema),
    update: base
      .meta({ module: "core", permission: "core.document.update", since: 32 })
      .route({ method: "PATCH", path: householdRoute("/documents/{documentId}"), summary: "Cambia un documento; también lo archiva o desarchiva" })
      .input(documentParams.extend(documentUpdateInputSchema.shape))
      .output(documentSchema),
    remove: base
      .meta({ module: "core", permission: "core.document.delete", since: 32 })
      .route({ method: "DELETE", path: householdRoute("/documents/{documentId}"), summary: "Borra un documento, sus enlaces y su recordatorio" })
      .input(documentParams)
      .output(documentRemoveOutputSchema),
  },
  // Bandeja de notificaciones (RF-NUC-90): SIEMPRE la del miembro que llama. La notificación
  // de otra persona responde 404, igual que una que no existe. No hay ruta para crearlas:
  // las crea `notify()` en el servidor.
  notifications: {
    list: base
      .meta({ module: "core", permission: "core.notification.read", since: 9 })
      .route({ method: "GET", path: householdRoute("/notifications"), summary: "Mis notificaciones en el hogar, de la más reciente a la más antigua" })
      .input(householdParams.extend(notificationListInputSchema.shape))
      .output(pageOf(notificationSchema)),
    // Ampliación del apartado 5.3 de la especificación: el contador de la campana.
    unreadCount: base
      .meta({ module: "core", permission: "core.notification.read", since: 9 })
      .route({ method: "GET", path: householdRoute("/notifications/unread-count"), summary: "Cuántas notificaciones mías están sin leer en el hogar" })
      .input(householdParams)
      .output(notificationUnreadCountSchema),
    get: base
      .meta({ module: "core", permission: "core.notification.read", since: 9 })
      .route({ method: "GET", path: householdRoute("/notifications/{notificationId}"), summary: "Una notificación mía" })
      .input(notificationParams)
      .output(notificationSchema),
    markRead: base
      .meta({ module: "core", permission: "core.notification.read", since: 9 })
      .route({ method: "POST", path: householdRoute("/notifications/read"), summary: "Marca como leídas las notificaciones indicadas, o todas las mías" })
      .input(householdParams.extend(notificationMarkReadInputSchema.shape))
      .output(notificationMarkReadOutputSchema),
  },
  reminders: {
    list: base
      .meta({ module: "core", permission: "core.calendar.read", since: 27 })
      .route({ method: "GET", path: householdRoute("/reminders"), summary: "Recordatorios del hogar: los pendientes por vencimiento, o los ya cerrados" })
      .input(householdParams.extend(reminderListInputSchema.shape))
      .output(pageOf(reminderSchema)),
    // Ampliación del apartado 5.3 de la especificación: abrir uno desde un enlace.
    get: base
      .meta({ module: "core", permission: "core.calendar.read", since: 27 })
      .route({ method: "GET", path: householdRoute("/reminders/{reminderId}"), summary: "Un recordatorio" })
      .input(reminderParams)
      .output(reminderSchema),
    create: base
      .meta({ module: "core", permission: "core.reminder.create", since: 27 })
      .route({ method: "POST", path: householdRoute("/reminders"), successStatus: 201, summary: "Crea un recordatorio manual" })
      .input(householdParams.extend(reminderCreateInputSchema.shape))
      .output(reminderSchema),
    update: base
      .meta({ module: "core", permission: "core.reminder.update", since: 27 })
      .errors({ REMINDER_NOT_PENDING, REMINDER_NOT_MANUAL })
      .route({ method: "PATCH", path: householdRoute("/reminders/{reminderId}"), summary: "Edita un recordatorio manual pendiente" })
      .input(reminderParams.extend(reminderUpdateInputSchema.shape))
      .output(reminderSchema),
    remove: base
      .meta({ module: "core", permission: "core.reminder.delete", since: 27 })
      .errors({ REMINDER_NOT_MANUAL })
      .route({ method: "DELETE", path: householdRoute("/reminders/{reminderId}"), summary: "Borra un recordatorio manual (y, si se repite, la serie termina)" })
      .input(reminderParams)
      .output(reminderRemoveOutputSchema),
    // Operación de intención, encolable sin conexión (RF-NUC-83): completar uno ya hecho
    // devuelve lo mismo, y nunca crea un segundo siguiente.
    complete: base
      .meta({ module: "core", permission: "core.reminder.complete", since: 27, offline: true })
      .errors({ REMINDER_NOT_PENDING, REMINDER_NEEDS_RECORD })
      .route({ method: "POST", path: householdRoute("/reminders/{reminderId}/complete"), summary: "Marca un recordatorio como hecho; si se repite, crea el siguiente" })
      .input(reminderParams.extend(reminderCompleteInputSchema.shape))
      .output(reminderClosedSchema),
    skip: base
      .meta({ module: "core", permission: "core.reminder.complete", since: 27 })
      .errors({ REMINDER_NOT_PENDING, REMINDER_NOT_SKIPPABLE })
      .route({ method: "POST", path: householdRoute("/reminders/{reminderId}/skip"), summary: "Omite un recordatorio; si se repite, crea el siguiente" })
      .input(reminderParams)
      .output(reminderClosedSchema),
    snooze: base
      .meta({ module: "core", permission: "core.reminder.complete", since: 27 })
      .errors({ REMINDER_NOT_PENDING })
      .route({ method: "POST", path: householdRoute("/reminders/{reminderId}/snooze"), summary: "Pospone los avisos de un recordatorio hasta un día o un instante" })
      .input(reminderParams.extend(reminderSnoozeInputSchema.shape))
      .output(reminderSchema),
  },
  // Agenda del hogar (RF-NUC-100 a RF-NUC-104): recordatorios pendientes y lo que aportan los
  // módulos activos y accesibles para el miembro. Sin tabla de eventos propia.
  /** Búsqueda en el hogar (RF-NUC-120 a RF-NUC-122): solo lo que el miembro puede abrir. */
  search: {
    query: base
      .meta({ module: "core", permission: "core.search.use", since: 46 })
      .route({ method: "GET", path: householdRoute("/search"), summary: "Busca en el hogar, agrupado por módulo, sin distinguir mayúsculas ni tildes" })
      .input(householdParams.extend(searchQueryInputSchema.shape))
      .output(searchQueryOutputSchema),
  },
  calendar: {
    list: base
      .meta({ module: "core", permission: "core.calendar.read", since: 35 })
      .route({ method: "GET", path: householdRoute("/calendar"), summary: "Agenda del hogar: recordatorios pendientes y elementos de los módulos en un rango de días" })
      .input(householdParams.extend(calendarListInputSchema.shape))
      .output(calendarListOutputSchema),
  },
  // Administración de la instancia (`/admin`, solo web): `./admin.ts`.
  ...adminContract,
};

export type CoreContract = typeof coreContract;
