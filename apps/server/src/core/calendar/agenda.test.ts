import { beforeAll, describe, expect, it } from "vitest";
import type { CalendarEntry } from "@fogarr/core/contract";
import { CALENDAR_MAX_ITEMS, CALENDAR_MAX_PROVIDER_ITEMS, ValidationError } from "@fogarr/core/kernel";
import { configureNotifications } from "@/core/notifications";
import { registry } from "@/modules/registry";
import { assertCalendarRange, compareEntries, mergeEntries, moduleEntries, moduleEntry } from "./agenda";

// Lo puro de la agenda: validación de lo que devuelve un proveedor, orden, fusión y límites. La
// consulta de verdad (recordatorios, proveedores en paralelo, plazos, permisos) está en
// `src/calendar.int.test.ts`.

const ctx = { householdId: "hogar", household: { timezone: "Europe/Madrid" } } as Parameters<typeof moduleEntry>[0];
const range = { from: "2027-03-01", to: "2027-03-31" };
const translate = (key: string, params?: Record<string, string | number>) => `«${key}»${params ? JSON.stringify(params) : ""}`;
const options = { translate, includeAmounts: true };

const valid = (overrides: Record<string, unknown> = {}) => ({
  id: "vehicles:vehicle:coche:itv",
  date: "2027-03-10",
  ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" },
  kind: "vehicles.itv",
  title: "ITV del coche",
  ...overrides,
});
const entry = (value: unknown, opts = options) => moduleEntry(ctx, "vehicles", value, range, opts);

const fake = (overrides: Partial<CalendarEntry>): CalendarEntry => ({
  id: "x",
  source: "module",
  moduleId: "vehicles",
  kind: "vehicles.x",
  title: "x",
  date: "2027-03-10",
  allDay: true,
  startsAt: null,
  endsAt: null,
  icon: null,
  memberIds: [],
  ref: null,
  path: null,
  overdue: false,
  amount: null,
  reminder: null,
  ...overrides,
});

beforeAll(() => configureNotifications({ descriptors: registry.descriptors }));

describe("elementos de un proveedor", () => {
  it("RF-NUC-100: uno válido pasa a ser una entrada de la agenda con el enlace a su entidad", () => {
    expect(entry(valid({ icon: "Car", memberIds: ["m1", 3, null, "m2"] }))).toEqual({
      id: "vehicles:vehicle:coche:itv",
      source: "module",
      moduleId: "vehicles",
      kind: "vehicles.itv",
      title: "ITV del coche",
      date: "2027-03-10",
      allDay: true,
      startsAt: null,
      endsAt: null,
      icon: "Car",
      memberIds: ["m1", "m2"],
      ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" },
      path: "/h/hogar/vehicles/coche",
      overdue: false,
      amount: null,
      reminder: null,
    });
  });

  it("RF-NUC-100 (hora): con startsAt y endsAt no es de día completo y salen en UTC", () => {
    expect(entry(valid({ startsAt: "2027-03-10T10:00:00+01:00", endsAt: "2027-03-10T11:30:00+01:00" }))).toMatchObject({
      allDay: false,
      startsAt: "2027-03-10T09:00:00.000Z",
      endsAt: "2027-03-10T10:30:00.000Z",
    });
  });

  it("RF-NUC-100 (título con clave): se traduce con sus parámetros; ni los dos ni ninguno", () => {
    expect(entry(valid({ title: undefined, titleKey: "vehicles.itv", titleParams: { plate: "1234" } }))?.title).toBe('«vehicles.itv»{"plate":"1234"}');
    expect(entry(valid({ titleKey: "vehicles.itv" }))).toBeNull();
    expect(entry(valid({ title: undefined }))).toBeNull();
    expect(entry(valid({ title: "" }))).toBeNull();
    expect(
      moduleEntry(ctx, "vehicles", valid({ title: undefined, titleKey: "x" }), range, {
        includeAmounts: true,
        translate: () => {
          throw new Error("sin texto");
        },
      }),
    ).toBeNull();
  });

  it("RF-NUC-100 (puerto): descarta sin error lo que no cumple las reglas", () => {
    const invalid: Array<[string, unknown]> = [
      ["no es un objeto", "texto"],
      ["id sin el prefijo del módulo", valid({ id: "pets:vehicle:coche" })],
      ["id demasiado largo", valid({ id: `vehicles:${"x".repeat(200)}` })],
      ["ref de otro módulo", valid({ ref: { moduleId: "pets", entityType: "pet", entityId: "a" } })],
      ["ref incompleta", valid({ ref: { moduleId: "vehicles", entityType: "vehicle" } })],
      ["kind de otro módulo", valid({ kind: "pets.vet" })],
      ["kind sin clave", valid({ kind: "vehicles." })],
      ["fecha no válida", valid({ date: "2027-02-30" })],
      ["fecha antes del rango", valid({ date: "2027-02-28" })],
      ["fecha después del rango", valid({ date: "2027-04-01" })],
      ["inicio que no es ISO", valid({ startsAt: "mañana" })],
      ["inicio sin zona", valid({ startsAt: "2027-03-10T10:00:00" })],
      ["inicio en otro día", valid({ startsAt: "2027-03-11T10:00:00+01:00" })],
      ["fin sin inicio", valid({ endsAt: "2027-03-10T10:00:00Z" })],
      ["fin antes del inicio", valid({ startsAt: "2027-03-10T10:00:00Z", endsAt: "2027-03-10T09:00:00Z" })],
      ["parámetros que no son un objeto", valid({ title: undefined, titleKey: "x", titleParams: "a" })],
    ];
    for (const [reason, value] of invalid) expect(entry(value), reason).toBeNull();
  });

  it("RF-NUC-105 (importes): solo enteros con moneda de tres letras, y nunca si no se piden", () => {
    expect(entry(valid({ amount: { cents: 4500, currency: "EUR" } }))?.amount).toEqual({ cents: 4500, currency: "EUR" });
    for (const amount of [{ cents: 45.5, currency: "EUR" }, { cents: 4500, currency: "euro" }, { cents: Number.NaN, currency: "EUR" }, 4500]) {
      expect(entry(valid({ amount }))?.amount, JSON.stringify(amount)).toBeNull();
    }
    expect(entry(valid({ amount: { cents: 4500, currency: "EUR" } }), { translate, includeAmounts: false })?.amount).toBeNull();
  });

  it(`RF-NUC-104 (tamaño): de un proveedor se aceptan ${CALENDAR_MAX_PROVIDER_ITEMS} válidos como mucho; los inválidos no cuentan`, () => {
    const items = [valid({ id: "pets:x" }), ...Array.from({ length: CALENDAR_MAX_PROVIDER_ITEMS }, (_, index) => valid({ id: `vehicles:vehicle:${index}` }))];
    expect(moduleEntries(ctx, "vehicles", items, range, options)).toMatchObject({ truncated: false, items: { length: CALENDAR_MAX_PROVIDER_ITEMS } });
    const more = moduleEntries(ctx, "vehicles", [...items, valid({ id: "vehicles:otro" })], range, options);
    expect(more.truncated).toBe(true);
    expect(more.items).toHaveLength(CALENDAR_MAX_PROVIDER_ITEMS);
  });
});

