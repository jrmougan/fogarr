import { createHash, createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeHermes {
  url: string;
  /** Lo que ha llegado a Telegram. */
  delivered: { profile: string; text: string }[];
  /** Peticiones con la firma buena, entregadas o no. */
  requests: { path: string; deliveryId: string }[];
  /** Qué pasa con la siguiente entrega: `null`, sale bien. Un número lo responde sin haberla apuntado; `lost` la hace y corta sin contestar. */
  next: (profile: string) => null | "failed" | "lost" | "agent" | { status: number; headers?: Record<string, string> };
  close(): Promise<void>;
}

/**
 * Webhook de Hermes de mentira, con lo que importa del de verdad (`gateway/platforms/webhook.py`, v1.1.2):
 * una ruta por perfil, el mismo 404 para una ruta y una firma malas, y cada envío reconocido por lo que
 * cubre la firma (hora y cuerpo), no por `X-Request-ID`. Uno que falla se olvida, para poder repetirlo.
 */
export async function startFakeHermes(options: { secret: string; profiles: readonly string[] }): Promise<FakeHermes> {
  const seen = new Set<string>();
  const fake: Omit<FakeHermes, "url" | "close"> = { delivered: [], requests: [], next: () => null };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const answer = (status: number, json: object, headers: Record<string, string> = {}) => response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(json));

    const path = request.url ?? "";
    const profile = options.profiles.find((name) => path === (name === "default" ? "/webhooks/fogarr-default" : `/p/${name}/webhooks/fogarr-${name}`));
    const timestamp = String(request.headers["x-webhook-timestamp"] ?? "");
    const isFresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
    const signature = createHmac("sha256", options.secret).update(`${timestamp}.${body}`).digest("hex");
    if (!profile || !isFresh || request.headers["x-webhook-signature-v2"] !== signature) return void answer(404, { error: "Unknown route" });

    const deliveryId = String(request.headers["x-request-id"] ?? "");
    fake.requests.push({ path, deliveryId });
    const next = fake.next(profile);
    if (next !== null && typeof next === "object") return void answer(next.status, { error: "no" }, next.headers);
    if (next === "agent") return void answer(202, { status: "accepted" });
    const identity = `${profile}:${createHash("sha256").update(`${timestamp}.${body}`).digest("hex")}`;
    if (seen.has(identity)) return void answer(200, { status: "duplicate" });
    if (next === "failed") return void answer(502, { status: "error", error: "Delivery failed" });
    seen.add(identity);
    fake.delivered.push({ profile, text: String((JSON.parse(body) as { text?: unknown }).text) });
    if (next === "lost") return void request.socket.destroy();
    answer(200, { status: "delivered" });
  }

  const server = createServer((request, response) => void handle(request, response).catch(() => response.destroy()));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(fake, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  });
}
