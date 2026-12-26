// Arranque del servidor: entrega al núcleo el registro de módulos y sus textos y devuelve
// las piezas que `main.ts` sirve. El núcleo no importa `@/modules/*`; lo recibe aquí
// (02-arquitectura-modular.md, apartado 3.5). No abre conexiones ni puertos.
import type { JobDef } from "@/core/kernel";
import { configureOcr, insecureUrlWarning, isLocalUrl, oidcAutoRegisterWarning, publicConfigOf, SERVER_VERSION, setupCodeOf, toAuthEnv, toHermesEnv, toMailEnv, toOcrEnv, toRuntimeEnv, type Env } from "@/core/config";
import { resolveApiKeyAccess } from "@/core/api-keys";
import { activityPruneJob } from "@/core/activity";
import { configureEntityVisibility } from "@/core/entity-visibility";
import { configureAdmin, manualBackupJob, workerHeartbeatJob } from "@/core/admin";
import { configureCalendar } from "@/core/calendar";
import { attachmentsPurgeJob, configureAttachments, LocalStorage } from "@/core/attachments";
import { createAuthHttpHandler, createAuthService, createResolveActor, settleLastSeen, withLastSeen } from "@/core/auth";
import { backupJob } from "@/core/backup";
import { disconnectRootDb, getPool, pingDb } from "@/core/db/root";
import { resolveDeviceAccess } from "@/core/devices";
import { configureContacts, configureContactUsageResolver } from "@/core/contacts";
import { configureDocuments } from "@/core/documents";
import { configureCosts, syncCostCopiesJob } from "@/core/costs";
import { configureEntities, resolveEntities } from "@/core/entities";
import { configureEvents, eventJobs, eventsDispatchJob, moduleEvents, stopEventDispatch, subscribersOf } from "@/core/events";
import { configureHouseholdRemoval, householdFilesPurgeJob, householdRemoveDueJob } from "@/core/household-removal";
import { configureCrossHousehold, loadHouseholdContext } from "@/core/households";
import { configureExports, exportRunJob, ExportStorage } from "@/core/export";
import { configureListProposals } from "@/core/list-proposals";
import { createApiHandler, createHealthHandler, createHttpPieces, type ModuleRouters } from "@/core/http";
import { createTranslatorFactory, loadMessages, lookupMessage } from "@/core/i18n";
import { isActiveInstanceAdmin } from "@/core/instance";
import { configureHouseholdJobs, createJobRunner, type JobRunner } from "@/core/jobs";
import { logger, type Actor, type ModuleRegistry } from "@/core/kernel";
import { maintenanceCleanupJob } from "@/core/maintenance";
import { configureMail, createSmtpTransport } from "@/core/mail";
import { createMcpCatalog, createMcpHandler } from "@/core/mcp";
import { chatJobs, configureChat, configureNotifications, configurePush, createExpoPushProvider, emailJobs, pushJobs, stopPushKicks } from "@/core/notifications";
import { API_KEY_REQUEST_RULE, BEARER_FAILURE_RULE, clientKey, consumeRateLimit } from "@/core/rate-limit";
import { configureReminders, remindersScanJob } from "@/core/reminders";
import { configureSync, syncPruneJob } from "@/core/sync";
import { configureSearch } from "@/core/search";
import { accountEmailJob, createSsoProvisioner, passwordResetMailJob, settlePasswordResetRequests } from "@/core/users";
import { moduleMessages } from "@/modules/messages";
import type { AppDeps } from "./app";

export interface Bootstrapped extends AppDeps {
  registry: ModuleRegistry;
  jobs: JobRunner;
  /** Herramientas MCP registradas en esta instancia: las pruebas comprueban que se ejecutan todas. */
  mcpToolNames: readonly string[];
  /** Lo mismo con los *prompts* y los recursos (RF-NUC-146). */
  mcpPromptNames: readonly string[];
  mcpResourceNames: readonly string[];
  db: { close(): Promise<void> };
}

/**
 * Monta los routers de los módulos en la API, entrega al bus de eventos los eventos y las
 * suscripciones (`consumes`) del registro y prepara el resto de piezas.
 *
 * TODO(core): al implementar cada servicio, registrar aquí los proveedores de cada manifiesto.
 */

/**
 * Trabajos del núcleo (docs/spec/01-nucleo.md, apartado 9.3). Con `FOGARR_BACKUP_CRON=off` la
 * copia automática se declara sin programación: no se ejecuta sola. Los del canal push
 * (`core.notifications.deliver`, `.receipts` y `.testPush`) solo existen con `FOGARR_PUSH=expo`.
 */
