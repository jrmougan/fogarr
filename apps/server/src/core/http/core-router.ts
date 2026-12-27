import { checkAccountRemoval, listSecurityEvents, listSessions, removeAccount, removeOtherSessions, removeSession, type SessionCall } from "@/core/account";
import { listActivity } from "@/core/activity";
import {
  createAdminResetLink,
  createAdminUser,
  getAdminUser,
  getInstanceSettings,
  getInstanceStatus,
  listAdminBackups,
  listAdminDevices,
  listAdminHouseholds,
  listAdminUsers,
  requestBackup,
  revokeAdminDevice,
  setInstanceSettings,
  updateAdminHousehold,
  updateAdminUser,
  type AdminCall,
  confirmAdmin,
  sendTestChat,
  sendTestMail,
  type ConfirmableCall,
} from "@/core/admin";
import { createApiKey, listApiKeys, removeApiKey } from "@/core/api-keys";
import { contentHeaders, listFor, openStream, remove as removeAttachment, upload } from "@/core/attachments";
import { getServerMeta } from "@/core/config";
import { contactUsages, createContact, getContact, listContacts, removeContact, updateContact } from "@/core/contacts";
import { allocateCost, deallocateCost, linkCosts, listCosts, listCostTargets, similarCosts } from "@/core/costs";
import { resolveEntities } from "@/core/entities";
import { clearPushToken, clientInfoOf, createPairing, exchangeToken, listDevices, removeCurrentDevice, removeDevice, setPushToken } from "@/core/devices";
import { createDocument, getDocument, listDocuments, removeDocument, updateDocument } from "@/core/documents";
import { closeFirstSteps, getFirstSteps, isFirstStepsOpen } from "@/core/first-steps";
import { getCurrentExport, openExport, requestExport } from "@/core/export";
import { listPendingRemovals, removeHousehold, restoreHousehold } from "@/core/household-removal";
import {
  createHousehold,
  createManagedMember,
  getHouseholdDetail,
  getMemberPreferences,
  setMemberPreferences,
  listHouseholdModules,
  listMembers,
  listMyHouseholds,
  removeMember,
  setHouseholdStatus,
  setHouseholdType,
  setModuleEnabled,
  transferOwnership,
  updateHousehold,
  updateMember,
  type LoadedHouseholdContext,
  type ModuleListingOptions,
} from "@/core/households";
import type { IdentityCall } from "@/core/identity";
import { claimInvite, createInvite, listInvites, previewInvite, revokeInvite } from "@/core/invites";
import { acceptProposal, dismissProposal, listProposals } from "@/core/list-proposals";
import type { Actor } from "@/core/kernel";
import { countUnreadNotifications, getNotification, getNotificationPreferences, householdsWithUnread, listNotifications, markNotificationsRead, requestTestPush, setNotificationPreferences } from "@/core/notifications";
import { listCalendar } from "@/core/calendar";
import { completeReminder, createReminder, getReminder, listReminders, removeReminder, skipReminder, snoozeReminder, updateReminder } from "@/core/reminders";
import { pullChanges } from "@/core/sync";
import { searchHousehold } from "@/core/search";
import { checkSetupCode, completeSetup, getSetupStatus } from "@/core/setup";
import {
  changeEmail,
  changePassword,
  completePasswordReset,
  requestPasswordReset,
  confirmEmail,
  confirmTwoFactor,
  disableTwoFactor,
  getAccountSecurity,
  getMe,
  regenerateRecoveryCodes,
  register,
  sendEmailVerification,
  startTwoFactor,
  unlinkSso,
  updateMe,
  type TwoFactorOptions,
} from "@/core/users";
import { api, type HttpDeps } from "./api";

function required(household: LoadedHouseholdContext | null): LoadedHouseholdContext {
  if (!household) throw new Error("Esta ruta no tiene contexto de hogar");
  return household;
}

/** La cadena de guardas ya ha respondido 401 si no hay actor. */
function requiredActor(actor: Actor | null): Actor {
  if (!actor) throw new Error("Esta ruta exige un actor autenticado");
  return actor;
}

