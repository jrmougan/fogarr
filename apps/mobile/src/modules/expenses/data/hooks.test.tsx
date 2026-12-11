import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OutboxEntry } from "@/core/db";
import { useCreateTagNow, useExpenseTimeline } from "./hooks";
import { CREATE_EXPENSE_PROCEDURE } from "./pending-expenses";

// Los hooks de la aplicación de verdad. El listado compartido (`useExpenseList`) se sustituye
// para anotar los parámetros con los que se pediría al servidor y devolver su respuesta; la
// cola es una lista de entradas. La creación de etiquetas usa una mutación real de TanStack
// Query contra un servidor simulado.
const mockListCalls: Array<Record<string, unknown>> = [];
let mockEntries: OutboxEntry[] = [];
const mockTagCalls: Array<Record<string, unknown>> = [];
const mockEnqueued: unknown[] = [];

jest.mock("expo-sqlite", () => ({}));
jest.mock("expo-sqlite/kv-store", () => ({}));
jest.mock("expo-file-system", () => ({}));
jest.mock("@/core/cache", () => ({ useOnline: () => true }));
jest.mock("@/core/outbox", () => ({
  useOutbox: () => ({ entries: mockEntries, active: true, enqueue: async (entry: unknown) => mockEnqueued.push(entry), enqueueUpload: async (entry: unknown) => mockEnqueued.push(entry) }),
}));
jest.mock("@fogarr/module-expenses/client/use-expenses", () => ({
  useExpenseList: (_householdId: string, filters: Record<string, unknown>, options: Record<string, unknown>) => {
    mockListCalls.push({ ...filters, ...options });
    return { data: { pages: [{ items: [], nextCursor: null, summary: { count: 4, totalCents: 9900 } }] }, dataUpdatedAt: 1 };
  },
}));
jest.mock("@fogarr/module-expenses/client/api", () => ({
  useExpensesApi: () => ({ tags: { list: { queryKey: ({ input }: { input: { householdId: string } }) => ["expenses", "tags", "list", input.householdId] } } }),
}));
jest.mock("@fogarr/module-expenses/client/use-tags", () => ({
  useTags: () => ({ data: undefined }),
  useCreateTag: () =>
    jest.requireActual<typeof import("@tanstack/react-query")>("@tanstack/react-query").useMutation({
      mutationFn: async (input: Record<string, unknown>) => {
        mockTagCalls.push(input);
        if (input["name"] === "Repetida") throw Object.assign(new Error("DUPLICATE_TAG"), { code: "DUPLICATE_TAG", status: 409 });
        return { id: "tag-new", name: String(input["name"]), color: "#8b5cf6" };
      },
    }),
}));

function queued(id: string): OutboxEntry {
  return {
    id: `entry-${id}`,
    serverId: "s1",
    householdId: "h1",
    procedure: CREATE_EXPENSE_PROCEDURE,
    input: { householdId: "h1", id, description: `Pendiente ${id}`, amountCents: 500, date: "2026-12-11", categoryId: "cat-other", paidByMemberId: "m-ana" },
    status: "PENDING",
    createdAt: "2026-12-11T10:00:00.000Z",
  } as unknown as OutboxEntry;
}

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  mockListCalls.length = 0;
  mockTagCalls.length = 0;
  mockEnqueued.length = 0;
  mockEntries = [queued("p1"), queued("p2")];
  // Sin recolección por tiempo: ningún temporizador queda vivo al terminar.
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } });
});

describe("useExpenseTimeline (aplicación)", () => {
  it("RF-GAS-07 (aplicación): sin filtros pide la cronología sin parámetros y enseña las altas de la cola arriba", async () => {
    const { result } = await renderHook(() => useExpenseTimeline("h1"), { wrapper });
    expect(mockListCalls.at(-1)).toEqual({ q: undefined, categoryIds: undefined, tagIds: undefined, paidByMemberId: undefined, from: undefined, to: undefined, hasReceipt: false, limit: 30 });
    expect(result.current.filtered).toBe(false);
    expect(result.current.pending.map((expense) => expense.id).sort()).toEqual(["p1", "p2"]);
    expect(result.current.hiddenPendingCount).toBe(0);
    expect(result.current.summary).toEqual({ count: 4, totalCents: 9900 });
  });

  it("RF-GAS-07 (aplicación): con filtros pide al servidor los mismos parámetros que la web y no mezcla las altas de la cola, que aún no están filtradas", async () => {
    const { result } = await renderHook(() => useExpenseTimeline("h1", { q: "pan", category: "cat-food", tag: "tag-trip", payer: "m-bea", from: "2026-12-01", to: "2026-12-31", receipt: "yes" }), { wrapper });
    expect(mockListCalls.at(-1)).toEqual({ q: "pan", categoryIds: ["cat-food"], tagIds: ["tag-trip"], paidByMemberId: "m-bea", from: "2026-12-01", to: "2026-12-31", hasReceipt: true, limit: 30 });
    expect(result.current.filtered).toBe(true);
    expect(result.current.pending).toEqual([]);
    expect(result.current.hiddenPendingCount).toBe(2);
    // El resumen es el del filtro completo, tal como lo calcula el servidor.
    expect(result.current.summary).toEqual({ count: 4, totalCents: 9900 });
  });
});

describe("useCreateTagNow (aplicación)", () => {
  it("RF-GAS-47 (aplicación): crea la etiqueta directamente (no por la cola), la mete en la lista guardada del hogar y avisa con ella", async () => {
    client.setQueryData(["expenses", "tags", "list", "h1"], { items: [{ id: "tag-old", name: "Casa", color: "#000000" }], nextCursor: null });
    const created: unknown[] = [];
    const { result } = await renderHook(() => useCreateTagNow("h1"), { wrapper });
    await act(async () => {
      result.current.create("Viaje", (tag) => created.push(tag));
    });
    await waitFor(() => expect(created).toHaveLength(1));
    expect(mockTagCalls).toEqual([{ householdId: "h1", name: "Viaje" }]);
    expect(mockEnqueued).toEqual([]);
    expect(created[0]).toMatchObject({ id: "tag-new", name: "Viaje" });
    expect(client.getQueryData<{ items: Array<{ id: string }> }>(["expenses", "tags", "list", "h1"])?.items.map((tag) => tag.id)).toEqual(["tag-old", "tag-new"]);
  });

  it("RF-GAS-47 CA1 (aplicación): si el servidor la rechaza, no se marca nada y queda el error para enseñarlo", async () => {
    const created: unknown[] = [];
    const { result } = await renderHook(() => useCreateTagNow("h1"), { wrapper });
    await act(async () => {
      result.current.create("Repetida", (tag) => created.push(tag));
    });
    await waitFor(() => expect(result.current.error).toMatchObject({ code: "DUPLICATE_TAG" }));
    expect(created).toEqual([]);
    expect(client.getQueryData(["expenses", "tags", "list", "h1"])).toBeUndefined();
  });
});