export function coreJobs(env: Pick<Env, "FOGARR_ACTIVITY_RETENTION_DAYS" | "FOGARR_BACKUP_CRON" | "FOGARR_BACKUP_KEEP" | "FOGARR_DATA_DIR" | "FOGARR_PUSH"> & Partial<Pick<Env, "FOGARR_SMTP_URL" | "FOGARR_HERMES_URL">>): JobDef[] {
  return [
    attachmentsPurgeJob,
    maintenanceCleanupJob,
    eventsDispatchJob,
    exportRunJob,
    // Ficheros de los hogares borrados (RF-NUC-28).
    householdFilesPurgeJob,
    householdRemoveDueJob,
    // Avisos de los recordatorios (RF-NUC-81).
    remindersScanJob,
    // Registro de cambios de la sincronización: 90 días y compactación (RF-NUC-161).
    syncPruneJob,
    // Actividad de más de FOGARR_ACTIVITY_RETENTION_DAYS días (RF-NUC-114).
    activityPruneJob(env),
    // Importes de los registros de los módulos, igualados con sus costes (RF-NUC-128).
    syncCostCopiesJob,
    backupJob({
      cron: env.FOGARR_BACKUP_CRON === "off" ? null : env.FOGARR_BACKUP_CRON,
      keep: env.FOGARR_BACKUP_KEEP,
      dataDir: env.FOGARR_DATA_DIR,
    }),
    // Administración (RF-NUC-05 y RF-NUC-133): señal de vida del trabajador y copia a petición.
    workerHeartbeatJob,
    manualBackupJob({ dataDir: env.FOGARR_DATA_DIR }),
    // Avisos push (RF-NUC-91): solo con FOGARR_PUSH=expo.
    ...pushJobs(env.FOGARR_PUSH),
    // Correo (RF-NUC-92): solo con FOGARR_SMTP_URL.
    ...(env.FOGARR_SMTP_URL ? [...emailJobs, passwordResetMailJob, accountEmailJob] : []),
    // Telegram a través de Hermes (RF-NUC-178): solo con FOGARR_HERMES_URL.
    ...(env.FOGARR_HERMES_URL ? chatJobs : []),
  ];
}

