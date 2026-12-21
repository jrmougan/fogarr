import { describe, expect, it } from "vitest";
import { makeDescriptor } from "../testing";
import { CORE_EVENT_SCHEMAS } from "./core-events";
import { validateDescriptor } from "./module";

describe("costes en el descriptor y en los eventos", () => {
  const entities = [{ type: "pet", labelKey: "pets.entity.pet", icon: "PawPrint", href: () => "/pets", attachable: false, remindable: false, costable: true }];
  const permissions = [{ key: "pets.cost.read", labelKey: "pets.perm.costRead", minRole: "MEMBER" as const }];

  it("RF-NUC-126 (descriptor): una entidad `costable` exige `costs.readPermission`, y que el módulo lo declare", () => {
    expect(validateDescriptor(makeDescriptor("pets", { entities, permissions, costs: { readPermission: "pets.cost.read" } }))).toEqual([]);
    expect(validateDescriptor(makeDescriptor("pets", { entities, permissions })).join()).toContain("una entidad costable exige costs.readPermission");
    expect(validateDescriptor(makeDescriptor("pets", { entities, permissions, costs: { readPermission: "pets.cost.ver" } })).join()).toContain("permiso no declarado: pets.cost.ver");
    // La factura o el ticket solo los declara quien puede tenerlos.
    const withReceipt = entities.map((entity) => ({ ...entity, costReceiptRoles: ["invoice"] as const }));
    expect(validateDescriptor(makeDescriptor("pets", { entities: withReceipt, permissions, costs: { readPermission: "pets.cost.read" } })).join()).toContain("costReceiptRoles");
  });

  it("RF-NUC-174 (descriptor): admitir gastos imputados exige un permiso declarado y `costs.readPermission`", () => {
    const target = (permission: string) => [{ ...entities[0]!, costable: false, costAllocationPermission: permission }];
    const costs = { readPermission: "pets.cost.read" };
    expect(validateDescriptor(makeDescriptor("pets", { entities: target("pets.cost.read"), permissions, costs }))).toEqual([]);
    expect(validateDescriptor(makeDescriptor("pets", { entities: target("pets.cost.ver"), permissions, costs })).join()).toContain("costAllocationPermission no declarado");
    expect(validateDescriptor(makeDescriptor("pets", { entities: target("pets.cost.read"), permissions })).join()).toContain("costAllocationPermission exige costs.readPermission");
  });

  it("RF-NUC-128 (eventos): los eventos de coste dicen si el cambio vino del módulo o del proveedor", () => {
    const ref = { moduleId: "vehicles", entityType: "refuel", entityId: "r_1" };
    const payload = { costId: "c_1", source: ref, subject: ref, amountCents: 100 };
    for (const name of ["core.cost.recorded", "core.cost.updated", "core.cost.removed", "core.cost.detached"] as const) {
      expect(CORE_EVENT_SCHEMAS[name].safeParse({ ...payload, origin: "PROVIDER" }).success, name).toBe(true);
      expect(CORE_EVENT_SCHEMAS[name].safeParse({ ...payload, origin: "OTRO" }).success, name).toBe(false);
    }
  });
});
