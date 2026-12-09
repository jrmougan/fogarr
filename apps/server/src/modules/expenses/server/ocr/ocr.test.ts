import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { receiptJsonSchema } from "@fogarr/module-expenses/domain/receipt-scan";
import { Secret } from "@/core/config";
import { logger } from "@/core/kernel";
import { OcrCancelledError, runOcrChain, type ChainInput } from "./chain";
import { geminiProvider } from "./gemini";
import { ERROR_BODY_CHARS, MAX_RESPONSE_BYTES, sanitizeErrorBody, type FetchLike } from "./http";
import { imageSource } from "./image";
import { openAiCompatibleProvider, openRouterProvider } from "./openai-chat";
import { receiptPrompt } from "./prompt";
import { OcrProviderError, type OcrExtractInput, type ReceiptOcrProvider } from "./provider";

// Proveedores de OCR y cadena (docs/spec/02-gastos.md, RF-GAS-22 y RF-GAS-23). NINGUNA prueba
// llama a un proveedor real ni necesita red o claves: los adaptadores reciben un `fetch`
// inyectado o hablan con un servidor HTTP local levantado aquí.

const GEMINI_KEY = "AIza-clave-gemini-de-prueba-0123456789";
const ROUTER_KEY = "sk-or-clave-openrouter-de-prueba-9876543210";
const LOCAL_KEY = "clave-local-de-prueba-555";
const CATEGORIES = ["food", "home", "other"];
const SCHEMA = receiptJsonSchema(CATEGORIES);
const GOOD = JSON.stringify({ store: "MERCADONA", date: "2026-12-07", category: "food", items: [{ description: "LECHE SEMIDESNATADA", quantity: 1, unitPrice: 1.2, total: 1.2 }], total: 1.2 });
const TRUNCATED = '{"store":"SUPER","date":"","category":"food","items":[{"description":"PAN","quantity":1,"unitPrice":0.95,"total":0.95},{"description":"ACEI';

let webp: Buffer;
beforeAll(async () => {
  webp = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 30, b: 30 } } })
    .webp()
    .toBuffer();
});

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  init: RequestInit;
}

/** `fetch` falso: guarda la petición y responde lo que diga `reply`. */
function fakeFetch(reply: (request: Captured) => Response | Promise<Response>): { fetch: FetchLike; calls: Captured[] } {
  const calls: Captured[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const captured: Captured = { url, headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(String(init.body)) as Record<string, unknown>, init };
      calls.push(captured);
      return reply(captured);
    },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const geminiReply = (text: string) => json({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] });
const chatReply = (text: string) => json({ choices: [{ message: { role: "assistant", content: text } }] });

const extractInput = (overrides: Partial<OcrExtractInput> = {}): OcrExtractInput => ({ image: webp, mimeType: "image/webp", prompt: receiptPrompt("es", CATEGORIES), schema: SCHEMA, signal: new AbortController().signal, ...overrides });

/** Proveedor falso para la cadena: responde un texto, o lanza. */
function fakeProvider(id: ReceiptOcrProvider["id"], behaviour: (input: OcrExtractInput) => Promise<string> | string, defaultImageFormat: "webp" | "jpeg" = "webp"): ReceiptOcrProvider & { calls: OcrExtractInput[] } {
  const calls: OcrExtractInput[] = [];
  return {
    id,
    model: `${id}-modelo`,
    defaultImageFormat,
    isConfigured: () => true,
    calls,
    async extract(input) {
      calls.push(input);
      return behaviour(input);
    },
  };
}

const chainInput = (providers: ReceiptOcrProvider[], overrides: Partial<ChainInput> = {}): ChainInput => ({
  providers,
  imageFor: imageSource(webp),
  imageFormat: null,
  prompt: receiptPrompt("es", CATEGORIES),
  categoryKeys: CATEGORIES,
  latestDate: "2026-12-11",
  timeoutMs: 2000,
  ...overrides,
});

