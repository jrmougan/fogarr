import type { PlainDate } from "@fogarr/core/lib/dates";

// Escritor de iCalendar (RFC 5545) PROPIO y puro para los feeds de la agenda (RF-NUC-105). Solo
// lo que un calendario del móvil necesita para suscribirse: un VCALENDAR con VEVENT de día
// completo (`VALUE=DATE`) o con hora en UTC (sufijo `Z`). Sin VTIMEZONE: ninguna hora se
// escribe en hora local, así que no hace falta describir la zona (`X-WR-TIMEZONE` solo orienta
// al cliente sobre cómo pintar los días completos).

const CRLF = "\r\n";
/** Longitud máxima de una línea en octetos, sin el CRLF (RFC 5545, apartado 3.1). */
const MAX_LINE_OCTETS = 75;

/** Un instante o un día civil: lo que admite `DTSTART` y `DTEND`. */
export type IcsWhen = { date: PlainDate } | { instant: Date };

export interface IcsEvent {
  /** Estable entre descargas: es lo que usa el cliente para no duplicar. */
  uid: string;
  summary: string;
  start: IcsWhen;
  /** Exclusivo: un día completo termina el día SIGUIENTE (RFC 5545, apartado 3.6.1). */
  end: IcsWhen;
  /** URL absoluta del elemento en la web. */
  url?: string | undefined;
}

export interface IcsCalendar {
  /** `X-WR-CALNAME`: el nombre con el que el cliente muestra el calendario. */
  name: string;
  /** Zona IANA del hogar (`X-WR-TIMEZONE`). */
  timezone: string;
  /** `DTSTAMP` de todos los eventos: el instante de la descarga. */
  now: Date;
  events: readonly IcsEvent[];
}

/** Caracteres de control que un valor TEXT no admite (salvo el tabulador); el salto de línea se trata aparte. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Escapa un valor TEXT (RFC 5545, apartado 3.3.11): `\`, `;`, `,` y los saltos de línea
 * (`\n`). Quita los demás caracteres de control, que el formato no admite.
 */
export function escapeText(value: string): string {
  return value
    .replace(CONTROL, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Un valor que no es TEXT (URI, fechas): no se escapa, pero nunca lleva controles ni saltos. */
function bare(value: string): string {
  return value.replace(CONTROL, "").replace(/[\r\n\t]/g, "");
}

/**
 * Pliega una línea de contenido a 75 octetos UTF-8 (RFC 5545, apartado 3.1): cada línea de
 * continuación empieza por un espacio, que cuenta en sus 75. Corta por puntos de código, así
 * que nunca parte un carácter multibyte ni un par sustituto.
 */
export function foldLine(line: string): string {
  if (Buffer.byteLength(line, "utf8") <= MAX_LINE_OCTETS) return line;
  const parts: string[] = [];
  let current = "";
  let octets = 0;
  // La primera línea admite 75 octetos; las siguientes, 74 más el espacio inicial.
  let room = MAX_LINE_OCTETS;
  for (const char of line) {
    const size = Buffer.byteLength(char, "utf8");
    if (octets + size > room) {
      parts.push(current);
      current = "";
      octets = 0;
      room = MAX_LINE_OCTETS - 1;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

/** `YYYYMMDD` de un día civil. */
export function formatDate(date: PlainDate): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Fecha no válida para ICS: ${date}`);
  return date.replaceAll("-", "");
}

/** `YYYYMMDDTHHMMSSZ` de un instante, en UTC y sin milisegundos. */
export function formatInstant(instant: Date): string {
  if (Number.isNaN(instant.getTime())) throw new Error("Instante no válido para ICS");
  return instant.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
}

function whenProperty(name: "DTSTART" | "DTEND", when: IcsWhen): string {
  return "date" in when ? `${name};VALUE=DATE:${formatDate(when.date)}` : `${name}:${formatInstant(when.instant)}`;
}

/** El calendario completo, con CRLF al final de cada línea (también de la última). */
export function renderIcs(calendar: IcsCalendar): string {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//fogarr//agenda//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(calendar.name)}`,
    `X-WR-TIMEZONE:${bare(calendar.timezone)}`,
    // Cada cuánto debe volver a pedirlo el cliente (RFC 7986 y la extensión de Apple/Google).
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  const stamp = formatInstant(calendar.now);
  for (const event of calendar.events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escapeText(event.uid)}`,
      `DTSTAMP:${stamp}`,
      whenProperty("DTSTART", event.start),
      whenProperty("DTEND", event.end),
      `SUMMARY:${escapeText(event.summary)}`,
    );
    if (event.url) lines.push(`URL:${bare(event.url)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join(CRLF) + CRLF;
}
