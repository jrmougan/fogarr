import { api } from "@/core/http";
import { listPets } from "../server/pets.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const petsRouter = api.pets.router({
  pets: {
    list: api.pets.pets.list.handler(({ input, context }) => listPets(context.ctx, input)),
  },
});