export async function bootstrap(registry: ModuleRegistry, env: Env): Promise<Bootstrapped> {
  const runtime = toRuntimeEnv(env);
  const config = publicConfigOf(env);
  const translator = await createTranslatorFactory(moduleMessages);

  // Better Auth sobre el `Pool` del proceso. Crearlo no abre conexiones.
  const authEnv = toAuthEnv(env);
  const auth = createAuthService(authEnv, {
    // Alta automática por SSO (RF-NUC-16): por el mismo camino que el registro.
    provisionSso: createSsoProvisioner({
      descriptors: registry.descriptors,
      disabledModules: config.disabledModules,
      lifecycle: (moduleId) => registry.get(moduleId)?.lifecycle,
      personalHouseholdName: translator(config.defaultLocale)("core.household.personal"),
      defaults: { timezone: config.defaultTimezone, currency: config.defaultCurrency, locale: config.defaultLocale },
      now: () => new Date(),
    }),
  });
  const ssoWarning = oidcAutoRegisterWarning(env);
  if (ssoWarning) logger.warn(ssoWarning);
  const cookieWarning = insecureUrlWarning(env);
  if (cookieWarning) logger.warn(cookieWarning);

  // Adjuntos: almacén en disco bajo `FOGARR_DATA_DIR` y entidades de los módulos. Crear el
  // almacén no toca el disco: las carpetas se crean con la primera subida.
  const attachmentStorage = new LocalStorage(env.FOGARR_DATA_DIR);
  configureAttachments({
    storage: attachmentStorage,
    maxUploadBytes: env.FOGARR_MAX_UPLOAD_MB * 1024 * 1024,
    descriptors: registry.descriptors,
    resolver: (moduleId, entityType) => registry.get(moduleId)?.resolvers[entityType],
  });

  // Lectura de tickets (Gastos): proveedores, tiempos y límites del entorno ya validado. El
  // núcleo solo guarda la configuración; los proveedores viven en el módulo.
  const ocr = toOcrEnv(env);
  configureOcr(ocr);

  // Notificaciones: rutas de destino de las entidades y comprobación de que las claves que
  // se pasan a `notify()` tienen texto en `es` (la fuente de verdad).
  const spanish = await loadMessages("es", moduleMessages);
  const hasMessage = (key: string) => lookupMessage(spanish, key) !== key;
  configureEntities({
    descriptors: registry.descriptors,
    resolver: (moduleId, entityType) => registry.get(moduleId)?.resolvers[entityType],
  });
  // Los módulos dicen quién ve las entidades suyas que no ve todo el hogar (una lista privada): lo
  // aplican la actividad, los recordatorios, los avisos y los turnos.
  configureEntityVisibility({
    descriptors: registry.descriptors,
    visibility: registry.manifests.flatMap(({ descriptor, providers }) =>
      providers?.visibility ? [{ moduleId: descriptor.id, provider: providers.visibility }] : [],
    ),
  });
  // Costes: el único proveedor es el módulo que declare `providers.costs` (Gastos).
  const costsManifest = registry.manifests.find((manifest) => manifest.providers?.costs);
  configureCosts({
    descriptors: registry.descriptors,
    resolver: (moduleId, entityType) => registry.get(moduleId)?.resolvers[entityType],
    targets: (moduleId) => registry.get(moduleId)?.providers?.costTargets,
    copies: (moduleId) => registry.manifests.find(({ descriptor }) => descriptor.id === moduleId)?.providers?.costCopies,
    provider: costsManifest?.providers?.costs ? { moduleId: costsManifest.descriptor.id, load: costsManifest.providers.costs } : null,
    disabledModules: config.disabledModules,
  });
  // Propuestas a listas: el único destino es el módulo que declare `providers.listTarget` (Listas).
  const listTargetManifest = registry.manifests.find((manifest) => manifest.providers?.listTarget);
  configureListProposals({
    provider: listTargetManifest?.providers?.listTarget ? { moduleId: listTargetManifest.descriptor.id, load: listTargetManifest.providers.listTarget } : null,
    disabledModules: config.disabledModules,
  });
  // Agenda: los módulos que enlazan contactos dicen dónde los usan (RF-NUC-166).
  configureContacts({
    usage: registry.manifests.flatMap(({ descriptor, providers }) =>
      providers?.contactUsage ? [{ moduleId: descriptor.id, load: providers.contactUsage }] : [],
    ),
  });
  // «Dónde se usa» resuelve con la visibilidad de cada entidad (la agenda no importa `@/core/entities`).
  configureContactUsageResolver(async (ctx, refs) => (await resolveEntities(ctx, { refs })).items);
  // Archivador: tipos de documento, entidades que admiten adjuntos y sus resolutores (RF-NUC-167).
  configureDocuments({
    descriptors: registry.descriptors,
    resolver: (moduleId, entityType) => registry.get(moduleId)?.resolvers[entityType],
  });
  configureNotifications({
    descriptors: registry.descriptors,
    disabledModules: config.disabledModules,
    hasMessage,
  });
  // Recordatorios: qué entidades los admiten y qué módulos están en pausa en toda la instancia.
  configureReminders({ descriptors: registry.descriptors, disabledModules: config.disabledModules, hasMessage });

  // Sincronización (RF-NUC-161): los proveedores de los módulos de nivel `replica`.
  configureSync({
    providers: new Map(registry.manifests.flatMap((manifest) => (manifest.providers?.sync ? [[manifest.descriptor.id, manifest.providers.sync] as const] : []))),
    disabledModules: config.disabledModules,
  });

  const routers: ModuleRouters = Object.fromEntries(
    await Promise.all(
      registry.manifests.map(async (manifest) => [manifest.descriptor.id, await manifest.router()] as const),
    ),
  );
  // Lo comparten la API y MCP: las mismas credenciales, límites y contexto de hogar.
  // Anota además el último acceso de la cuenta (RF-NUC-18), sin que la petición lo espere.
  const resolveActor = withLastSeen(createResolveActor({
    getSession: auth.getSession,
    resolveDevice: (token, clientIp) => resolveDeviceAccess(token, { now: new Date(), clientIp }),
    resolveApiKey: (token, clientIp) => resolveApiKeyAccess(token, { now: new Date(), clientIp }),
    countApiKeyRequest: (apiKeyId) => consumeRateLimit(`api-key:${apiKeyId}`, API_KEY_REQUEST_RULE, new Date()),
    countBearerFailure: (clientIp) => consumeRateLimit(`bearer-failure:${clientKey(clientIp)}`, BEARER_FAILURE_RULE, new Date()),
  }));
  const loadContext = (actor: Actor, householdId: string, now: Date) =>
    loadHouseholdContext(actor, householdId, { now, descriptors: registry.descriptors, disabledModules: config.disabledModules });
  // Operaciones entre dos hogares de la misma persona (RF-GAS-08): la misma carga de contexto.
  configureCrossHousehold(loadContext);
  // Agenda (RF-NUC-100 a RF-NUC-104): los `providers.calendar` de los manifiestos.
  configureCalendar({
    providers: registry.manifests.flatMap(({ descriptor, providers }) => (providers?.calendar ? [{ moduleId: descriptor.id, load: providers.calendar }] : [])),
  });
  // Búsqueda (RF-NUC-120 a RF-NUC-122): los `providers.search` de los manifiestos.
  configureSearch({
    descriptors: registry.descriptors,
    providers: registry.manifests.flatMap(({ descriptor, providers }) => (providers?.search ? [{ moduleId: descriptor.id, load: providers.search }] : [])),
  });

  const apiHandler = createApiHandler(
    {
      resolveActor,
      auth,
      isInstanceAdmin: (userId) => isActiveInstanceAdmin(userId),
      loadHouseholdContext: loadContext,
      translator,
      descriptors: registry.descriptors,
      moduleLifecycle: (moduleId) => registry.get(moduleId)?.lifecycle,
      config,
      publicUrl: authEnv.publicUrl,
      setupToken: setupCodeOf(env)?.secret ?? null,
      now: () => new Date(),
    },
    routers,
    logger,
  );

  // Servidor MCP (`/api/mcp`): herramientas, recursos y *prompts* del núcleo y los que declara cada manifiesto.
  const mcpDeps = {
    resolveActor,
    loadHouseholdContext: loadContext,
    translator,
    descriptors: registry.descriptors,
    disabledModules: config.disabledModules,
    defaultLocale: config.defaultLocale,
    publicOrigin: runtime.publicOrigin,
    maxRequestBytes: runtime.maxRequestBytes,
    now: () => new Date(),
    logger,
  };
  const mcpModules = await Promise.all(
    registry.manifests.map(async ({ descriptor, providers }) => ({
      moduleId: descriptor.id,
      tools: (await providers?.mcp?.()) ?? [],
      resources: (await providers?.mcpResources?.()) ?? [],
      prompts: (await providers?.mcpPrompts?.()) ?? [],
    })),
  );
  const mcpCatalog = createMcpCatalog(mcpDeps, mcpModules);
  const mcp = createMcpHandler(mcpDeps, mcpCatalog);

  // Trabajos: los del núcleo y los que declaran los manifiestos de servidor. La cola usa el
  // `Pool` del proceso (no abre conexiones propias) y no arranca hasta `jobs.start()`.
  // Además, un trabajo por suscripción a un evento (`event.<evento>.<módulo>`).
  const subscribers = subscribersOf(registry.manifests);
  const jobs: JobDef[] = [...coreJobs(env), ...eventJobs(subscribers), ...registry.manifests.flatMap((manifest) => manifest.jobs ?? [])];
  const runner = createJobRunner({
    jobs,
    pool: () => {
      const pool = getPool();
      return { query: (text, values) => pool.query(text, values) };
    },
    logger,
  });
  // Bus de eventos: valida y audita en la transacción de quien emite y entrega por la cola.
  configureEvents({
    events: moduleEvents(registry.manifests),
    subscribers,
    enqueue: (job, payload) => runner.enqueue(job, payload),
    disabledModules: config.disabledModules,
  });
  // Administración de la instancia (`/admin`): del entorno, solo lo que nombra `AdminConfig`.
  configureAdmin({
    publicUrl: authEnv.publicUrl,
    descriptors: registry.descriptors,
    disabledModules: config.disabledModules,
    lifecycle: (moduleId) => registry.manifests.find(({ descriptor }) => descriptor.id === moduleId)?.lifecycle,
    personalHouseholdName: translator(config.defaultLocale)("core.household.personal"),
    defaults: { timezone: config.defaultTimezone, currency: config.defaultCurrency, locale: config.defaultLocale },
    env: {
      FOGARR_URL: env.FOGARR_URL,
      FOGARR_INSTANCE_NAME: env.FOGARR_INSTANCE_NAME,
      FOGARR_REGISTRATION: env.FOGARR_REGISTRATION,
      FOGARR_MAX_MEMBERS: env.FOGARR_MAX_MEMBERS,
      FOGARR_MAX_UPLOAD_MB: env.FOGARR_MAX_UPLOAD_MB,
      FOGARR_DATA_DIR: env.FOGARR_DATA_DIR,
      FOGARR_WORKER: env.FOGARR_WORKER,
      FOGARR_BACKUP_CRON: env.FOGARR_BACKUP_CRON,
      FOGARR_BACKUP_KEEP: env.FOGARR_BACKUP_KEEP,
      FOGARR_PUSH: env.FOGARR_PUSH,
      FOGARR_PUSH_CONTENT: env.FOGARR_PUSH_CONTENT,
      FOGARR_DEVICE_PAIRING: env.FOGARR_DEVICE_PAIRING,
    },
    ssoIssuer: authEnv.oidc?.issuer ?? null,
    ocrProviders: ocr.providers.map(({ id }) => id),
    jobs: { enqueue: (job, payload) => runner.enqueue(job, payload), status: () => runner.status() },
    startedAt: new Date(),
  });
  // Exportación de un hogar (RF-NUC-134): la genera la cola, nunca la petición.
  const exportStorage = new ExportStorage(env.FOGARR_DATA_DIR);
  configureExports({
    storage: exportStorage,
    modules: registry.manifests.map(({ descriptor, providers }) => {
      if (!providers?.export) throw new Error(`${descriptor.id}: falta providers.export`);
      return { id: descriptor.id, exporter: providers.export };
    }),
    enqueue: (job) => runner.enqueue(job),
  });
  // Ficheros de un hogar borrado (RF-NUC-28): los borra la cola, después de confirmar.
  configureHouseholdRemoval({ attachments: attachmentStorage, exports: exportStorage, enqueue: (job) => runner.enqueue(job) });
  // Canal push (RF-NUC-91): con `FOGARR_PUSH=expo`, el servicio push de Expo (dirección fija en
  // el código); con `off`, ningún proveedor y ninguna llamada externa. La entrega va SIEMPRE
  // por la cola, nunca dentro de una petición.
  configurePush({
    mode: env.FOGARR_PUSH,
    content: env.FOGARR_PUSH_CONTENT,
    provider: env.FOGARR_PUSH === "expo" ? createExpoPushProvider() : null,
    translator,
    defaultLocale: config.defaultLocale,
    enqueue: (job, payload) => runner.enqueue(job, payload),
  });
  // Correo opcional (RF-NUC-92): sin `FOGARR_SMTP_URL`, apagado del todo.
  const mailEnv = toMailEnv(env);
  configureMail({
    transport: mailEnv && createSmtpTransport(mailEnv),
    publicUrl: authEnv.publicUrl,
    instanceName: config.instanceName,
    translator,
    defaultLocale: config.defaultLocale,
    insecure: mailEnv?.tls === "off" && !isLocalUrl(`http://${mailEnv.host.includes(":") ? `[${mailEnv.host}]` : mailEnv.host}`),
    enqueue: (job, payload) => runner.enqueue(job, payload),
  });
  // Telegram a través de Hermes (RF-NUC-178): sin `FOGARR_HERMES_URL`, apagado del todo.
  configureChat({
    hermes: toHermesEnv(env),
    publicUrl: authEnv.publicUrl,
    translator,
    defaultLocale: config.defaultLocale,
    enqueue: (job, payload) => runner.enqueue(job, payload),
  });
  // Trabajos de hogar de los módulos: no visitan los hogares de un módulo retirado.
  configureHouseholdJobs({ disabledModules: config.disabledModules });
  if (env.FOGARR_BACKUP_CRON === "off") {
    logger.warn({}, "FOGARR_BACKUP_CRON=off: no hay copia de seguridad automática de la base de datos");
  }
  return {
    registry,
    env: runtime,
    apiHandler,
    mcp,
    mcpToolNames: mcpCatalog.names,
    mcpPromptNames: mcpCatalog.prompts.names,
    mcpResourceNames: mcpCatalog.resources.names,
    auth: createAuthHttpHandler({
      handler: auth.handler,
      ssoHandler: auth.ssoHandler,
      publicUrl: authEnv.publicUrl,
      translator,
      defaultLocale: config.defaultLocale,
      now: () => new Date(),
    }),
    health: createHealthHandler({ version: SERVER_VERSION, pingDb }),
    http: createHttpPieces({ env: runtime, logger, translator, defaultLocale: config.defaultLocale }),
    // Al parar, primero se cancelan los pases de entrega de eventos programados.
    jobs: {
      jobs: runner.jobs,
      start: (options) => runner.start(options),
      enqueue: (name, payload) => runner.enqueue(name, payload),
      status: () => runner.status(),
      stop: async () => {
        stopEventDispatch();
        stopPushKicks();
        await runner.stop();
      },
    },
    db: {
      close: async () => {
        await settleLastSeen();
        await settlePasswordResetRequests();
        await disconnectRootDb();
      },
    },
  };
}
