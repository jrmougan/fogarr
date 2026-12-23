import { descriptors } from "@fogarr/api/descriptors";
import { describe, expect, it, vi } from "vitest";
import { createTranslatorFactory } from "@/core/i18n";
import type { Actor } from "@/core/kernel";
import { createMcpHandler } from "./handler";
import { createMcpCatalog } from "./tools";

// `/api/mcp` sin base de datos: qué se lee del cuerpo y cuándo, y qué sale de un fallo interno.

const MAX = 3000; // para /api/v1; en MCP, 4000
const actor: Actor = { userId: "persona", kind: "api", apiKey: { id: "clave", householdId: "hogar", readOnly: false } } as Actor;
const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

async function setup() {
  const errors = vi.fn();
  const deps = {
    resolveActor: async () => actor,
    loadHouseholdContext: async () => {
      throw new Error('relation "core_secreta" does not exist');
    },
    translator: await createTranslatorFactory({} as never),
    descriptors,
    disabledModules: [],
    defaultLocale: "es" as const,
    publicOrigin: "https://fogarr.test",
    maxRequestBytes: MAX,
    now: () => new Date(),
    logger: { info: () => undefined, error: errors },
  };
  const handler = createMcpHandler(deps, createMcpCatalog(deps, []));
  /** Petición SIN `Content-Length`, en trozos de 1000 bytes; cuenta los que se leen. */
  const send = async (body: string, headers: Record<string, string>) => {
    let pulled = 0;
    const bytes = new TextEncoder().encode(body);
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = bytes.slice(pulled * 1000, (pulled + 1) * 1000);
          if (chunk.length === 0) return controller.close();
          pulled += 1;
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("https://fogarr.test/api/mcp", {
      method: "POST",
      body: stream,
      duplex: "half",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    } as RequestInit);
    const response = await handler.handle(request, { clientIp: null });
    return { response, pulled };
  };
  return { send, errors };
}
const KEY = { authorization: "Bearer fgr_algo" };

describe("manejador de /api/mcp", () => {
  it("RF-NUC-143 (cuerpo): sin credencial o desde otro origen no se lee ni un byte del cuerpo", async () => {
    const { send } = await setup();
    const big = "x".repeat(50_000);
    const anonymous = await send(big, {});
    expect([anonymous.response.status, anonymous.pulled]).toEqual([401, 0]);
    const foreign = await send(big, { ...KEY, origin: "https://otra.web" });
    expect([foreign.response.status, foreign.pulled]).toEqual([403, 0]);
  });

  it("RF-NUC-143 (cuerpo): admite 4/3 del máximo de la API y por encima responde 413 sin leer el resto", async () => {
    const { send } = await setup();
    expect((await send(LIST.padEnd(4000), KEY)).response.status).toBe(200);
    const over = await send("x".repeat(50_000), KEY);
    expect([over.response.status, over.pulled]).toEqual([413, 5]);
    expect(await over.response.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect((await send("{}", { ...KEY, "content-length": "999999" })).response.status).toBe(413);
  });

  it("RF-NUC-144 (errores): un fallo interno al listar se registra y no enseña su mensaje", async () => {
    const { send, errors } = await setup();
    const { response } = await send(LIST, KEY);
    const text = await response.text();
    expect(text).toContain("Internal error");
    expect(text).not.toContain("core_secreta");
    expect(errors).toHaveBeenCalledOnce();
  });
});
