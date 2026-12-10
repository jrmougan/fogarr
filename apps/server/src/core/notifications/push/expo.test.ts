import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createExpoPushProvider, EXPO_PUSH_BATCH_SIZE, EXPO_PUSH_RECEIPTS_URL, EXPO_PUSH_SEND_URL } from "./expo";
import { PushHttpError, type FetchLike } from "./http";
import type { PushMessage } from "./provider";

// Adaptador del servicio push de Expo con un `fetch` INYECTADO (y, para las redirecciones,
// un servidor HTTP local): ninguna prueba llama al servicio real ni necesita red.

const TOKEN = (n: number) => `ExponentPushToken[prueba-${String(n).padStart(6, "0")}]`;
const message = (n: number): PushMessage => ({ to: TOKEN(n), title: "Gastos", body: "Tienes un aviso nuevo", data: { notificationId: `n${n}`, path: `/h/h1/expenses/e${n}` } });

interface Call {
  url: string;
  init: RequestInit;
  body: unknown;
}

/** `fetch` falso: guarda cada llamada y responde con lo que diga `reply`. */
function fakeFetch(reply: (call: Call, index: number) => Response | Promise<Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const call = { url, init, body: JSON.parse(String(init.body)) as unknown };
      calls.push(call);
      return reply(call, calls.length - 1);
    },
  };
}

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
const okTickets = (call: Call) => json({ data: (call.body as unknown[]).map((_, index) => ({ status: "ok", id: `ticket-${index}` })) });

async function rejection(promise: Promise<unknown>): Promise<PushHttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PushHttpError) return error;
    throw error;
  }
  throw new Error("se esperaba un fallo");
}