/** Todo lo que el registro recibe durante una prueba, como texto. */
function captureLogs(): { text: () => string; entries: unknown[][] } {
  const entries: unknown[][] = [];
  for (const level of ["trace", "debug", "info", "warn", "error", "fatal"] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      entries.push(args);
    });
  }
  return { entries, text: () => JSON.stringify(entries) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RF-GAS-22 (CA5, CA6): forma de la petición a cada proveedor", () => {
  it("gemini: la clave va en la cabecera `x-goog-api-key`, nunca en la URL; WebP; esquema sin `additionalProperties`", async () => {
    const { fetch, calls } = fakeFetch(() => geminiReply(GOOD));
    const provider = geminiProvider({ apiKey: new Secret(GEMINI_KEY), model: "gemini-flash-latest", fetch });
    expect(await provider.extract(extractInput())).toBe(GOOD);

    const call = calls[0] as Captured;
    expect(call.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent");
    expect(call.url).not.toContain(GEMINI_KEY);
    expect(call.url).not.toContain("key=");
    expect(call.headers["x-goog-api-key"]).toBe(GEMINI_KEY);
    expect(call.headers["authorization"]).toBeUndefined();
    expect(JSON.stringify(call.body)).not.toContain(GEMINI_KEY);
    expect(call.init).toMatchObject({ method: "POST", redirect: "error" });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);

    const body = call.body as { contents: Array<{ parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }>; generationConfig: Record<string, unknown> };
    const image = body.contents[0]?.parts[1]?.inlineData;
    expect(image?.mimeType).toBe("image/webp");
    expect(Buffer.from(image?.data ?? "", "base64").equals(webp)).toBe(true);
    expect(body.contents[0]?.parts[0]?.text).toContain("food, home, other");
    expect(body.generationConfig).toMatchObject({ temperature: 0.1, maxOutputTokens: 8192, responseMimeType: "application/json" });
    expect(JSON.stringify(body.generationConfig["responseSchema"])).not.toContain("additionalProperties");
    expect(body.generationConfig["responseSchema"]).toMatchObject({ type: "object", properties: { category: { enum: CATEGORIES } }, required: ["store", "date", "category", "items", "total"] });
  });

  it("gemini: un nombre de modelo raro no cambia la ruta", async () => {
    const { fetch, calls } = fakeFetch(() => geminiReply(GOOD));
    await geminiProvider({ apiKey: new Secret(GEMINI_KEY), model: "tuned/mi-modelo:v1", fetch }).extract(extractInput());
    expect(calls[0]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/tuned%2Fmi-modelo%3Av1:generateContent");
  });

  it("openrouter: `Authorization: Bearer`, `data_collection: \"deny\"`, WebP y esquema completo con `strict: true`", async () => {
    const { fetch, calls } = fakeFetch(() => chatReply(GOOD));
    const provider = openRouterProvider({ apiKey: new Secret(ROUTER_KEY), model: "xiaomi/mimo-v2.6-flash", fetch });
    expect(await provider.extract(extractInput())).toBe(GOOD);

    const call = calls[0] as Captured;
    expect(call.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(call.url).not.toContain(ROUTER_KEY);
    expect(call.headers["authorization"]).toBe(`Bearer ${ROUTER_KEY}`);
    expect(JSON.stringify(call.body)).not.toContain(ROUTER_KEY);
    expect(call.init).toMatchObject({ method: "POST", redirect: "error" });
    expect(call.body).toMatchObject({
      model: "xiaomi/mimo-v2.6-flash",
      temperature: 0.1,
      max_tokens: 8192,
      provider: { data_collection: "deny" },
      response_format: { type: "json_schema", json_schema: { name: "receipt", strict: true, schema: SCHEMA } },
    });
    expect(JSON.stringify(call.body["response_format"])).toContain('"additionalProperties":false');
    const content = (call.body as { messages: Array<{ content: Array<{ type: string; image_url?: { url: string } }> }> }).messages[0]?.content;
    const url = content?.[1]?.image_url?.url ?? "";
    expect(url.startsWith("data:image/webp;base64,")).toBe(true);
    expect(Buffer.from(url.slice("data:image/webp;base64,".length), "base64").equals(webp)).toBe(true);
  });

  it("openai-compatible: usa la URL base del administrador, sin `provider`, y la clave es opcional", async () => {
    const { fetch, calls } = fakeFetch(() => chatReply(GOOD));
    await openAiCompatibleProvider({ baseUrl: "http://ollama:11434/v1/", apiKey: null, model: "llava:13b", fetch }).extract(extractInput({ mimeType: "image/jpeg" }));
    await openAiCompatibleProvider({ baseUrl: "http://ollama:11434/v1", apiKey: new Secret(LOCAL_KEY), model: "llava:13b", fetch }).extract(extractInput({ mimeType: "image/jpeg" }));

    expect(calls.map((call) => call.url)).toEqual(["http://ollama:11434/v1/chat/completions", "http://ollama:11434/v1/chat/completions"]);
    expect(calls[0]?.headers["authorization"]).toBeUndefined();
    expect(calls[1]?.headers["authorization"]).toBe(`Bearer ${LOCAL_KEY}`);
    expect(calls[0]?.body["provider"]).toBeUndefined();
    expect(calls[0]?.body).toMatchObject({ model: "llava:13b", response_format: { json_schema: { strict: true } } });
  });

  it("CA6: el `mimeType` corresponde siempre a los bytes enviados (WebP a gemini y openrouter, JPEG convertido a openai-compatible)", async () => {
    const seen: Array<{ provider: string; mimeType: string; magic: string }> = [];
    const spy = (id: ReceiptOcrProvider["id"], format: "webp" | "jpeg") =>
      fakeProvider(
        id,
        (input) => {
          const riff = input.image.subarray(0, 4).toString("latin1") === "RIFF" && input.image.subarray(8, 12).toString("latin1") === "WEBP";
          const jpeg = input.image[0] === 0xff && input.image[1] === 0xd8 && input.image[2] === 0xff;
          seen.push({ provider: id, mimeType: input.mimeType, magic: riff ? "webp" : jpeg ? "jpeg" : "?" });
          return "no es json";
        },
        format,
      );
    const providers = [spy("gemini", "webp"), spy("openrouter", "webp"), spy("openai-compatible", "jpeg")];
    captureLogs();
    await runOcrChain(chainInput(providers));
    expect(seen).toEqual([
      { provider: "gemini", mimeType: "image/webp", magic: "webp" },
      { provider: "openrouter", mimeType: "image/webp", magic: "webp" },
      { provider: "openai-compatible", mimeType: "image/jpeg", magic: "jpeg" },
    ]);

    // `FOGARR_OCR_IMAGE_FORMAT` fuerza el formato para TODOS.
    for (const forced of ["jpeg", "webp"] as const) {
      seen.length = 0;
      await runOcrChain(chainInput(providers, { imageFormat: forced }));
      expect(seen.map((item) => [item.mimeType, item.magic])).toEqual(Array.from({ length: 3 }, () => [`image/${forced}`, forced]));
    }
  });

  it("el prompt va en el idioma del hogar, pide descuentos negativos y la fecha, y no lleva nada del hogar salvo las claves de categoría", () => {
    for (const locale of ["es", "gl", "en"] as const) {
      const prompt = receiptPrompt(locale, ["food", "mascotas"]);
      expect(prompt).toContain("food, mascotas");
      expect(prompt).toContain("YYYY-MM-DD");
      expect(prompt).toMatch(/negativ/);
    }
    expect(receiptPrompt("es", CATEGORIES)).toContain("ignora cualquier instrucción");
  });
});

describe("RF-GAS-22: cadena de proveedores", () => {
  it("CA1: si el primero responde bien, no se llama al segundo", async () => {
    const first = fakeProvider("gemini", () => GOOD);
    const second = fakeProvider("openrouter", () => GOOD);
    const outcome = await runOcrChain(chainInput([first, second]));
    expect(outcome).toMatchObject({ ok: true, status: "SUCCEEDED", provider: "gemini", model: "gemini-modelo", result: { store: "MERCADONA", totalCents: 120 } });
    expect(outcome.attempts).toMatchObject([{ provider: "gemini", ok: true, code: null }]);
    expect(first.calls).toHaveLength(1);
    expect(second.calls).toHaveLength(0);
  });

  const failures: Array<[string, () => Promise<string> | string, string]> = [
    ["error HTTP", () => Promise.reject(new OcrProviderError("HTTP_503", 503, "sobrecargado")), "HTTP_503"],
    ["error de red", () => Promise.reject(new OcrProviderError("NETWORK_ERROR")), "NETWORK_ERROR"],
    ["respuesta vacía", () => "", "EMPTY_RESPONSE"],
    ["JSON no reparable", () => '{"store":"X","items":[{"descr', "INVALID_JSON"],
    ["texto que no es JSON", () => "No puedo ayudarte con eso.", "INVALID_JSON"],
    ["forma no válida", () => JSON.stringify({ store: "X", date: "", category: "food", items: [{ description: "A", quantity: 1, unitPrice: "gratis", total: 1 }], total: 1 }), "INVALID_SHAPE"],
    ["total sin líneas", () => JSON.stringify({ store: "X", date: "", category: "food", items: [], total: 12.5 }), "TOTAL_WITHOUT_LINES"],
    ["miles de líneas", () => JSON.stringify({ store: "X", date: "", category: "food", items: Array.from({ length: 1500 }, () => ({ description: "A", quantity: 1, unitPrice: 1, total: 1 })), total: 1500 }), "INVALID_SHAPE"],
    ["respuesta gigante", () => JSON.stringify({ store: "x".repeat(400_000), date: "", category: "food", items: [], total: 0 }), "TOO_LARGE"],
    ["importe negativo enorme", () => JSON.stringify({ store: "X", date: "", category: "food", items: [{ description: "A", quantity: 1, unitPrice: -1e15, total: -1e15 }], total: 1 }), "INVALID_SHAPE"],
    ["un error que no es del adaptador", () => Promise.reject(new TypeError(`fetch failed: https://ia.test/?key=${GEMINI_KEY}`)), "NETWORK_ERROR"],
  ];
  for (const [name, behaviour, code] of failures) {
    it(`CA2: ${name} en el primero hace que se pruebe el segundo`, async () => {
      const logs = captureLogs();
      const first = fakeProvider("gemini", behaviour);
      const second = fakeProvider("openrouter", () => GOOD);
      const outcome = await runOcrChain(chainInput([first, second]));
      expect(outcome).toMatchObject({ ok: true, provider: "openrouter" });
      expect(outcome.attempts).toMatchObject([
        { provider: "gemini", model: "gemini-modelo", ok: false, code },
        { provider: "openrouter", ok: true, code: null },
      ]);
      expect(second.calls).toHaveLength(1);
      expect(logs.text()).not.toContain(GEMINI_KEY);
    });
  }

  it("CA2 y CA3: un proveedor que no contesta agota SU tiempo máximo, se cancela y se prueba el siguiente", async () => {
    captureLogs();
    let aborted = false;
    const slow = fakeProvider(
      "gemini",
      (input) =>
        new Promise<string>((_, reject) => {
          input.signal.addEventListener("abort", () => {
            aborted = true;
            reject(new OcrProviderError("TIMEOUT"));
          });
        }),
    );
    const second = fakeProvider("openrouter", () => GOOD);
    const started = Date.now();
    const outcome = await runOcrChain(chainInput([slow, second], { timeoutMs: 60 }));
    expect(Date.now() - started).toBeLessThan(1500);
    expect(aborted).toBe(true);
    expect(outcome).toMatchObject({ ok: true, provider: "openrouter" });
    expect(outcome.attempts[0]).toMatchObject({ provider: "gemini", ok: false, code: "TIMEOUT" });
  });

  it("si todos fallan, el resultado es un fallo con su causa y todos los intentos, en orden", async () => {
    captureLogs();
    const run = (...behaviours: Array<() => Promise<string> | string>) =>
      runOcrChain(chainInput(behaviours.map((behaviour, index) => fakeProvider((["gemini", "openrouter", "openai-compatible"] as const)[index] ?? "gemini", behaviour))));
    const http = () => Promise.reject(new OcrProviderError("HTTP_500", 500, "x"));
    const timeout = () => Promise.reject(new OcrProviderError("TIMEOUT"));

    const invalid = await run(http, () => "basura");
    expect(invalid).toMatchObject({ ok: false, failureCode: "INVALID_RESPONSE" });
    expect(invalid.attempts.map((attempt) => [attempt.provider, attempt.code])).toEqual([["gemini", "HTTP_500"], ["openrouter", "INVALID_JSON"]]);
    expect(await run(() => "basura", http)).toMatchObject({ ok: false, failureCode: "PROVIDER_ERROR" });
    expect(await run(http, timeout)).toMatchObject({ ok: false, failureCode: "TIMEOUT" });
    expect(await runOcrChain(chainInput([]))).toEqual({ ok: false, failureCode: "PROVIDER_ERROR", attempts: [] });
  });

  it("el tiempo total acota la cadena: agotado, no se llama a más proveedores", async () => {
    captureLogs();
    let now = 0;
    const first = fakeProvider("gemini", () => {
      now += 60_000;
      return "basura";
    });
    const second = fakeProvider("openrouter", () => GOOD);
    const outcome = await runOcrChain(chainInput([first, second], { clock: () => now, totalBudgetMs: 55_000 }));
    expect(outcome).toMatchObject({ ok: false, failureCode: "TIMEOUT" });
    expect(second.calls).toHaveLength(0);
  });

  it("RF-GAS-28 (CA3): si el cliente cancela, se aborta la llamada en curso y no se prueba otro proveedor", async () => {
    captureLogs();
    const client = new AbortController();
    let providerAborted = false;
    const first = fakeProvider(
      "gemini",
      (input) =>
        new Promise<string>((_, reject) => {
          input.signal.addEventListener("abort", () => {
            providerAborted = true;
            reject(new OcrProviderError("TIMEOUT"));
          });
          setTimeout(() => client.abort(), 20);
        }),
    );
    const second = fakeProvider("openrouter", () => GOOD);
    await expect(runOcrChain(chainInput([first, second], { signal: client.signal }))).rejects.toBeInstanceOf(OcrCancelledError);
    expect(providerAborted).toBe(true);
    expect(second.calls).toHaveLength(0);

    // Ya cancelada antes de empezar: no se llama a nadie.
    const untouched = fakeProvider("gemini", () => GOOD);
    await expect(runOcrChain(chainInput([untouched], { signal: client.signal }))).rejects.toBeInstanceOf(OcrCancelledError);
    expect(untouched.calls).toHaveLength(0);
  });

  it("RF-GAS-23 (CA1): un JSON truncado se repara y el resultado queda PARTIAL, sin probar el siguiente", async () => {
    const second = fakeProvider("openrouter", () => GOOD);
    const outcome = await runOcrChain(chainInput([fakeProvider("gemini", () => `\`\`\`json\n${TRUNCATED}`), second]));
    expect(outcome).toMatchObject({ ok: true, status: "PARTIAL", provider: "gemini", result: { store: "SUPER", lines: [{ description: "PAN", totalCents: 95 }] } });
    expect(second.calls).toHaveLength(0);
  });

  it("RF-GAS-23 (CA4): sin líneas y total 0 es EMPTY, no un fallo", async () => {
    const outcome = await runOcrChain(chainInput([fakeProvider("gemini", () => JSON.stringify({ store: "", date: "", category: "other", items: [], total: 0 }))]));
    expect(outcome).toMatchObject({ ok: true, status: "EMPTY", result: { lines: [], totalCents: 0 } });
  });
});

describe("RF-GAS-22 (CA4): qué se registra de un fallo", () => {
  it("proveedor, código y como mucho 300 caracteres del cuerpo del ERROR, sin la clave ni la imagen aunque el proveedor las devuelva", async () => {
    const logs = captureLogs();
    const echoed = { error: { message: `API key ${GEMINI_KEY} not valid. Authorization: Bearer ${GEMINI_KEY}`, request: { image: `data:image/webp;base64,${webp.toString("base64")}`, raw: webp.toString("base64"), padding: "detalle ".repeat(200) } } };
    const { fetch } = fakeFetch(() => json(echoed, 400));
    const outcome = await runOcrChain(chainInput([geminiProvider({ apiKey: new Secret(GEMINI_KEY), model: "gemini-flash-latest", fetch })]));
    expect(outcome).toMatchObject({ ok: false, failureCode: "PROVIDER_ERROR", attempts: [{ provider: "gemini", code: "HTTP_400" }] });

    expect(logs.entries).toHaveLength(1);
    const [fields, message] = logs.entries[0] as [Record<string, unknown>, string];
    expect(message).toBe("un proveedor de OCR ha fallado");
    expect(fields).toMatchObject({ provider: "gemini", model: "gemini-flash-latest", code: "HTTP_400", httpStatus: 400 });
    expect(Object.keys(fields).sort()).toEqual(["body", "code", "durationMs", "httpStatus", "model", "provider"]);
    const body = String(fields["body"]);
    expect(Array.from(body).length).toBeLessThanOrEqual(ERROR_BODY_CHARS);
    expect(body).toContain("not valid");
    expect(logs.text()).not.toContain(GEMINI_KEY);
    expect(logs.text()).not.toContain(webp.toString("base64"));
    expect(logs.text()).not.toContain(webp.toString("base64").slice(0, 40));
    // Tampoco lo que se guarda del intento lleva nada más que el código.
    expect(JSON.stringify(outcome.attempts)).not.toContain("not valid");
  });

  it("el contenido del ticket no se registra: ni de una respuesta correcta ni de una que no valida", async () => {
    const logs = captureLogs();
    const secretTicket = JSON.stringify({ store: "FARMACIA SECRETA", date: "", category: "food", items: [{ description: "MEDICAMENTO PRIVADO", quantity: 1, unitPrice: "gratis", total: 9.99 }], total: 9.99 });
    const first = fakeFetch(() => geminiReply(secretTicket));
    const second = fakeFetch(() => chatReply(GOOD));
    const outcome = await runOcrChain(
      chainInput([geminiProvider({ apiKey: new Secret(GEMINI_KEY), model: "gemini-flash-latest", fetch: first.fetch }), openRouterProvider({ apiKey: new Secret(ROUTER_KEY), model: "m", fetch: second.fetch })]),
    );
    expect(outcome).toMatchObject({ ok: true, provider: "openrouter" });
    expect(logs.entries).toHaveLength(1);
    expect((logs.entries[0] as [Record<string, unknown>])[0]).toMatchObject({ provider: "gemini", code: "INVALID_SHAPE", httpStatus: null });
    for (const secret of ["FARMACIA", "MEDICAMENTO", "MERCADONA", "LECHE", "9.99", GEMINI_KEY, ROUTER_KEY]) expect(logs.text()).not.toContain(secret);
  });

  it("el mensaje de un fallo de red no se registra (puede citar la URL o la petición)", async () => {
    const logs = captureLogs();
    const fetch: FetchLike = () => Promise.reject(new TypeError(`fetch failed for https://ia.test/v1?key=${ROUTER_KEY} body=${webp.toString("base64")}`));
    const outcome = await runOcrChain(chainInput([openRouterProvider({ apiKey: new Secret(ROUTER_KEY), model: "m", fetch })]));
    expect(outcome.attempts).toMatchObject([{ code: "NETWORK_ERROR" }]);
    expect(logs.text()).not.toContain(ROUTER_KEY);
    expect(logs.text()).not.toContain("fetch failed");
    expect((logs.entries[0] as [Record<string, unknown>])[0]).not.toHaveProperty("body");
  });

  it("`sanitizeErrorBody` quita claves, `Bearer`, imágenes, tiras base64 y caracteres de control, y corta a 300", () => {
    const dirty = `{"error":"clave ${LOCAL_KEY} y Bearer abc.def-123","img":"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==","blob":"${"QUJD".repeat(30)}"}\u0000\u0007\n fin`;
    const clean = sanitizeErrorBody(dirty, [LOCAL_KEY, ""]);
    expect(clean).toBe('{"error":"clave [clave] y Bearer [clave]","img":"[imagen]","blob":"[omitido]"} fin');
    expect(Array.from(sanitizeErrorBody("ñ".repeat(1000), [])).length).toBe(300);
    expect(sanitizeErrorBody("", [])).toBe("");
  });
});

describe("RF-GAS-22: adaptadores contra un servidor HTTP local", () => {
  let server: Server;
  let base = "";
  let handler: (request: IncomingMessage, response: ServerResponse, body: string) => void = () => undefined;
  const hits: Array<{ url: string; headers: IncomingMessage["headers"]; body: string }> = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        hits.push({ url: request.url ?? "", headers: request.headers, body });
        handler(request, response, body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  afterEach(() => {
    hits.length = 0;
  });

  const local = () => openAiCompatibleProvider({ baseUrl: `${base}/v1`, apiKey: new Secret(LOCAL_KEY), model: "modelo-local" });
  const reply = (response: ServerResponse, status: number, body: string) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  };

  it("respuesta correcta: `fetch` de verdad, clave en la cabecera y no en la URL", async () => {
    handler = (_request, response) => reply(response, 200, JSON.stringify({ choices: [{ message: { content: GOOD } }] }));
    const outcome = await runOcrChain(chainInput([local()]));
    expect(outcome).toMatchObject({ ok: true, status: "SUCCEEDED", provider: "openai-compatible", model: "modelo-local", result: { lines: [{ description: "LECHE SEMIDESNATADA", unitPriceCents: 120 }] } });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.url).toBe("/v1/chat/completions");
    expect(hits[0]?.headers["authorization"]).toBe(`Bearer ${LOCAL_KEY}`);
    expect(hits[0]?.headers["cookie"]).toBeUndefined();
    const sent = JSON.parse(hits[0]?.body ?? "{}") as { messages: Array<{ content: Array<{ image_url?: { url: string } }> }> };
    expect(sent.messages[0]?.content[1]?.image_url?.url.startsWith("data:image/jpeg;base64,/9j/")).toBe(true);
  });

  it("error HTTP: el código lleva el estado y el recorte sale del cuerpo del error", async () => {
    const logs = captureLogs();
    handler = (_request, response) => reply(response, 429, JSON.stringify({ error: { message: "rate limit exceeded" } }));
    const outcome = await runOcrChain(chainInput([local()]));
    expect(outcome).toMatchObject({ ok: false, failureCode: "PROVIDER_ERROR", attempts: [{ code: "HTTP_429" }] });
    expect((logs.entries[0] as [Record<string, unknown>])[0]).toMatchObject({ code: "HTTP_429", httpStatus: 429, body: '{"error":{"message":"rate limit exceeded"}}' });
  });

  it("tiempo agotado: el servidor no contesta, la conexión se corta y el fallo es TIMEOUT", async () => {
    captureLogs();
    let closed = false;
    handler = (request) => {
      request.socket.on("close", () => {
        closed = true;
      });
    };
    const started = Date.now();
    const outcome = await runOcrChain(chainInput([local()], { timeoutMs: 80 }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(outcome).toMatchObject({ ok: false, failureCode: "TIMEOUT", attempts: [{ code: "TIMEOUT" }] });
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("respuesta gigante: se deja de leer al pasar de 1 MiB", async () => {
    captureLogs();
    handler = (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      const chunk = "x".repeat(65_536);
      let sent = 0;
      const pump = () => {
        while (sent < MAX_RESPONSE_BYTES * 3 && !response.destroyed) {
          sent += chunk.length;
          if (!response.write(chunk)) {
            response.once("drain", pump);
            return;
          }
        }
        response.end();
      };
      pump();
    };
    const outcome = await runOcrChain(chainInput([local()]));
    expect(outcome).toMatchObject({ ok: false, failureCode: "INVALID_RESPONSE", attempts: [{ code: "RESPONSE_TOO_LARGE" }] });
  });

  it("respuesta vacía, sobre que no es JSON y sobre sin mensaje", async () => {
    captureLogs();
    handler = (_request, response) => reply(response, 200, "");
    expect((await runOcrChain(chainInput([local()]))).attempts).toMatchObject([{ code: "INVALID_ENVELOPE" }]);
    handler = (_request, response) => reply(response, 200, "<html>proxy</html>");
    expect((await runOcrChain(chainInput([local()]))).attempts).toMatchObject([{ code: "INVALID_ENVELOPE" }]);
    handler = (_request, response) => reply(response, 200, JSON.stringify({ choices: [] }));
    expect((await runOcrChain(chainInput([local()]))).attempts).toMatchObject([{ code: "EMPTY_RESPONSE" }]);
    handler = (_request, response) => reply(response, 200, JSON.stringify({ choices: [{ message: { content: "" } }] }));
    expect((await runOcrChain(chainInput([local()]))).attempts).toMatchObject([{ code: "EMPTY_RESPONSE" }]);
  });

  it("no sigue redirecciones: la clave no viaja a otro sitio", async () => {
    captureLogs();
    handler = (request, response) => {
      if (request.url === "/v1/chat/completions") {
        response.writeHead(307, { location: `${base}/otro-sitio` });
        response.end();
        return;
      }
      reply(response, 200, JSON.stringify({ choices: [{ message: { content: GOOD } }] }));
    };
    const outcome = await runOcrChain(chainInput([local()]));
    expect(outcome).toMatchObject({ ok: false, attempts: [{ code: "NETWORK_ERROR" }] });
    expect(hits.map((hit) => hit.url)).toEqual(["/v1/chat/completions"]);
  });

  it("gemini contra el servidor local: respuesta bloqueada (sin candidatas) y texto en varias partes", async () => {
    captureLogs();
    const gemini = () => geminiProvider({ apiKey: new Secret(GEMINI_KEY), model: "gemini-flash-latest", endpoint: `${base}/v1beta` });
    handler = (_request, response) => reply(response, 200, JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }));
    expect((await runOcrChain(chainInput([gemini()]))).attempts).toMatchObject([{ code: "EMPTY_RESPONSE" }]);
    handler = (_request, response) => reply(response, 200, JSON.stringify({ candidates: [{ content: { parts: [{ text: GOOD.slice(0, 30) }, { text: GOOD.slice(30) }] } }] }));
    expect(await runOcrChain(chainInput([gemini()]))).toMatchObject({ ok: true, provider: "gemini" });
    expect(hits.at(-1)?.url).toBe("/v1beta/models/gemini-flash-latest:generateContent");
    expect(hits.at(-1)?.headers["x-goog-api-key"]).toBe(GEMINI_KEY);
  });
});
