import { api } from "@/core/http";
import { listProperties } from "../server/properties.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const maintenanceRouter = api.maintenance.router({
  properties: {
    list: api.maintenance.properties.list.handler(({ input, context }) => listProperties(context.ctx, input)),
  },
});
