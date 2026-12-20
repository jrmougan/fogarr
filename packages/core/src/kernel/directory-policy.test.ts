import { describe, expect, it } from "vitest";
import { makeDescriptor } from "../testing";
import { CONTACT_KINDS, CONTACT_KIND_GROUPS, contactKindGroup, isContactKind } from "./contact-kinds";
import { CORE_EVENT_SCHEMAS } from "./core-events";
import { documentExpiryDedupeKey, isDocumentKindAllowed } from "./document-kinds";
import { validateDescriptor } from "./module";
import { CORE_PERMISSIONS } from "./permissions";

describe("agenda de contactos y archivador en el kernel", () => {
  const entities = [{ type: "vehicle", labelKey: "vehicles.entity.vehicle", icon: "Car", href: () => "/vehicles", attachable: true, remindable: true, costable: false }];
  const permissions = [
    { key: "vehicles.vehicle.read", labelKey: "vehicles.perm.read", minRole: "LIMITED" as const },
    { key: "vehicles.settings.manage", labelKey: "vehicles.perm.settings", minRole: "ADMIN" as const },
  ];

  it("RF-NUC-165 (a): el catálogo de tipos es cerrado y cada tipo tiene grupo", () => {
    expect(new Set(CONTACT_KINDS).size).toBe(CONTACT_KINDS.length);
    expect(CONTACT_KINDS).toHaveLength(Object.values(CONTACT_KIND_GROUPS).flat().length);
    expect(isContactKind("plumber")).toBe(true);
    expect(isContactKind("astronaut")).toBe(false);
    expect(contactKindGroup("vetClinic")).toBe("pets");
    expect(contactKindGroup("workshop")).toBe("vehicles");
  });

  it("RF-NUC-167 (b): un tipo de módulo solo vale para documentos de entidades de ese módulo", () => {
    const vehicles = makeDescriptor("vehicles", { entities, permissions, documentKinds: [{ key: "vehicles.registration", labelKey: "vehicles.doc.registration" }] });
    expect(isDocumentKindAllowed("contract", null, [vehicles])).toBe(true);
    expect(isDocumentKindAllowed("contract", "vehicles", [vehicles])).toBe(true);
    expect(isDocumentKindAllowed("vehicles.registration", "vehicles", [vehicles])).toBe(true);
    expect(isDocumentKindAllowed("vehicles.registration", null, [vehicles])).toBe(false);
    expect(isDocumentKindAllowed("vehicles.registration", "pets", [vehicles])).toBe(false);
    expect(isDocumentKindAllowed("vehicles.unknown", "vehicles", [vehicles])).toBe(false);
    expect(isDocumentKindAllowed("passport", null, [vehicles])).toBe(false);
  });

  it("RF-NUC-167 (b, descriptor): los tipos de documento y readPermission se validan", () => {
    const ok = makeDescriptor("vehicles", {
      entities: entities.map((entity) => ({ ...entity, readPermission: "vehicles.vehicle.read" })),
      permissions,
      documentKinds: [{ key: "vehicles.insurance", labelKey: "vehicles.doc.insurance", permission: "vehicles.settings.manage" }],
    });
    expect(validateDescriptor(ok)).toEqual([]);
    const bad = makeDescriptor("vehicles", {
      entities: entities.map((entity) => ({ ...entity, readPermission: "vehicles.vehicle.ver" })),
      permissions,
      documentKinds: [
        { key: "pets.card", labelKey: "vehicles.doc.card" },
        { key: "vehicles.insurance", labelKey: "vehicles.doc.insurance", permission: "vehicles.nope" },
        { key: "vehicles.insurance", labelKey: "vehicles.doc.insurance" },
      ],
    });
    const problems = validateDescriptor(bad).join("\n");
    expect(problems).toContain("readPermission no declarado");
    expect(problems).toContain("tipo de documento no válido (<módulo>.<clave>): pets.card");
    expect(problems).toContain("permiso no declarado: vehicles.nope");
    expect(problems).toContain("tipo de documento repetido");
    const noAttachable = makeDescriptor("vehicles", {
      entities: entities.map((entity) => ({ ...entity, attachable: false })),
      permissions,
      documentKinds: [{ key: "vehicles.registration", labelKey: "vehicles.doc.registration" }],
    });
    expect(validateDescriptor(noAttachable).join()).toContain("documentKinds exige alguna entidad attachable");
  });

  it("RF-NUC-165 (c) y RF-NUC-76 (e): roles mínimos de la matriz del apartado 7", () => {
    const min = (key: string) => CORE_PERMISSIONS.find((permission) => permission.key === key);
    for (const owner of ["contact", "document"]) {
      expect(min(`core.${owner}.read`)?.minRole).toBe("LIMITED");
      expect(min(`core.${owner}.create`)?.minRole).toBe("MEMBER");
      expect(min(`core.${owner}.update`)?.minRole).toBe("MEMBER");
      expect(min(`core.${owner}.delete`)).toMatchObject({ minRole: "MEMBER", ownOnly: true });
    }
  });

  it("RF-NUC-165 (g): los eventos de contacto solo llevan el identificador", () => {
    expect(CORE_EVENT_SCHEMAS["core.contact.created"].safeParse({ contactId: "c_1" }).success).toBe(true);
    expect(CORE_EVENT_SCHEMAS["core.contact.created"].safeParse({ contactId: "c_1", phone: "600" }).success).toBe(false);
    const ref = { moduleId: "vehicles", entityType: "vehicle", entityId: "v_1" };
    expect(CORE_EVENT_SCHEMAS["core.document.deleted"].safeParse({ documentId: "d_1", kind: "vehicles.registration", subject: ref }).success).toBe(true);
    expect(CORE_EVENT_SCHEMAS["core.document.deleted"].safeParse({ documentId: "d_1", kind: "identity", subject: null, title: "DNI" }).success).toBe(false);
  });

  it("RF-NUC-75 (b): la clave del recordatorio de caducidad", () => {
    expect(documentExpiryDedupeKey("d_1")).toBe("core:document:d_1");
  });
});
