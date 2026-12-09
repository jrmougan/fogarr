import { describe, expect, it } from "vitest";
import { z } from "zod";
import es from "../i18n/messages/es.json";
import { CORE_EVENT_DEFS, CORE_EVENT_SCHEMAS, defaultSummaryKey } from "./core-events";
import { validateDescriptor, type ModuleDescriptor } from "./module";

function lookup(key: string): unknown {
  let node: unknown = es;
  for (const part of key.split(".")) node = typeof node === "object" && node !== null ? (node as Record<string, unknown>)[part] : undefined;
  return node;
}

describe("eventos del núcleo", () => {
  it("RF-NUC-110 (resumen traducible): todo evento del núcleo con `audit` tiene su resumen en `es`", () => {
    const audited = CORE_EVENT_DEFS.filter((event) => event.audit);
    expect(audited.length).toBeGreaterThan(10);
    for (const event of audited) {
      expect(typeof lookup(defaultSummaryKey(event.name)), event.name).toBe("string");
    }
    expect(defaultSummaryKey("vehicles.vehicle.created")).toBe("vehicles.activity.vehicle.created");
  });

  it("RF-NUC-113 (qué se audita): se auditan hogar, miembros, invitaciones, módulos y exportaciones solicitadas; no los cambios de ficha, los adjuntos ni los costes", () => {
    const audit = Object.fromEntries(CORE_EVENT_DEFS.map((event) => [event.name, event.audit]));
    for (const name of [
      "core.household.created",
      "core.household.updated",
      "core.household.statusChanged",
      "core.member.joined",
      "core.member.left",
      "core.member.roleChanged",
      "core.invite.created",
      "core.invite.revoked",
      "core.module.enabled",
      "core.module.disabled",
      "core.export.requested",
    ]) {
      expect(audit[name], name).toBe(true);
    }
    for (const name of ["core.member.updated", "core.attachment.deleted", "core.cost.recorded", "core.reminder.due", "core.export.completed"]) {
      expect(audit[name], name).toBe(false);
    }
  });

  it("los payloads son estrictos: un campo de más (un token) no pasa", () => {
    const invite = CORE_EVENT_SCHEMAS["core.invite.created"];
    expect(invite.safeParse({ inviteId: "inv_1", kind: "MEMBER", role: "MEMBER" }).success).toBe(true);
    expect(invite.safeParse({ inviteId: "inv_1", kind: "MEMBER", role: "MEMBER", token: "secreto" }).success).toBe(false);
    expect(CORE_EVENT_SCHEMAS["core.member.joined"].safeParse({ memberId: "m_1", role: "MEMBER", via: "otra" }).success).toBe(false);
    for (const event of CORE_EVENT_DEFS) expect(event.name.startsWith("core."), event.name).toBe(true);
  });

  it("RF-NUC-55 (eventos del descriptor): un evento sin el prefijo del módulo, con un nombre mal formado o repetido es un problema", () => {
    const descriptor = (events: ModuleDescriptor["events"]): ModuleDescriptor => ({
      id: "pets",
      nameKey: "pets.module.name",
      descriptionKey: "pets.module.description",
      icon: "PawPrint",
      version: 1,
      defaultEnabled: {},
      allowedHouseholdTypes: ["HOME"],
      routes: { basePath: "/pets", apiBasePath: "/pets" },
      navigation: [],
      permissions: [],
      entities: [],
      events,
      offline: { level: "cache" },
    });
    const schema = z.object({ petId: z.string() });
    expect(validateDescriptor(descriptor([{ name: "pets.pet.created", schema, audit: true }]))).toEqual([]);
    const problems = validateDescriptor(
      descriptor([
        { name: "vehicles.pet.created", schema, audit: true },
        { name: "pets.created", schema, audit: true },
        { name: "pets.pet.updated", schema, audit: true },
        { name: "pets.pet.updated", schema, audit: false },
      ]),
    ).join("\n");
    expect(problems).toContain("evento sin prefijo del módulo: vehicles.pet.created");
    expect(problems).toContain("nombre de evento no válido");
    expect(problems).toContain("evento repetido: pets.pet.updated");
  });
});
