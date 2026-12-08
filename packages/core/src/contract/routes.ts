import { z } from "zod";
import { base, householdParams, householdRoute } from "./base";
import { pageOf } from "./pagination";
import { householdDetailSchema, householdModuleSchema, serverMetaSchema } from "./schemas";

/**
 * Rutas del núcleo. El esqueleto define solo las que ya están implementadas de extremo
 * a extremo (un procedimiento del contrato sin implementar no compila en el servidor).
 *
 * TODO(core): añadir, al implementar cada servicio, el resto de procedimientos de
 * docs/spec/01-nucleo.md, apartado 5: `setup`, `me`, `devices`, `households.list/create/…`,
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