interface HandlerContext {
  deps: HttpDeps;
  t: ModuleListingOptions["translate"];
  actor: Actor | null;
  household: LoadedHouseholdContext | null;
}

const listing = (context: HandlerContext): ModuleListingOptions => ({
  descriptors: context.deps.descriptors,
  disabledModules: context.deps.config.disabledModules,
  translate: context.t,
});

/** Vuelve a leer el contexto del hogar: tras una escritura, la respuesta lleva el estado NUEVO. */
function reload(context: HandlerContext): Promise<LoadedHouseholdContext> {
  const { ctx } = required(context.household);
  return context.deps.loadHouseholdContext(requiredActor(context.actor), ctx.householdId, context.deps.now());
}

async function detailOf(context: HandlerContext, { ctx, source }: LoadedHouseholdContext) {
  return { ...(await getHouseholdDetail(ctx, source, listing(context))), firstSteps: await isFirstStepsOpen(ctx), preferences: await getMemberPreferences(ctx) };
}

async function freshDetail(context: HandlerContext) {
  return detailOf(context, await reload(context));
}

/** Lo que necesita gestionar el segundo factor (RF-NUC-15). */
const twoFactorOptions = ({ deps, clientIp }: { deps: HttpDeps; clientIp: string | null }): TwoFactorOptions => ({
  crypto: deps.auth.twoFactor,
  verifyPassword: deps.auth.verifyPassword,
  hashPassword: deps.auth.hashPassword,
  clientIp,
  now: deps.now(),
});

/** Quién pide una operación de administración. La guarda ya ha respondido 404 a quien no administra; cada servicio lo repite. */
const adminCall = ({ deps, actor, clientIp }: { deps: HttpDeps; actor: Actor | null; clientIp: string | null }): AdminCall => ({
  actor: requiredActor(actor),
  clientIp,
  now: deps.now(),
});

/** Lo mismo para una acción que exige confirmación reciente, que es de UNA sesión. */
const confirmableCall = async (context: { deps: HttpDeps; actor: Actor | null; clientIp: string | null; request: Request }): Promise<ConfirmableCall> => ({
  ...adminCall(context),
  sessionId: (await context.deps.auth.getSession(context.request.headers))?.sessionId ?? null,
});

/** Una petición sobre mi cuenta que necesita saber desde QUÉ sesión llega. */
const sessionCall = async (context: { deps: HttpDeps; actor: Actor | null; clientIp: string | null; request: Request }): Promise<SessionCall> => ({
  actor: requiredActor(context.actor),
  sessionId: (await context.deps.auth.getSession(context.request.headers))?.sessionId ?? null,
  clientIp: context.clientIp,
  now: context.deps.now(),
});

/** Lo mismo para lo que exige demostrar quién eres (RF-NUC-17, RF-NUC-28 y RF-NUC-177). */
const identityCall = async (context: { deps: HttpDeps; actor: Actor | null; clientIp: string | null; request: Request }): Promise<IdentityCall> => ({
  ...(await sessionCall(context)),
  verifyPassword: context.deps.auth.verifyPassword,
});

