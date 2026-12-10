// Proveedor de OCR FALSO para las pruebas de extremo a extremo: un servidor HTTP local que
// habla el formato de «chat completions» y contesta siempre el mismo ticket. Lo levanta
// Playwright junto al servidor de fogarr, que se configura como lo haría un administrador
// (`FOGARR_OCR_PROVIDER=openai-compatible` + `FOGARR_OCR_BASE_URL`). Dentro del servidor no
// hay ningún proveedor «de prueba»: esto solo existe en esta carpeta.
//
// Qué ticket contesta lo decide el ANCHO de la imagen recibida (el servidor la recodifica, así
// que no sirve marcar los bytes): una foto de `TEN_LINE_WIDTH` px de ancho es el ticket de diez
// líneas de CE-04 (`e2e/expenses/receipt-taps.spec.ts`); cualquier otra, el de tres líneas.
import { createServer } from "node:http";

const port = Number(process.env.E2E_OCR_PORT ?? 3211);

/** Ancho de la foto que pide el ticket de diez líneas (el mismo valor está en `receipt-taps.spec.ts`). */
const TEN_LINE_WIDTH = 700;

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

// Ticket de diez líneas (CE-04). Suma 45,85.
const tenLineTicket = {
  store: "MERCADO DE ABASTOS",
  date: "2026-12-08",
  category: "food",
  items: [
    { description: "PAN DE PUEBLO", quantity: 1, unitPrice: 1.2, total: 1.2 },
    { description: "LECHE ENTERA 6X1L", quantity: 6, unitPrice: 0.95, total: 5.7 },
    { description: "HUEVOS DOCENA", quantity: 1, unitPrice: 2.8, total: 2.8 },
    { description: "TOMATE RAMA", quantity: 1, unitPrice: 3.15, total: 3.15 },
    { description: "POLLO ENTERO", quantity: 1, unitPrice: 7.4, total: 7.4 },
    { description: "ARROZ BOMBA", quantity: 1, unitPrice: 1.65, total: 1.65 },
    { description: "ACEITE OLIVA 1L", quantity: 1, unitPrice: 8.9, total: 8.9 },
    { description: "CAFE MOLIDO", quantity: 1, unitPrice: 4.35, total: 4.35 },
    { description: "VINO TINTO", quantity: 1, unitPrice: 6.5, total: 6.5 },
    { description: "CERVEZA PACK", quantity: 1, unitPrice: 4.2, total: 4.2 },
  ],
  total: 45.85,
};

/** Ancho de una imagen JPEG (marcador SOFn) o WebP (`VP8 `, `VP8L` o `VP8X`); `null` si no se entiende. */
function imageWidth(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1];
      const length = bytes.readUInt16BE(offset + 2);
      // SOF0…SOF15 salvo DHT (C4), JPG (C8) y DAC (CC): alto en +5 y ancho en +7.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return bytes.readUInt16BE(offset + 7);
      offset += 2 + length;
    }
    return null;
  }
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    const chunk = bytes.toString("latin1", 12, 16);
    if (chunk === "VP8 ") return bytes.readUInt16LE(26) & 0x3fff;
    if (chunk === "VP8L") return 1 + (bytes.readUInt16LE(21) & 0x3fff);
    if (chunk === "VP8X") return 1 + bytes.readUIntLE(24, 3);
  }
  return null;
}

/** El ticket que toca según la imagen del mensaje (`data:` URL en `image_url`). */
function ticketFor(body) {
  try {
    const content = JSON.parse(body).messages?.flatMap((message) => (Array.isArray(message.content) ? message.content : [])) ?? [];
    const url = content.find((part) => part?.type === "image_url")?.image_url?.url ?? "";
    const base64 = url.slice(url.indexOf(",") + 1);
    return imageWidth(Buffer.from(base64, "base64")) === TEN_LINE_WIDTH ? tenLineTicket : ticket;
  } catch {
    return ticket;
  }
}

const server = createServer((request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.method === "GET") return send(200, { ok: true });
  // El cuerpo (con la imagen) solo se mira en memoria para elegir el ticket; no se guarda.
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    if (request.method !== "POST" || !String(request.url).endsWith("/chat/completions")) return send(404, { error: "not found" });
    const answer = ticketFor(Buffer.concat(chunks).toString("utf8"));
    send(200, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(answer) } }] });
  });
});

server.listen(port, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
