// Proveedor de OCR FALSO para las pruebas de extremo a extremo: un servidor HTTP local que
// habla el formato de «chat completions» y contesta siempre el mismo ticket. Lo levanta
// Playwright junto al servidor de fogarr, que se configura como lo haría un administrador
// (`FOGARR_OCR_PROVIDER=openai-compatible` + `FOGARR_OCR_BASE_URL`). Dentro del servidor no
// hay ningún proveedor «de prueba»: esto solo existe en esta carpeta.
import { createServer } from "node:http";

const port = Number(process.env.E2E_OCR_PORT ?? 3211);

const ticket = {
  store: "ULTRAMARINOS PACA",
  date: "2026-12-07",
  category: "food",
  items: [
    { description: "ANCHOAS CANTABRICO", quantity: 2, unitPrice: 4.25, total: 8.5 },
    { description: "VERMUT ROJO", quantity: 1, unitPrice: 6.95, total: 6.95 },
    { description: "DTO SOCIO", quantity: 1, unitPrice: -1.2, total: -1.2 },
  ],
  total: 14.25,
};

const server = createServer((request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.method === "GET") return send(200, { ok: true });
  // El cuerpo (la imagen) se descarta sin guardarlo.
  request.resume();
  request.on("end", () => {
    if (request.method !== "POST" || !String(request.url).endsWith("/chat/completions")) return send(404, { error: "not found" });
    send(200, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(ticket) } }] });
  });
});

server.listen(port, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