/** Implementación de las rutas del núcleo. Un manejador no contiene lógica: llama a un servicio. */
export const coreRouter = api.core.router({
  meta: {
    get: api.core.meta.get.handler(({ context }) => getServerMeta(context.deps.config)),
  },
  setup: {
    status: api.core.setup.status.handler(({ context }) => getSetupStatus(context.deps.setupToken)),
    checkCode: api.core.setup.checkCode.handler(({ input, context }) =>
      checkSetupCode(input.setupToken, { setupToken: context.deps.setupToken, clientIp: context.clientIp, now: context.deps.now() }),
    ),
    run: api.core.setup.run.handler(async ({ input, context }) => {
      const { deps } = context;
      const { output, setCookies } = await completeSetup(input, {
        descriptors: deps.descriptors,
        disabledModules: deps.config.disabledModules,
        lifecycle: deps.moduleLifecycle,
        hashPassword: deps.auth.hashPassword,
        signIn: deps.auth.signIn,
        personalHouseholdName: context.t("core.household.personal"),
        clientIp: context.clientIp,
        setupToken: deps.setupToken,
        now: deps.now(),
      });
      for (const cookie of setCookies) context.responseHeaders.append("set-cookie", cookie);
      return output;
    }),
  },
  me: {
    get: api.core.me.get.handler(({ context }) => getMe(requiredActor(context.actor))),
    update: api.core.me.update.handler(({ input, context }) => {
      const actor = requiredActor(context.actor);
      const now = context.deps.now();
      return updateMe(actor, input, {
        now,
        // El avatar con imagen es un adjunto del hogar PERSONAL: se enlaza con su contexto.
        householdContext: async (householdId) => (await context.deps.loadHouseholdContext(actor, householdId, now)).ctx,
      });
    }),
    changePassword: api.core.me.changePassword.handler(async ({ input, context }) => {
      const { auth } = context.deps;
      // La sesión que hace el cambio es la única que sobrevive: hace falta saber cuál es.
      const session = await auth.getSession(context.request.headers);
      return changePassword(requiredActor(context.actor), input, {
        sessionId: session?.sessionId ?? null,
        clientIp: context.clientIp,
        hashPassword: auth.hashPassword,
        verifyPassword: auth.verifyPassword,
        now: context.deps.now(),
      });
    }),
    security: api.core.me.security.handler(({ context }) =>
      getAccountSecurity(requiredActor(context.actor), { ssoIssuer: context.deps.auth.ssoIssuer, now: context.deps.now() }),
    ),
    sendEmailVerification: api.core.me.sendEmailVerification.handler(async ({ context }) => sendEmailVerification(await identityCall(context))),
    changeEmail: api.core.me.changeEmail.handler(async ({ input, context }) => changeEmail(await identityCall(context), input)),
    confirmEmail: api.core.me.confirmEmail.handler(async ({ input, context }) => confirmEmail(await identityCall(context), input)),
    securityEvents: api.core.me.securityEvents.handler(({ input, context }) => listSecurityEvents(requiredActor(context.actor), input)),
    removalCheck: api.core.me.removalCheck.handler(async ({ context }) => checkAccountRemoval(await identityCall(context))),
    remove: api.core.me.remove.handler(async ({ input, context }) =>
      removeAccount(await identityCall(context), input, { anonymousName: context.t("core.member.former") }),
    ),
  },
  sessions: {
    list: api.core.sessions.list.handler(async ({ context }) => listSessions(await sessionCall(context))),
    remove: api.core.sessions.remove.handler(async ({ input, context }) => removeSession(await sessionCall(context), input.sessionId)),
    removeOthers: api.core.sessions.removeOthers.handler(async ({ context }) => removeOtherSessions(await sessionCall(context))),
  },
  twoFactor: {
    start: api.core.twoFactor.start.handler(({ input, context }) => startTwoFactor(requiredActor(context.actor), input, twoFactorOptions(context))),
    confirm: api.core.twoFactor.confirm.handler(async ({ input, context }) => {
      // La sesión que lo activa es la única que sobrevive: hace falta saber cuál es.
      const session = await context.deps.auth.getSession(context.request.headers);
      return confirmTwoFactor(requiredActor(context.actor), input, { ...twoFactorOptions(context), sessionId: session?.sessionId ?? null });
    }),
    disable: api.core.twoFactor.disable.handler(({ input, context }) => disableTwoFactor(requiredActor(context.actor), input, twoFactorOptions(context))),
    regenerateRecoveryCodes: api.core.twoFactor.regenerateRecoveryCodes.handler(({ input, context }) =>
      regenerateRecoveryCodes(requiredActor(context.actor), input, twoFactorOptions(context)),
    ),
  },
  sso: {
    unlink: api.core.sso.unlink.handler(({ input, context }) =>
      unlinkSso(requiredActor(context.actor), input, {
        verifyPassword: context.deps.auth.verifyPassword,
        clientIp: context.clientIp,
        now: context.deps.now(),
      }),
    ),
  },
  passwordReset: {
    complete: api.core.passwordReset.complete.handler(({ input, context }) =>
      completePasswordReset(input, { hashPassword: context.deps.auth.hashPassword, clientIp: context.clientIp, now: context.deps.now() }),
    ),
    request: api.core.passwordReset.request.handler(({ input, context }) => requestPasswordReset(input, { clientIp: context.clientIp, now: context.deps.now() })),
  },
  notificationPreferences: {
    get: api.core.notificationPreferences.get.handler(({ context }) => getNotificationPreferences(requiredActor(context.actor), { translate: context.t })),
    // `householdId` va en la entrada: la guarda ya ha comprobado que es uno de MIS hogares.
    set: api.core.notificationPreferences.set.handler(({ input, context }) =>
      setNotificationPreferences(requiredActor(context.actor), context.ctx, input, { translate: context.t }),
    ),
  },
  devices: {
    createPairing: api.core.devices.createPairing.handler(({ input, context }) =>
      createPairing(requiredActor(context.actor), input, {
        pairingEnabled: context.deps.config.devicePairing,
        publicUrl: context.deps.publicUrl,
        now: context.deps.now(),
      }),
    ),
    token: api.core.devices.token.handler(({ input, context }) =>
      exchangeToken(input, {
        pairingEnabled: context.deps.config.devicePairing,
        clientIp: context.clientIp,
        client: clientInfoOf(context.request.headers.get("x-fogarr-client")),
        now: context.deps.now(),
      }),
    ),
    list: api.core.devices.list.handler(({ context }) => listDevices(requiredActor(context.actor))),
    removeCurrent: api.core.devices.removeCurrent.handler(({ context }) =>
      removeCurrentDevice(requiredActor(context.actor), { now: context.deps.now(), clientIp: context.clientIp }),
    ),
    remove: api.core.devices.remove.handler(({ input, context }) =>
      removeDevice(requiredActor(context.actor), input.deviceId, { now: context.deps.now(), clientIp: context.clientIp }),
    ),
    setPushToken: api.core.devices.setPushToken.handler(({ input, context }) =>
      setPushToken(requiredActor(context.actor), input.token, { pushEnabled: context.deps.config.push === "expo", now: context.deps.now() }),
    ),
    clearPushToken: api.core.devices.clearPushToken.handler(({ context }) => clearPushToken(requiredActor(context.actor), { now: context.deps.now() })),
    testPush: api.core.devices.testPush.handler(({ input, context }) => requestTestPush(requiredActor(context.actor), input.deviceId, { now: context.deps.now() })),
  },
  apiKeys: {
    list: api.core.apiKeys.list.handler(({ context }) => listApiKeys(requiredActor(context.actor), { now: context.deps.now() })),
    create: api.core.apiKeys.create.handler(({ input, context }) =>
      createApiKey(requiredActor(context.actor), input, { now: context.deps.now(), clientIp: context.clientIp }),
    ),
    remove: api.core.apiKeys.remove.handler(({ input, context }) =>
      removeApiKey(requiredActor(context.actor), input.keyId, { now: context.deps.now(), clientIp: context.clientIp }),
    ),
  },
  households: {
    list: api.core.households.list.handler(async ({ context }) => {
      const actor = requiredActor(context.actor);
      const page = await listMyHouseholds(actor);
      // El punto del selector (RF-NUC-90): hogares con notificaciones mías sin leer.
      const unread = actor.userId ? await householdsWithUnread(actor.userId) : new Set<string>();
      return { ...page, items: page.items.map((item) => ({ ...item, hasUnreadNotifications: unread.has(item.id) })) };
    }),
    create: api.core.households.create.handler(({ input, context }) => {
      const { config } = context.deps;
      return createHousehold(requiredActor(context.actor), input, {
        descriptors: context.deps.descriptors,
        disabledModules: config.disabledModules,
        lifecycle: context.deps.moduleLifecycle,
        defaults: { timezone: config.defaultTimezone, currency: config.defaultCurrency, locale: config.defaultLocale },
        now: context.deps.now(),
      });
    }),
    get: api.core.households.get.handler(({ context }) => detailOf(context, required(context.household))),
    update: api.core.households.update.handler(async ({ input, context }) => {
      await updateHousehold(context.ctx, input);
      return freshDetail(context);
    }),
    setStatus: api.core.households.setStatus.handler(async ({ input, context }) => {
      await setHouseholdStatus(context.ctx, input);
      return freshDetail(context);
    }),
    setType: api.core.households.setType.handler(async ({ input, context }) => {
      await setHouseholdType(context.ctx, input);
      return freshDetail(context);
    }),
    transferOwnership: api.core.households.transferOwnership.handler(async ({ input, context }) => {
      await transferOwnership(context.ctx, input, await identityCall(context));
      return freshDetail(context);
    }),
    remove: api.core.households.remove.handler(async ({ input, context }) => removeHousehold(context.ctx, input, await identityCall(context))),
  },
  householdRemovals: {
    list: api.core.householdRemovals.list.handler(({ context }) => listPendingRemovals(requiredActor(context.actor))),
    restore: api.core.householdRemovals.restore.handler(({ input, context }) =>
      restoreHousehold(requiredActor(context.actor), input.targetHouseholdId, { clientIp: context.clientIp, now: context.deps.now() }),
    ),
  },
  firstSteps: {
    get: api.core.firstSteps.get.handler(({ context }) => getFirstSteps(context.ctx, { pairingEnabled: context.deps.config.devicePairing })),
    close: api.core.firstSteps.close.handler(({ context }) => closeFirstSteps(context.ctx, { pairingEnabled: context.deps.config.devicePairing })),
  },
  members: {
    list: api.core.members.list.handler(({ input, context }) => listMembers(context.ctx, input)),
    create: api.core.members.create.handler(({ input, context }) =>
      createManagedMember(context.ctx, input, { maxMembers: context.deps.config.maxMembers }),
    ),
    update: api.core.members.update.handler(async ({ input, context }) => updateMember(context.ctx, input, await identityCall(context))),
    remove: api.core.members.remove.handler(async ({ input, context }) =>
      removeMember(context.ctx, input, { anonymousName: context.t("core.member.former"), call: await identityCall(context) }),
    ),
    setPreferences: api.core.members.setPreferences.handler(({ input, context }) => setMemberPreferences(context.ctx, input)),
  },
  invites: {
    list: api.core.invites.list.handler(({ context }) => listInvites(context.ctx)),
    create: api.core.invites.create.handler(({ input, context }) => createInvite(context.ctx, input)),
    revoke: api.core.invites.revoke.handler(({ input, context }) => revokeInvite(context.ctx, input)),
    preview: api.core.invites.preview.handler(({ input, context }) =>
      previewInvite(input.token, context.actor, { clientIp: context.clientIp, now: context.deps.now() }),
    ),
    claim: api.core.invites.claim.handler(({ input, context }) =>
      claimInvite(input.token, requiredActor(context.actor), {
        clientIp: context.clientIp,
        now: context.deps.now(),
        maxMembers: context.deps.config.maxMembers,
      }),
    ),
  },
  registration: {
    register: api.core.registration.register.handler(({ input, context }) => {
      const { deps } = context;
      const { config } = deps;
      return register(input, {
        policy: config.registration,
        descriptors: deps.descriptors,
        disabledModules: config.disabledModules,
        lifecycle: deps.moduleLifecycle,
        hashPassword: deps.auth.hashPassword,
        personalHouseholdName: context.t("core.household.personal"),
        defaults: { timezone: config.defaultTimezone, currency: config.defaultCurrency, locale: config.defaultLocale },
        maxMembers: config.maxMembers,
        clientIp: context.clientIp,
        now: deps.now(),
      });
    }),
  },
  attachments: {
    upload: api.core.attachments.upload.handler(({ input, context }) =>
      upload(context.ctx, input.file, { title: input.title }),
    ),
    list: api.core.attachments.list.handler(async ({ input, context }) => ({
      items: await listFor(context.ctx, { moduleId: input.refModule, entityType: input.refType, entityId: input.refId }, input.role),
      nextCursor: null,
    })),
    content: api.core.attachments.content.handler(async ({ input, context }) => {
      const opened = await openStream(context.ctx, input.attachmentId, input.variant ?? "original");
      // El `Content-Type` sale del tipo almacenado (lista cerrada), nunca de lo que dijo quien lo subió.
      return {
        headers: contentHeaders(opened.originalName, opened.mimeType),
        body: new File([opened.blob], opened.fileName, { type: opened.mimeType }),
      };
    }),
    remove: api.core.attachments.remove.handler(async ({ input, context }) => {
      await removeAttachment(context.ctx, input.attachmentId);
      return { id: input.attachmentId, removed: true as const };
    }),
  },
  entities: {
    resolve: api.core.entities.resolve.handler(({ input, context }) => resolveEntities(context.ctx, input)),
  },
  activity: {
    list: api.core.activity.list.handler(({ input, context }) => {
      const { ctx, source } = required(context.household);
      return listActivity(ctx, input, {
        translate: context.t,
        locale: context.locale,
        moduleAccess: source.moduleAccess,
      });
    }),
  },
  sync: {
    pull: api.core.sync.pull.handler(({ input, context }) => pullChanges(context.ctx, input)),
  },
  costs: {
    list: api.core.costs.list.handler(({ input, context }) => listCosts(context.ctx, input, context.t)),
    link: api.core.costs.link.handler(({ input, context }) => linkCosts(context.ctx, input)),
    similar: api.core.costs.similar.handler(({ input, context }) => similarCosts(context.ctx, input)),
    targets: api.core.costs.targets.handler(({ input, context }) => listCostTargets(context.ctx, input)),
    allocate: api.core.costs.allocate.handler(({ input, context }) => allocateCost(context.ctx, input, context.t)),
    deallocate: api.core.costs.deallocate.handler(({ input, context }) => deallocateCost(context.ctx, input)),
  },
  listProposals: {
    list: api.core.listProposals.list.handler(({ input, context }) => listProposals(context.ctx, input)),
    accept: api.core.listProposals.accept.handler(({ input, context }) => acceptProposal(context.ctx, input.proposalId, input)),
    dismiss: api.core.listProposals.dismiss.handler(({ input, context }) => dismissProposal(context.ctx, input.proposalId)),
  },
  contacts: {
    list: api.core.contacts.list.handler(({ input, context }) => listContacts(context.ctx, input)),
    get: api.core.contacts.get.handler(({ input, context }) => getContact(context.ctx, input.contactId)),
    create: api.core.contacts.create.handler(({ input, context }) => createContact(context.ctx, input)),
    update: api.core.contacts.update.handler(({ input, context }) => updateContact(context.ctx, input)),
    remove: api.core.contacts.remove.handler(({ input, context }) => removeContact(context.ctx, input.contactId)),
    usages: api.core.contacts.usages.handler(({ input, context }) => contactUsages(context.ctx, input.contactId)),
  },
  documents: {
    list: api.core.documents.list.handler(({ input, context }) => listDocuments(context.ctx, input)),
    get: api.core.documents.get.handler(({ input, context }) => getDocument(context.ctx, input.documentId)),
    create: api.core.documents.create.handler(({ input, context }) => createDocument(context.ctx, input)),
    update: api.core.documents.update.handler(({ input, context }) => updateDocument(context.ctx, input)),
    remove: api.core.documents.remove.handler(({ input, context }) => removeDocument(context.ctx, input.documentId)),
  },
  notifications: {
    list: api.core.notifications.list.handler(({ input, context }) => listNotifications(context.ctx, input, { translate: context.t })),
    unreadCount: api.core.notifications.unreadCount.handler(({ context }) => countUnreadNotifications(context.ctx)),
    get: api.core.notifications.get.handler(({ input, context }) => getNotification(context.ctx, input.notificationId, { translate: context.t })),
    markRead: api.core.notifications.markRead.handler(({ input, context }) => markNotificationsRead(context.ctx, input)),
  },
  exports: {
    create: api.core.exports.create.handler(({ context }) => requestExport(context.ctx)),
    getCurrent: api.core.exports.getCurrent.handler(({ context }) => getCurrentExport(context.ctx)),
    download: api.core.exports.download.handler(async ({ input, context }) => {
      const { file, fileName } = await openExport(context.ctx, input.exportId);
      return {
        headers: {
          "content-disposition": `attachment; filename="${fileName}"`,
          "cache-control": "private, no-store" as const,
          "x-content-type-options": "nosniff" as const,
        },
        body: file,
      };
    }),
  },
  reminders: {
    list: api.core.reminders.list.handler(({ input, context }) => listReminders(context.ctx, input, { translate: context.t })),
    get: api.core.reminders.get.handler(({ input, context }) => getReminder(context.ctx, input.reminderId, { translate: context.t })),
    create: api.core.reminders.create.handler(({ input, context }) => createReminder(context.ctx, input, { translate: context.t })),
    update: api.core.reminders.update.handler(({ input, context }) => updateReminder(context.ctx, input, { translate: context.t })),
    remove: api.core.reminders.remove.handler(({ input, context }) => removeReminder(context.ctx, input.reminderId)),
    complete: api.core.reminders.complete.handler(({ input, context }) => completeReminder(context.ctx, input, { translate: context.t })),
    skip: api.core.reminders.skip.handler(({ input, context }) => skipReminder(context.ctx, input.reminderId, { translate: context.t })),
    snooze: api.core.reminders.snooze.handler(({ input, context }) => snoozeReminder(context.ctx, input, { translate: context.t })),
  },
  search: {
    query: api.core.search.query.handler(({ input, context }) => searchHousehold(context.ctx, input, { translate: context.t })),
  },
  calendar: {
    list: api.core.calendar.list.handler(({ input, context }) => listCalendar(context.ctx, input, { translate: context.t })),
  },
  modules: {
    list: api.core.modules.list.handler(({ context }) => {
      const { ctx, source } = required(context.household);
      return listHouseholdModules(ctx, source, listing(context));
    }),
    set: api.core.modules.set.handler(({ input, context }) =>
      setModuleEnabled(context.ctx, input, {
        ...listing(context),
        lifecycle: context.deps.moduleLifecycle,
        source: required(context.household).source,
        reload: () => reload(context),
      }),
    ),
  },
  adminConfirmation: {
    confirm: api.core.adminConfirmation.confirm.handler(async ({ input, context }) => confirmAdmin(await confirmableCall(context), input, context.deps.auth.verifyPassword)),
  },
  adminUsers: {
    list: api.core.adminUsers.list.handler(({ input, context }) => listAdminUsers(adminCall(context), input)),
    get: api.core.adminUsers.get.handler(({ input, context }) => getAdminUser(adminCall(context), input.userId)),
    create: api.core.adminUsers.create.handler(async ({ input, context }) => createAdminUser(await confirmableCall(context), input)),
    update: api.core.adminUsers.update.handler(async ({ input: { userId, ...change }, context }) => updateAdminUser(await confirmableCall(context), userId, change)),
    createResetLink: api.core.adminUsers.createResetLink.handler(async ({ input, context }) => createAdminResetLink(await confirmableCall(context), input.userId)),
    testChat: api.core.adminUsers.testChat.handler(({ input, context }) => sendTestChat(adminCall(context), input.userId)),
  },
  adminDevices: {
    list: api.core.adminDevices.list.handler(({ input, context }) => listAdminDevices(adminCall(context), input.userId)),
    revoke: api.core.adminDevices.revoke.handler(async ({ input, context }) => revokeAdminDevice(await confirmableCall(context), input.userId, input.deviceId)),
  },
  adminHouseholds: {
    list: api.core.adminHouseholds.list.handler(({ input, context }) => listAdminHouseholds(adminCall(context), input)),
    update: api.core.adminHouseholds.update.handler(({ input: { targetHouseholdId, ...change }, context }) =>
      updateAdminHousehold(adminCall(context), targetHouseholdId, change),
    ),
  },
  adminSettings: {
    get: api.core.adminSettings.get.handler(({ context }) => getInstanceSettings(adminCall(context))),
    set: api.core.adminSettings.set.handler(({ input, context }) => setInstanceSettings(adminCall(context), input)),
  },
  adminMail: {
    test: api.core.adminMail.test.handler(({ context }) => sendTestMail(adminCall(context))),
  },
  adminBackups: {
    list: api.core.adminBackups.list.handler(({ context }) => listAdminBackups(adminCall(context))),
    run: api.core.adminBackups.run.handler(({ context }) => requestBackup(adminCall(context))),
  },
  adminStatus: {
    get: api.core.adminStatus.get.handler(({ context }) => getInstanceStatus(adminCall(context))),
  },
});
