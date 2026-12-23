import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createTranslatorFactory, type Translate } from "@/core/i18n";
import { moduleMessages } from "@/modules/messages";
import { describeChanges, MAX_DETAIL_TEXT, memberIdsInChanges, publicChanges, type DetailContext } from "./details";
import { ACTIVITY_FIELDS } from "./fields";

const SRC = path.resolve(import.meta.dirname, "../..");
const NAMES: Record<string, string> = { m_ana: "Ana", m_eva: "Eva" };

let es: Translate;
let ctx: DetailContext;
beforeAll(async () => {
  es = (await createTranslatorFactory(moduleMessages))("es");
  ctx = { translate: es, locale: "es", timeZone: "Europe/Madrid", currency: "EUR", memberName: (id) => NAMES[id] ?? "Antiguo miembro" };
});

const show = (event: string, changes: unknown) =>
  // `Intl` separa el importe del símbolo con un espacio duro.
  describeChanges(event, changes, ctx).map(({ field, label, from, to }) => [field, label, from?.replaceAll("\u00a0", " ") ?? null, to?.replaceAll("\u00a0", " ") ?? null]);

describe("detalle de los cambios de la actividad", () => {
  it("RF-NUC-112: importes, fechas, enumerados, booleanos y miembros salen con su nombre y su formato", () => {
    expect(
      show("expenses.expense.updated", {
        hasReceiptImage: { from: false, to: true },
        amountCents: { from: 1234, to: 200_050 },
        date: { from: "2026-12-01", to: "2026-12-03" },
        paidByMemberId: { from: "m_ana", to: "m_ida" },
        splitStrategy: { from: "EQUAL", to: "PERCENT" },
        description: { from: "Pan", to: "Pan y leche" },
      }),
    ).toEqual([
      ["description", "Concepto", "Pan", "Pan y leche"],
      ["amountCents", "Importe", "12,34 €", "2000,50 €"],
      ["date", "Fecha", "1 dic 2026", "3 dic 2026"],
      ["paidByMemberId", "Quién paga", "Ana", "Antiguo miembro"],
      ["splitStrategy", "Forma de repartir", "A partes iguales", "Porcentajes"],
      ["hasReceiptImage", "Foto del ticket", "No", "Sí"],
    ]);
  });

  it("RF-NUC-112: un instante sale en la zona del hogar y en el idioma del lector", () => {
    const changes = { appointmentAt: { from: null, to: "2026-07-01T22:30:00.000Z" } };
    expect(show("maintenance.issue.updated", changes)).toEqual([["appointmentAt", "Cita", null, "2 jul 2026, 0:30"]]);
    const english = describeChanges("maintenance.issue.updated", changes, { ...ctx, locale: "en", timeZone: "UTC" });
    expect(english[0]?.to?.replaceAll("\u202f", " ")).toBe("Jul 1, 2026, 10:30 PM");
  });

  it("RF-NUC-112: el saldo de cada miembro es una línea, y las personas asignadas, una lista de nombres", () => {
    expect(show("expenses.expense.deleted", { balanceByMember: { from: { m_ana: 1000, m_eva: -1000, m_igual: 5 }, to: { m_ana: 0, m_eva: 0, m_igual: 5 } } })).toEqual([
      ["balanceByMember.m_ana", "Lo que suma al saldo de Ana", "10,00 €", "0,00 €"],
      ["balanceByMember.m_eva", "Lo que suma al saldo de Eva", "-10,00 €", "0,00 €"],
    ]);
    expect(show("maintenance.task.updated", { assigneeMemberIds: { from: [], to: ["m_eva", "m_ana"] } })).toEqual([["assigneeMemberIds", "Personas asignadas", null, "Eva, Ana"]]);
  });

  it("RF-NUC-112: de un identificador, un texto largo, un icono con nombre o un valor desconocido solo se dice que cambió", () => {
    const long = "x".repeat(MAX_DETAIL_TEXT + 1);
    expect(show("expenses.expense.updated", { categoryId: { from: "cat_1", to: "cat_2" }, description: { from: "Pan", to: long }, splitStrategy: { from: "EQUAL", to: "FUTURE" } })).toEqual([
      ["description", "Concepto", null, null],
      ["categoryId", "Categoría", null, null],
      ["splitStrategy", "Forma de repartir", null, null],
    ]);
    expect(show("core.household.updated", { icon: { from: null, to: "🏠" } })).toEqual([["icon", "Icono", null, "🏠"]]);
    expect(show("lists.list.updated", { icon: { from: "🛒", to: "ShoppingCart" } })).toEqual([["icon", "Icono", null, null]]);
    // Un objeto donde se esperaba otra cosa no se enseña crudo.
    expect(show("expenses.settlement.updated", { note: { from: null, to: { secreto: 1 } }, amountCents: { from: "12", to: 1.5 }, date: { from: "ayer", to: null } })).toEqual([
      ["amountCents", "Importe", null, null],
      ["date", "Fecha", null, null],
      ["note", "Nota", null, null],
    ]);
  });

  it("RF-NUC-112: un campo desconocido no sale, y lo que decide quién ve un documento borrado, tampoco crudo", () => {
    expect(show("expenses.expense.updated", { inventado: { from: 1, to: 2 }, constructor: { from: 1, to: 2 } })).toEqual([]);
    expect(show("inventory.thing.updated", { name: { from: "a", to: "b" } })).toEqual([]);
    expect([null, "texto", [], { amountCents: 3 }].flatMap((changes) => show("expenses.expense.updated", changes))).toEqual([]);
    const deletion = { kind: { from: "deed", to: null }, subject: { from: { moduleId: "vehicles", entityType: "vehicle", entityId: "v_1" }, to: null } };
    expect(show("core.document.deleted", deletion)).toEqual([]);
    expect(publicChanges("core.document.deleted", deletion)).toBeNull();
    expect(publicChanges("expenses.budget.changed", { amountCents: { from: 1, to: 2 } })).toEqual({ amountCents: { from: 1, to: 2 } });
  });

  it("RF-NUC-112: encuentra a todos los miembros que hay que nombrar", () => {
    expect(memberIdsInChanges("expenses.expense.updated", { paidByMemberId: { from: "a", to: "b" }, categoryId: { from: "x", to: "y" }, balanceByMember: { from: { c: 1 }, to: { d: 2 } } }).sort()).toEqual(["a", "b", "c", "d"]);
    expect(memberIdsInChanges("maintenance.task.updated", { rotationMemberIds: { from: null, to: ["e"] } })).toEqual(["e"]);
  });

  it("RF-NUC-112: todo campo tiene nombre y todo valor de una enumeración, etiqueta", () => {
    const missing = Object.entries(ACTIVITY_FIELDS).flatMap(([entity, fields]) =>
      Object.entries(fields).flatMap(([field, format]) => {
        const key = `${entity.split(".")[0]}.activity.field.${field}`;
        return format !== "hidden" && es(key, { name: "" }) === key ? [key] : [];
      }),
    );
    expect(missing).toEqual([]);
    // Los enumerados de PostgreSQL y de las listas cerradas que hay hoy detrás de cada campo.
    const VALUES: Record<string, string> = {
      "core.activity.locale": "es gl en",
      "expenses.strategy": "EQUAL CUSTOM EXCLUSIVE ITEMIZED PERCENT SHARES",
      "expenses.status": "PENDING CONFIRMED REJECTED CANCELLED VOIDED",
      "expenses.method": "CASH BIZUM TRANSFER OTHER",
      "expenses.recurring.status": "ACTIVE PAUSED ENDED",
      "expenses.activity.unit": "WEEK MONTH YEAR",
      "lists.activity.visibility": "HOUSEHOLD RESTRICTED PRIVATE",
      "maintenance.priority": "LOW NORMAL HIGH",
      "maintenance.activity.unit": "DAY WEEK MONTH YEAR",
      "maintenance.activity.anchor": "DUE COMPLETION",
      "maintenance.assigneeMode": "ANYONE FIXED ROTATION",
      "maintenance.interventionKind": "TASK_COMPLETION REPAIR INSPECTION INSTALLATION REPLACEMENT IMPROVEMENT OTHER",
      "maintenance.issueStatus": "OPEN IN_PROGRESS WAITING RESOLVED DISCARDED",
      "maintenance.issueSeverity": "LOW NORMAL HIGH URGENT",
      "maintenance.contractKind": "ELECTRICITY GAS WATER INTERNET HOME_INSURANCE ALARM COMMUNITY_FEES SERVICE_CONTRACT TAX OTHER",
      "maintenance.billingPeriod": "MONTHLY BIMONTHLY QUARTERLY SEMIANNUAL YEARLY OTHER",
      "vehicles.type": "CAR VAN MOTORHOME MOTORCYCLE MOPED BICYCLE EBIKE KICK_SCOOTER TRAILER OTHER",
      "vehicles.fuel": "GASOLINE DIESEL ELECTRIC HYBRID_GASOLINE HYBRID_DIESEL PLUGIN_HYBRID_GASOLINE PLUGIN_HYBRID_DIESEL LPG_BIFUEL CNG_BIFUEL HYDROGEN NONE OTHER",
      "vehicles.issueStatus": "OPEN IN_PROGRESS RESOLVED DISMISSED",
    };
    const prefixes = new Set(Object.values(ACTIVITY_FIELDS).flatMap((fields) => Object.values(fields).flatMap((format) => (typeof format === "object" ? [format.labels] : []))));
    expect([...prefixes].sort()).toEqual(Object.keys(VALUES).sort());
    for (const [prefix, values] of Object.entries(VALUES)) for (const value of values.split(" ")) expect(es(`${prefix}.${value}`), `${prefix}.${value}`).not.toBe(`${prefix}.${value}`);
  });

  // Lo que un servicio anota se lee de su CÓDIGO: un campo nuevo que nadie declare aquí no lo vería
  // nadie, y ninguna prueba de comportamiento lo echaría en falta.
  it("RF-NUC-112: todo campo que anotan los servicios está declarado", () => {
    const quoted = (text: string) => [...text.matchAll(/"(\w+)"/g)].map((match) => match[1] as string);
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => /^(core|modules)\//.test(file) && file.endsWith(".ts") && !/\.test\.ts$|^core\/(events|activity|testing|sync|db)\//.test(file))
      .map((file) => ({ file, code: readFileSync(path.join(SRC, file), "utf8") }));
    const found = new Map<string, { entities: string[]; fields: string[] }>();
    for (const { file, code } of files) {
      // Anota cambios quien usa el tipo, o pasa `changes` a `emit` o a una función que lo hace.
      const emits = /\bemit(From|ForList)?\(/.test(code) || /documentDeletionChanges\(/.test(code);
      const passes = /ActivityChanges\b|VehicleChanges\b|changes: (\{ \w+: \{|published|documentDeletionChanges)|\{ changes \}|tx: tx\.db, changes,/.test(code);
      if (!emits || !passes) continue;
      const fields = [
        ...[...code.matchAll(/\b(?:TRACKED|SHOWN_CHANGES) = \[([^\]]*)\]/g)].flatMap((match) => quoted(match[1] as string)),
        ...[...code.matchAll(/for \(const field of \[([^\]]*)\] as const\)/g)].flatMap((match) => quoted(match[1] as string)),
        ...[...code.matchAll(/\bchanges\["(\w+)"\]/g), ...code.matchAll(/\btrack\("(\w+)"/g), ...code.matchAll(/(\w+): \{ from[,:]/g)].map((match) => match[1] as string).filter((field) => field !== "summaryParams"),
        ...[...code.matchAll(/const shown = changedKeys\.filter\((.*)\);/g)].flatMap((match) => quoted(match[1] as string)),
        ...(/documentDeletionChanges\(/.test(code) ? ["kind", "subject"] : []),
      ];
      const owner = file.startsWith("core/") ? "core" : (file.split("/")[1] as string);
      const entities = [...new Set([...code.matchAll(new RegExp(`["\`](${owner}\\.\\w+)\\.[\\w$]`, "g"))].map((match) => match[1] as string))].filter((entity) => Object.hasOwn(ACTIVITY_FIELDS, entity));
      found.set(file, { entities, fields: [...new Set(fields)] });
    }
    // Si alguien anota cambios de una forma que esta prueba no reconoce, aquí sale sin campos.
    expect([...found].filter(([, { fields }]) => fields.length === 0).map(([file]) => file)).toEqual([]);
    // `core.member.updated` no se audita: el nombre va en su payload, no en la actividad.
    const NOT_RECORDED = ["core/households/members.service.ts: displayName"];
    const unknown = [...found].flatMap(([file, { entities, fields }]) =>
      fields.filter((field) => !entities.some((entity) => Object.hasOwn(ACTIVITY_FIELDS[entity] as object, field))).map((field) => `${file}: ${field}`),
    );
    expect(unknown).toEqual(NOT_RECORDED);
    // Y al revés: nada declarado que ya no anote nadie.
    const emitted = new Set([...found.values()].flatMap(({ entities, fields }) => entities.flatMap((entity) => fields.map((field) => `${entity}.${field}`))));
    expect(Object.entries(ACTIVITY_FIELDS).flatMap(([entity, fields]) => Object.keys(fields).map((field) => `${entity}.${field}`)).filter((key) => !emitted.has(key))).toEqual([]);
  });
});