describe("elementos que empiezan antes del rango", () => {
  it("RF-NUC-100 (varios días): uno que empezó antes de `from` y sigue en curso entra; uno ya terminado, no", () => {
    const ongoing = valid({ date: "2027-02-28", startsAt: "2027-02-28T10:00:00+01:00", endsAt: "2027-03-02T10:00:00+01:00" });
    const finished = valid({ date: "2027-02-27", startsAt: "2027-02-27T10:00:00+01:00", endsAt: "2027-02-28T12:00:00+01:00" });
    expect(entry(ongoing)?.date).toBe("2027-02-28");
    expect(entry(finished)).toBeNull();
    expect(entry(valid({ date: "2027-02-28" }))).toBeNull();
  });
});

describe("fusión y orden", () => {
  it("RF-NUC-100 (orden): por día, los de día completo primero, después por hora, título e id", () => {
    const entries = [
      fake({ id: "d", date: "2027-03-11" }),
      fake({ id: "c", allDay: false, startsAt: "2027-03-10T12:00:00.000Z" }),
      fake({ id: "b", allDay: false, startsAt: "2027-03-10T08:00:00.000Z" }),
      fake({ id: "a2", title: "Beta" }),
      fake({ id: "a1", title: "alfa" }),
      fake({ id: "a0", title: "alfa" }),
    ];
    expect([...entries].sort(compareEntries).map((item) => item.id)).toEqual(["a0", "a1", "a2", "b", "c", "d"]);
  });

  it("RF-NUC-100 (sin duplicados), RF-NUC-102: gana el primero con el mismo id; filtros por fuente y «solo lo mío»", () => {
    const entries = [
      fake({ id: "core:reminder:1", source: "reminder", moduleId: "core", title: "recordatorio" }),
      fake({ id: "core:reminder:1", title: "repetido" }),
      fake({ id: "vehicles:a", memberIds: ["yo"] }),
      fake({ id: "vehicles:b", memberIds: ["otro"] }),
      fake({ id: "pets:c", moduleId: "pets" }),
    ];
    expect(mergeEntries(entries, {}).items.map((item) => item.title)).toEqual(["recordatorio", "x", "x", "x"]);
    expect(mergeEntries(entries, { memberId: "yo" }).items.map((item) => item.id)).toEqual(["core:reminder:1", "pets:c", "vehicles:a"]);
    expect(mergeEntries(entries, { sources: ["core", "pets"] }).items.map((item) => item.id)).toEqual(["core:reminder:1", "pets:c"]);
  });

  it(`RF-NUC-100 (límite): más de ${CALENDAR_MAX_ITEMS} se cortan por el final, con truncated`, () => {
    const entries = Array.from({ length: CALENDAR_MAX_ITEMS + 1 }, (_, index) => fake({ id: `vehicles:${String(index).padStart(5, "0")}` }));
    const { items, truncated } = mergeEntries(entries, {});
    expect(truncated).toBe(true);
    expect(items).toHaveLength(CALENDAR_MAX_ITEMS);
    expect(items.at(-1)?.id).toBe(`vehicles:${String(CALENDAR_MAX_ITEMS - 1).padStart(5, "0")}`);
    expect(mergeEntries(entries.slice(1), {}).truncated).toBe(false);
  });
});

describe("rango", () => {
  it("RF-NUC-100 (rango): hasta 366 días, ambos incluidos; al revés o más largo, 422 en `to`", () => {
    expect(() => assertCalendarRange("2027-01-01", "2027-01-01")).not.toThrow();
    expect(() => assertCalendarRange("2027-01-01", "2028-01-01")).not.toThrow();
    for (const [from, to] of [
      ["2027-01-01", "2028-01-02"],
      ["2027-01-02", "2027-01-01"],
    ] as const) {
      const error = (() => {
        try {
          assertCalendarRange(from, to);
          return null;
        } catch (caught) {
          return caught;
        }
      })();
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).data).toEqual({ field: "to" });
    }
  });
});
