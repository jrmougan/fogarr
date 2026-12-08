import { api } from "@/core/http";
import { listLists } from "../server/lists.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const listsRouter = api.lists.router({
  lists: {
    list: api.lists.lists.list.handler(({ input, context }) => listLists(context.ctx, input)),
  },
});
