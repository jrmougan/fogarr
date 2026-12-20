import { describe, expect, it } from "vitest";
import type { CalendarEntry } from "@fogarr/core/contract";
import { toIcsEvent } from "./feeds";
import { escapeText, foldLine, formatDate, formatInstant, renderIcs } from "./ics";

const octets = (line: string) => Buffer.byteLength(line, "utf8");
const unfold = (text: string) => text.replace(/\r\n /g, "");

describe("escapeText", () => {
  it("RF-NUC-105 (ICS): escapa barra invertida, punto y coma, coma y saltos de línea; quita controles", () => {
    expect(escapeText("a\\b;c,d")).toBe("a\\\\b\\;c\\,d");
    expect(escapeText("uno\r\ndos\nTres\rcuatro")).toBe("uno\\ndos\\nTres\\ncuatro");
    expect(escapeText("con\u0000nul\u0007y\ttab")).toBe("connuly\ttab");
  });
});

describe("foldLine", () => {
  it("RF-NUC-105 (ICS): no pliega una línea de 75 octetos o menos", () => {
    const line = `SUMMARY:${"x".repeat(67)}`;
    expect(octets(line)).toBe(75);
    expect(foldLine(line)).toBe(line);
  });

  it("RF-NUC-105 (ICS): pliega a 75 octetos con CRLF y espacio, y se recompone igual", () => {
    const line = `SUMMARY:${"x".repeat(200)}`;
    const folded = foldLine(line);
    const parts = folded.split("\r\n");
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(octets(part)).toBeLessThanOrEqual(75);
    expect(octets(parts[0] as string)).toBe(75);
    for (const part of parts.slice(1)) expect(part.startsWith(" ")).toBe(true);
    expect(unfold(folded)).toBe(line);
  });

  it("RF-NUC-105 (ICS): nunca parte un carácter multibyte ni un emoji", () => {
    const line = `SUMMARY:${"ñ".repeat(40)}${"🐶".repeat(30)}${"€".repeat(20)}`;
    const folded = foldLine(line);
    for (const part of folded.split("\r\n")) {
      expect(octets(part)).toBeLessThanOrEqual(75);
      // Ningún trozo lleva un carácter de sustitución: cada uno es UTF-8 válido por sí solo.
      expect(Buffer.from(part, "utf8").toString("utf8")).toBe(part);
      expect(part).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }
    expect(unfold(folded)).toBe(line);
  });
});

describe("fechas", () => {
  it("RF-NUC-105 (ICS): día civil como YYYYMMDD e instante en UTC sin milisegundos", () => {
    expect(formatDate("2027-02-28")).toBe("20270228");
    expect(() => formatDate("2027-2-28")).toThrow();
    expect(formatInstant(new Date("2027-05-20T07:30:15.123Z"))).toBe("20270520T073015Z");
  });
});

describe("renderIcs", () => {
  const now = new Date("2027-05-01T10:00:00Z");

  it("RF-NUC-105 (ICS): cabecera del calendario, CRLF en todas las líneas y eventos de día completo y con hora", () => {
    const text = renderIcs({
      name: "Mi feed · Casa, la de todos",
      timezone: "Europe/Madrid",
      now,
      events: [
        { uid: "core:reminder:r1@fogarr", summary: "ITV; coche", start: { date: "2027-05-20" }, end: { date: "2027-05-21" }, url: "https://casa.test/h/h1/reminders" },
        { uid: "vehicles:service:s1@fogarr", summary: "Taller", start: { instant: new Date("2027-05-22T08:00:00Z") }, end: { instant: new Date("2027-05-22T08:30:00Z") } },
      ],
    });
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    const lines = unfold(text).split("\r\n");
    expect(lines.slice(0, 9)).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//fogarr//agenda//ES",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:Mi feed · Casa\\, la de todos",
      "X-WR-TIMEZONE:Europe/Madrid",
      "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
      "X-PUBLISHED-TTL:PT1H",
    ]);
    expect(lines).toContain("DTSTART;VALUE=DATE:20270520");
    expect(lines).toContain("DTEND;VALUE=DATE:20270521");
    expect(lines).toContain("SUMMARY:ITV\\; coche");
    expect(lines).toContain("URL:https://casa.test/h/h1/reminders");
    expect(lines).toContain("DTSTART:20270522T080000Z");
    expect(lines).toContain("DTEND:20270522T083000Z");
    expect(lines.filter((line) => line === "DTSTAMP:20270501T100000Z")).toHaveLength(2);
    expect(lines.filter((line) => line === "BEGIN:VEVENT")).toHaveLength(2);
    expect(lines.at(-2)).toBe("END:VCALENDAR");
    expect(text).not.toContain("VTIMEZONE");
  });

  it("RF-NUC-105 (ICS): sin eventos sigue siendo un calendario válido", () => {
    const text = renderIcs({ name: "Vacío", timezone: "UTC", now, events: [] });
    expect(text).toContain("BEGIN:VCALENDAR\r\n");
    expect(text).toContain("END:VCALENDAR\r\n");
    expect(text).not.toContain("BEGIN:VEVENT");
  });
});

describe("toIcsEvent", () => {
  const base: CalendarEntry = {
    id: "vehicles:vehicle:coche:itv",
    source: "module",
    moduleId: "vehicles",
    kind: "vehicles.itv",
    title: "ITV",
    date: "2027-12-31",
    allDay: true,
    startsAt: null,
    endsAt: null,
    icon: null,
    memberIds: ["m1"],
    ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" },
    path: "/h/h1/vehicles/coche",
    overdue: false,
    amount: { cents: 4500, currency: "EUR" },
    reminder: null,
  };
  const options = { publicUrl: "https://casa.test", locale: "es", includeAmounts: false };

  it("RF-NUC-105 (ICS): día completo hasta el día siguiente (también al cambiar de año), UID estable y URL absoluta", () => {
    expect(toIcsEvent(base, options)).toEqual({
      uid: "vehicles:vehicle:coche:itv@fogarr",
      summary: "ITV",
      start: { date: "2027-12-31" },
      end: { date: "2028-01-01" },
      url: "https://casa.test/h/h1/vehicles/coche",
    });
  });

  it("RF-NUC-105 (ICS): con hora, en UTC; sin hora de fin, 30 minutos", () => {
    const timed = { ...base, allDay: false, startsAt: "2027-05-22T10:00:00+02:00", endsAt: null, path: null };
    expect(toIcsEvent(timed, options)).toMatchObject({ start: { instant: new Date("2027-05-22T08:00:00Z") }, end: { instant: new Date("2027-05-22T08:30:00Z") }, url: undefined });
    expect(toIcsEvent({ ...timed, endsAt: "2027-05-22T09:15:00Z" }, options)?.end).toEqual({ instant: new Date("2027-05-22T09:15:00Z") });
  });

  it("RF-NUC-105 (ICS): el importe solo va, al final del título, si el feed lo pidió", () => {
    expect(toIcsEvent(base, options)?.summary).toBe("ITV");
    expect(toIcsEvent(base, { ...options, includeAmounts: true })?.summary).toMatch(/^ITV · 45,00\s€$/);
    expect(toIcsEvent({ ...base, amount: null }, { ...options, includeAmounts: true })?.summary).toBe("ITV");
  });

  it("omite un elemento con fechas que no se pueden interpretar", () => {
    expect(toIcsEvent({ ...base, date: "mañana" }, options)).toBeNull();
    expect(toIcsEvent({ ...base, allDay: false, startsAt: "no es fecha" }, options)).toBeNull();
  });
});
