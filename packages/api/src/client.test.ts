import { describe, expect, it } from "vitest";
import { createApiClient, IDEMPOTENCY_KEY_HEADER, isOfflineProcedure } from "./client";

/** Cliente contra un `fetch` falso que guarda cada petición y responde 200 con `body`. */
function recordingClient(body: unknown) {
  const requests: Request[] = [];
  const client = createApiClient({
    baseUrl: "https://casa.ejemplo.org/api/v1",
    headers: () => ({ "X-Fogarr-Client": "mobile/0.1.0" }),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
  });
  return { client, requests };
}

describe("cliente tipado: cabeceras por llamada", () => {
  it("RF-NUC-160: envía Idempotency-Key solo en la llamada que la trae en su contexto", async () => {
    const { client, requests } = recordingClient({ reordered: true, revision: 1 });
    const input = { householdId: "h1", order: ["l1"] };
    await client.lists.lists.reorder(input, { context: { idempotencyKey: "clave-1" } });
    await client.lists.lists.reorder(input);
    expect(requests[0]?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe("clave-1");
    expect(requests[1]?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBeNull();
    // Las cabeceras comunes siguen en las dos.
    expect(requests.map((request) => request.headers.get("x-fogarr-client"))).toEqual(["mobile/0.1.0", "mobile/0.1.0"]);
  });
});

describe("procedimientos que se pueden encolar", () => {
  it("RF-NUC-162: solo los marcados offline: true en el contrato", () => {
    expect(isOfflineProcedure("core.attachments.upload")).toBe(true);
    expect(isOfflineProcedure("lists.items.check")).toBe(true);
    expect(isOfflineProcedure("core.me.update")).toBe(false);
    expect(isOfflineProcedure("core.attachments")).toBe(false);
    expect(isOfflineProcedure("core.no.existe")).toBe(false);
    expect(isOfflineProcedure("toString")).toBe(false);
  });
});
