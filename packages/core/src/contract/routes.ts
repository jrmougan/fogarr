import { z } from "zod";
import { base, householdParams, householdRoute } from "./base";
import { pageOf } from "./pagination";
import {
  householdCreateInputSchema,
  householdDetailSchema,
  householdModuleSchema,
  householdSetStatusInputSchema,
  householdSummarySchema,
  householdUpdateInputSchema,
  memberCreateInputSchema,
  memberListInputSchema,
  memberRemoveInputSchema,
  memberRemoveOutputSchema,
  memberSchema,
  memberUpdateInputSchema,
  meSchema,
  moduleSetInputSchema,
  serverMetaSchema,
  setupRunInputSchema,
  setupRunOutputSchema,
  setupStatusSchema,
} from "./schemas";

/**
 * Rutas del núcleo. El esqueleto define solo las que ya están implementadas de extremo
 * a extremo (un procedimiento del contrato sin implementar no compila en el servidor).
 *
 * TODO(core): añadir, al implementar cada servicio, el resto de procedimientos de
 * docs/spec/01-nucleo.md, apartado 5: `me.update`, `devices`, `households.setType/remove/
 * transferOwnership`, `members.leaveCheck/…ModuleAccess/setPreferences`, `invites`,
 * `modules.…Settings`, `attachments`, `reminders`, `calendar`, `notifications`, `activity`,
 * `search`, `entities`, `costs`, `exports`, `sync`, `realtime`.
 */

/** El tipo de hogar no admite la operación (RF-NUC-20). */
const POLICY_NOT_ALLOWED = { status: 409, message: "Este tipo de hogar no lo permite" } as const;
/** Siempre queda al menos un propietario activo (RF-NUC-35). */
const LAST_OWNER = { status: 409, message: "El hogar no puede quedarse sin propietario" } as const;

const memberParams = householdParams.extend({ memberId: z.string().min(1).max(64) });
const moduleParams = householdParams.extend({ moduleId: z.string().min(1).max(64) });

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
    run: base
      .meta({ public: true, since: 2 })
      .errors({ SETUP_ALREADY_DONE: { status: 409, message: "La instalación ya se ha completado" } })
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
      .errors({ FEATURE_DISABLED: { status: 403, message: "Función no disponible" } })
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
      .route({ method: "POST", path: householdRoute("/status"), summary: "Archiva o reabre el hogar" })
      .input(householdParams.extend(householdSetStatusInputSchema.shape))
      .output(householdDetailSchema),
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
        HOUSEHOLD_FULL: { status: 409, message: "El hogar ha alcanzado el máximo de miembros" },
      })
      .route({ method: "POST", path: householdRoute("/members"), successStatus: 201, summary: "Añade un miembro sin cuenta" })
      .input(householdParams.extend(memberCreateInputSchema.shape))
      .output(memberSchema),
    // «Propio, o `core.member.manage`»: la guarda solo exige ser miembro; el servicio decide
    // según de quién sea la ficha y qué se cambie.
    update: base
      .meta({ module: "core", permission: "core.household.read", since: 3 })
      .errors({ POLICY_NOT_ALLOWED, LAST_OWNER })
      .route({ method: "PATCH", path: householdRoute("/members/{memberId}"), summary: "Cambia el nombre o el rol de un miembro" })
      .input(memberParams.extend(memberUpdateInputSchema.shape))
      .output(memberSchema),
    // Propio = salir del hogar (también archivado); ajeno = expulsar (`core.member.manage`).
    remove: base
      .meta({ module: "core", permission: "core.household.read", since: 3 })
      .errors({ POLICY_NOT_ALLOWED, LAST_OWNER })
      .route({ method: "DELETE", path: householdRoute("/members/{memberId}"), summary: "Salir del hogar o expulsar a un miembro" })
      .input(memberParams.extend(memberRemoveInputSchema.shape))
      .output(memberRemoveOutputSchema),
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
};

export type CoreContract = typeof coreContract;