describe("RF-NUC-91: adaptador del servicio push de Expo", () => {
  it("RF-NUC-91 (c): envía a la dirección fija exactamente token, título, cuerpo y datos; sin credenciales, sin redirecciones y con tiempo máximo", async () => {
    const fake = fakeFetch(okTickets);
    const provider = createExpoPushProvider({ fetch: fake.fetch });
    const tickets = await provider.send([message(1), message(2)]);
    expect(tickets).toEqual([
      { ok: true, id: "ticket-0" },
      { ok: true, id: "ticket-1" },
    ]);
    expect(fake.calls).toHaveLength(1);
    const [call] = fake.calls;
    expect(call?.url).toBe(EXPO_PUSH_SEND_URL);
    expect(call?.url).toBe("https://exp.host/--/api/v2/push/send");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.redirect).toBe("error");
    expect(call?.init.credentials).toBe("omit");
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(call?.init.headers ?? {}).map((name) => name.toLowerCase())).not.toContain("authorization");
    expect(call?.body).toEqual([
      { to: TOKEN(1), title: "Gastos", body: "Tienes un aviso nuevo", data: { notificationId: "n1", path: "/h/h1/expenses/e1" }, sound: "default", channelId: "default" },
      { to: TOKEN(2), title: "Gastos", body: "Tienes un aviso nuevo", data: { notificationId: "n2", path: "/h/h1/expenses/e2" }, sound: "default", channelId: "default" },
    ]);
  });

  it("RF-NUC-91 (b): lotes de 100 como mucho; un lote vacío no llama a nada", async () => {
    const fake = fakeFetch(okTickets);
    const provider = createExpoPushProvider({ fetch: fake.fetch });
    expect(provider.batchSize).toBe(100);
    expect(await provider.send([])).toEqual([]);
    expect(fake.calls).toHaveLength(0);
    const hundred = Array.from({ length: EXPO_PUSH_BATCH_SIZE }, (_, index) => message(index));
    expect(await provider.send(hundred)).toHaveLength(100);
    expect(fake.calls).toHaveLength(1);
    await expect(provider.send([...hundred, message(100)])).rejects.toThrow(/100/);
    expect(fake.calls).toHaveLength(1);
  });

  it("RF-NUC-91 (a): errores por justificante — DeviceNotRegistered y otros, en su posición", async () => {
    const fake = fakeFetch(() =>
      json({
        data: [
          { status: "ok", id: "t1" },
          { status: "error", message: `"${TOKEN(2)}" is not a registered push notification recipient`, details: { error: "DeviceNotRegistered" } },
          { status: "error", message: "Message too big", details: { error: "MessageTooBig" } },
          { status: "error", details: { error: "<script>" } },
        ],
      }),
    );
    const tickets = await createExpoPushProvider({ fetch: fake.fetch }).send([message(1), message(2), message(3), message(4)]);
    expect(tickets).toEqual([
      { ok: true, id: "t1" },
      { ok: false, error: "DeviceNotRegistered" },
      { ok: false, error: "MessageTooBig" },
      { ok: false, error: "UNKNOWN" },
    ]);
    // El mensaje de Expo (que cita el token) no sale del adaptador.
    expect(JSON.stringify(tickets)).not.toContain(TOKEN(2));
  });

  it("RF-NUC-91 (b): 429 con Retry-After y 5xx son pasajeros; 400 no; nada del cuerpo ni del token en el mensaje", async () => {
    const tooMany = await rejection(
      createExpoPushProvider({ fetch: fakeFetch(() => json({ errors: [{ code: "TOO_MANY_REQUESTS", message: TOKEN(1) }] }, { status: 429, headers: { "retry-after": "120" } })).fetch }).send([message(1)]),
    );
    expect(tooMany).toMatchObject({ code: "HTTP_429", status: 429, retryAfterSeconds: 120 });
    expect(tooMany.retryable).toBe(true);
    expect(tooMany.message).toBe("HTTP_429");

    const down = await rejection(createExpoPushProvider({ fetch: fakeFetch(() => new Response("upstream down", { status: 503 })).fetch }).send([message(1)]));
    expect(down.retryable).toBe(true);
    expect(down.code).toBe("HTTP_503");

    const bad = await rejection(createExpoPushProvider({ fetch: fakeFetch(() => json({ errors: [{ code: "VALIDATION_ERROR", message: TOKEN(1) }] }, { status: 400 })).fetch }).send([message(1)]));
    expect(bad.retryable).toBe(false);
    expect(bad.message).not.toContain("ExponentPushToken");
  });

  it("RF-NUC-91 (b): un fallo de red o de tiempo da un código sin el mensaje original", async () => {
    const network = await rejection(
      createExpoPushProvider({
        fetch: async () => {
          throw new TypeError(`fetch failed: ${TOKEN(9)} https://exp.host/--/api/v2/push/send`);
        },
      }).send([message(9)]),
    );
    expect(network.code).toBe("NETWORK_ERROR");
    expect(network.message).toBe("NETWORK_ERROR");
    expect(network.retryable).toBe(true);

    const slow = await rejection(
      createExpoPushProvider({
        timeoutMs: 20,
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      }).send([message(1)]),
    );
    expect(slow.code).toBe("TIMEOUT");
    expect(slow.retryable).toBe(true);
  });

  it("RF-NUC-91 (b): respuesta acotada (1 MiB) y forma inesperada", async () => {
    const huge = await rejection(createExpoPushProvider({ fetch: fakeFetch(() => new Response("x".repeat(1_048_577), { status: 200 })).fetch }).send([message(1)]));
    expect(huge.code).toBe("RESPONSE_TOO_LARGE");
    const short = await rejection(createExpoPushProvider({ fetch: fakeFetch(() => json({ data: [] })).fetch }).send([message(1)]));
    expect(short.code).toBe("INVALID_ENVELOPE");
    const html = await rejection(createExpoPushProvider({ fetch: fakeFetch(() => new Response("<html>", { status: 200 })).fetch }).send([message(1)]));
    expect(html.code).toBe("INVALID_ENVELOPE");
  });

  it("RF-NUC-91 (b): tokens de varios proyectos de Expo: reparte el lote por proyecto y conserva el orden", async () => {
    const fake = fakeFetch((call, index) => {
      if (index === 0) {
        return json(
          { errors: [{ code: "PUSH_TOO_MANY_EXPERIENCE_IDS", message: "varios proyectos", details: { "@a/uno": [TOKEN(1), TOKEN(3)], "@b/dos": [TOKEN(2)] } }] },
          { status: 400 },
        );
      }
      return json({ data: (call.body as { to: string }[]).map((item) => ({ status: "ok", id: `t-${item.to}` })) });
    });
    const tickets = await createExpoPushProvider({ fetch: fake.fetch }).send([message(1), message(2), message(3)]);
    expect(tickets).toEqual([
      { ok: true, id: `t-${TOKEN(1)}` },
      { ok: true, id: `t-${TOKEN(2)}` },
      { ok: true, id: `t-${TOKEN(3)}` },
    ]);
    expect(fake.calls).toHaveLength(3);
    expect((fake.calls[1]!.body as { to: string }[]).map((item) => item.to)).toEqual([TOKEN(1), TOKEN(3)]);
  });

  it("RF-NUC-91 (b): recibos — ok, DeviceNotRegistered y sin recibo todavía; ignora los que no se pidieron", async () => {
    const fake = fakeFetch(() =>
      json({
        data: {
          t1: { status: "ok" },
          t2: { status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } },
          otro: { status: "ok" },
        },
      }),
    );
    const provider = createExpoPushProvider({ fetch: fake.fetch });
    const receipts = await provider.receipts(["t1", "t2", "t3"]);
    expect(fake.calls[0]?.url).toBe(EXPO_PUSH_RECEIPTS_URL);
    expect(fake.calls[0]?.body).toEqual({ ids: ["t1", "t2", "t3"] });
    expect([...receipts.entries()]).toEqual([
      ["t1", { ok: true }],
      ["t2", { ok: false, error: "DeviceNotRegistered" }],
    ]);
    expect(await provider.receipts([])).toEqual(new Map());
    await expect(provider.receipts(Array.from({ length: 301 }, (_, index) => `t${index}`))).rejects.toThrow(/300/);
  });
});

describe("RF-NUC-91: la llamada saliente no sigue redirecciones (servidor HTTP local)", () => {
  let server: Server;
  let base = "";
  let redirectedHits = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(307, { location: "/elsewhere" });
        response.end();
        return;
      }
      if (request.url === "/elsewhere") redirectedHits += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ status: "ok", id: "x" }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("RF-NUC-91: una redirección del servicio es un fallo de red; el token no viaja al otro destino", async () => {
    // La dirección del adaptador es fija; la prueba la desvía a este servidor local.
    const provider = createExpoPushProvider({ fetch: (_url, init) => fetch(`${base}/redirect`, init) });
    const error = await rejection(provider.send([message(1)]));
    expect(error.code).toBe("NETWORK_ERROR");
    expect(redirectedHits).toBe(0);
  });
});
