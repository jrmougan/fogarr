import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useExpense, useExpenses, useRemoveExpense } from "@fogarr/module-expenses/client/use-expenses";
import { renderHookWithApp } from "@/testing/render";

// Hooks compartidos de los gastos (los mismos en la web y en la aplicación), con los
// proveedores reales de la web y un `fetch` de prueba que hace de servidor: sin red.

const H = "h1";
const BASE = `/api/v1/households/${H}/expenses/expenses`;

function expenseServer() {
  let deleted = false;
  const reads = { detail: 0, list: 0 };
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (request.method === "DELETE" && path === `${BASE}/e1`) {
      deleted = true;
      return Response.json({ id: "e1" });
    }
    if (request.method === "GET" && path === `${BASE}/e1`) {
      reads.detail += 1;
      if (deleted) return Response.json({ defined: true, code: "NOT_FOUND", status: 404, message: "No encontrado" }, { status: 404 });
      return Response.json({ id: "e1", description: "Luz" });
    }
    if (request.method === "GET" && path === BASE) {
      reads.list += 1;
      return Response.json({ items: deleted ? [] : [{ id: "e1" }], nextCursor: null, summary: { count: deleted ? 0 : 1, totalCents: 0 } });
    }
    return new Response(null, { status: 404 });
  };
  return { fetch, reads };
}

describe("hooks de los gastos", () => {
  it("RF-GAS-05: al borrar un gasto se refresca el listado, pero el detalle del gasto borrado no se vuelve a pedir (no hay 404)", async () => {
    const server = expenseServer();
    const { result } = await renderHookWithApp(() => ({ detail: useExpense(H, "e1"), list: useExpenses(H), remove: useRemoveExpense() }), { fetch: server.fetch });
    await waitFor(() => expect(result.current.detail.isSuccess && result.current.list.isSuccess).toBe(true));
    expect(server.reads).toEqual({ detail: 1, list: 1 });

    await act(() => result.current.remove.mutateAsync({ householdId: H, expenseId: "e1" }));

    await waitFor(() => expect(server.reads.list).toBe(2));
    expect(server.reads.detail).toBe(1);
  });
});
