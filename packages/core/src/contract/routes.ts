import { z } from "zod";
import { base, householdParams, householdRoute } from "./base";
import { pageOf } from "./pagination";
import {
  householdDetailSchema,
  householdModuleSchema,
  meSchema,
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
 * docs/spec/01-nucleo.md, apartado 5: `me.update`, `devices`, `households.list/create/…`,
 * `members`, `invites`, `modules.set`, `attachments`, `reminders`, `calendar`,
 * `notifications`, `activity`, `search`, `entities`, `costs`, `exports`, `sync`, `realtime`.
 */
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
    get: base
      .meta({ module: "core", permission: "core.household.read", since: 1 })
      .route({ method: "GET", path: householdRoute(""), summary: "Hogar, miembro, módulos y permisos" })
      .input(householdParams)
      .output(householdDetailSchema),
  },
  modules: {
    list: base
      .meta({ module: "core", permission: "core.household.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/modules"), summary: "Módulos del hogar y su estado" })
      .input(householdParams)
      .output(pageOf(householdModuleSchema)),
  },
};

export type CoreContract = typeof coreContract;
