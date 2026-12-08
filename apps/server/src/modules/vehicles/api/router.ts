import { api } from "@/core/http";
import { listVehicles } from "../server/vehicles.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const vehiclesRouter = api.vehicles.router({
  vehicles: {
    list: api.vehicles.vehicles.list.handler(({ input, context }) => listVehicles(context.ctx, input)),
  },
});
