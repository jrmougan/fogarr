import { describe, expect, it } from "vitest";
import type { Cost } from "@fogarr/core/contract";
import { ASSET_CATEGORIES } from "@fogarr/module-maintenance/domain/catalogs";
import { CHORE_PRESETS } from "@fogarr/module-maintenance/domain/chores";
import { SYSTEM_TEMPLATES } from "@fogarr/module-maintenance/domain/system-templates";
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import { ICON_NAMES } from "@/ui";
import { groupAssets } from "../pages/asset-list-page";
import { parseAssetSearch, parseEditSearch, parseHistorySearch, parseTaskSearch } from "../pages/search";
import { asset, intervention, property, task, template, TODAY, daysFromToday } from "../testing/fixtures";
import { assetCreateInput, assetDraftError, assetToDraft, assetUpdateInput, newAssetDraft, withName } from "./asset-draft";
import { applyPreset, choreCreateInput, choreUpdateInput, newChoreDraft } from "./chore-draft";
import { interventionToDraft, interventionUpdateInput } from "./intervention-draft";
import { resolveProperty } from "./property-scope";
import { suppliesToSend } from "./supplies";
import { applyTemplate, draftToCreate, draftToUpdate, groupTasks, newLine, newTaskDraft, taskDraftError, taskToDraft } from "./task-draft";

describe("tareas: del borrador a la API", () => {
  it("RF-MAN-23: una plantilla rellena el formulario, y lo que se ve es lo que se envía con su clave", () => {
    const draft = applyTemplate(newTaskDraft(TODAY, { propertyId: "p1", assetId: "a1" }), template({ checklist: [{ id: "s1", text: "Presión" }], supplies: ["Filtro"] }));
    const input = draftToCreate({ ...draft, title: " Revisión anual " });
    expect(input).toMatchObject({ title: "Revisión anual", templateKey: "boilerService", dueDate: "2027-10-01", assetId: "a1", requiresProfessional: true, checklist: [{ text: "Presión" }], supplies: ["Filtro"], recurrence: { unit: "YEAR", every: 1, anchor: "DUE" } });
    // Con elemento, la estancia es la suya: no se envía.
    expect(input).not.toHaveProperty("roomId");
  });

  it("RF-MAN-30 (formulario): por turnos solo si se repite, y con alguien en el turno", () => {
    const base = { ...newTaskDraft(TODAY, { propertyId: "p1" }), title: "Basura", assigneeMode: "ROTATION" as const };
    expect(draftToCreate(base)).toMatchObject({ assigneeMode: "ANYONE" });
    const weekly = { ...base, unit: "WEEK" as const };
    expect(taskDraftError(weekly, true)).toBe("rotation");
    expect(draftToCreate({ ...weekly, rotationMemberIds: ["m2", "m1"] })).toMatchObject({ assigneeMode: "ROTATION", rotationMemberIds: ["m2", "m1"] });
  });

  it("RF-MAN-17 (validación): dice el primer problema, y sin fecha solo en el alta", () => {
    const draft = { ...newTaskDraft(TODAY), title: "Algo", dueDate: "" };
    expect(taskDraftError(draft, true)).toBe("dueDate");
    expect(taskDraftError(draft, false)).toBeNull();
    expect(taskDraftError({ ...draft, unit: "DAY", every: "0" }, false)).toBe("every");
    expect(taskDraftError({ ...draft, minutes: "1,5" }, false)).toBe("minutes");
  });

  it("RF-MAN-17 (edición): solo se envía lo que cambia; ni la repetición ni el turno se reenvían sin tocarlos", () => {
    const original = taskToDraft(task({ assigneeMode: "ROTATION", rotationMemberIds: ["m1", "m2"], assigneeMemberIds: ["m1"], checklist: [{ id: "s1", text: "Uno" }] }));
    expect(draftToUpdate(original, original)).toEqual({});
    expect(draftToUpdate({ ...original, title: "Otro" }, original)).toEqual({ title: "Otro" });
    expect(draftToUpdate({ ...original, steps: [...original.steps, newLine("Dos")] }, original)).toEqual({ checklist: [{ id: "s1", text: "Uno" }, { text: "Dos" }] });
    expect(draftToUpdate({ ...original, rotationMemberIds: ["m2", "m1"] }, original)).toEqual({ assigneeMode: "ROTATION", rotationMemberIds: ["m2", "m1"] });
  });

  it("RF-MAN-26: agrupa por plazo, y aparte las que están en pausa y las hechas", () => {
    const groups = groupTasks(
      [task({ id: "late", nextDueDate: daysFromToday(-1) }), task({ id: "soon" }), task({ id: "month", nextDueDate: daysFromToday(20) }), task({ id: "paused", status: "PAUSED", nextDueDate: null }), task({ id: "done", status: "DONE", nextDueDate: null })],
      TODAY,
    );
    expect(groups.map(({ group, items }) => [group, items.map((item) => item.id)])).toEqual([["overdue", ["late"]], ["week", ["soon"]], ["month", ["month"]], ["paused", ["paused"]], ["done", ["done"]]]);
  });

  it("RF-MAN-59 (d): a la lista van solo los marcados, con la cantidad si se escribe", () => {
    const lines = [
      { source: "Filtro", checked: true, text: " Filtro HEPA ", quantity: "2" },
      { source: "Sal", checked: false, text: "Sal", quantity: "" },
      { source: "Cal", checked: true, text: "Cal", quantity: " " },
    ];
    expect(suppliesToSend(lines, "l1")).toEqual([{ text: "Filtro HEPA", quantity: "2", listId: "l1" }, { text: "Cal", listId: "l1" }]);
  });
});

describe("elementos", () => {
  const labels = [{ key: "boiler", label: "Caldera" }, { key: "other", label: "Otro" }];

  it("RF-MAN-05 (categoría): escribir el nombre la preselecciona mientras no se haya elegido a mano", () => {
    expect(withName(newAssetDraft(), "cald", labels).categoryKey).toBe("boiler");
    expect(withName({ ...newAssetDraft(), categoryKey: "tv", categoryTouched: true }, "cald", labels).categoryKey).toBe("tv");
  });

  it("RF-MAN-13 (b): con fecha de compra se propone la garantía legal; se puede corregir o no guardar", () => {
    const draft = { ...newAssetDraft({ propertyId: "p1" }), name: "Caldera", purchaseDate: "2026-01-31" };
    const options = { legalMonths: 36, withPrice: true };
    expect(assetCreateInput(draft, options).warranty).toEqual({ kind: "LEGAL", startDate: "2026-01-31", endDate: "2029-01-31" });
    expect(assetCreateInput({ ...draft, warrantyEnd: "2030-01-31", warrantyEndTouched: true }, options).warranty).toMatchObject({ endDate: "2030-01-31" });
    expect(assetCreateInput({ ...draft, legalWarranty: false }, options)).not.toHaveProperty("warranty");
    expect(assetCreateInput(draft, { ...options, legalMonths: 0 })).not.toHaveProperty("warranty");
    expect(assetDraftError({ ...draft, warrantyEnd: "2020-01-01", warrantyEndTouched: true }, 36)).toBe("warranty");
  });

  it("RF-MAN-06 (precio): va en céntimos, y sin permiso para ver importes no se envía", () => {
    const original = assetToDraft(asset({ purchasePriceCents: 120_050 }), ",");
    expect(original.priceText).toBe("1200,50");
    expect(assetUpdateInput({ ...original, priceText: "999,9" }, original, true)).toEqual({ purchasePriceCents: 99_990 });
    expect(assetUpdateInput({ ...original, priceText: "999,9" }, original, false)).toEqual({});
    expect(assetDraftError({ ...original, priceText: "-3" }, 0)).toBe("price");
  });

  it("RF-MAN-09 (a): agrupa por estancia o por categoría en el orden del servidor", () => {
    const items = [asset({ id: "1" }), asset({ id: "2", roomId: null, roomName: null }), asset({ id: "3" })];
    expect(groupAssets(items, "room").map((group) => [group.label, group.items.length])).toEqual([["Cocina", 2], [null, 1]]);
    expect(groupAssets(items, "category").map((group) => group.label)).toEqual(["Caldera"]);
  });
});

describe("trabajos realizados", () => {
  const saved = { amountCents: 8_000, date: "2026-05-12", paidByMemberId: "m1", status: "LINKED" } as Cost;
  const original = interventionToDraft(intervention());
  const next = { amountCents: 8_000, date: "2026-05-12", paidByMemberId: "m1" };

  it("RF-MAN-41 (edición): el coste solo se envía si cambia; al quitarlo se dice qué pasa con su gasto", () => {
    expect(interventionUpdateInput(original, original, { next, saved, deleteExpense: true })).toEqual({});
    expect(interventionUpdateInput(original, original, { next: { ...next, amountCents: 9_000 }, saved, deleteExpense: true })).toEqual({ cost: { ...next, amountCents: 9_000 } });
    expect(interventionUpdateInput(original, original, { next: undefined, saved, deleteExpense: false })).toEqual({ cost: null, deleteExpense: false });
    expect(interventionUpdateInput({ ...original, notes: "Goteaba" }, original, { next: undefined, saved: null, deleteExpense: true })).toEqual({ notes: "Goteaba" });
  });
});

describe("tareas del hogar", () => {
  it("RF-MAN-61, RF-MAN-63 (b), RF-MAN-64 (a) (web): el alta envía siempre qué hacer si nadie la hace y si sale en la agenda; una idea solo rellena", () => {
    const draft = applyPreset(newChoreDraft(TODAY), CHORE_PRESETS.find((preset) => preset.key === "cleaning") ?? CHORE_PRESETS[0]!, "Limpieza");
    expect(choreCreateInput(draft, "Europe/Madrid")).toMatchObject({ title: "Limpieza", dueDate: TODAY, recurrence: { unit: "WEEK", every: 1, weekdays: [6] }, missedPolicy: "SKIP", showInCalendar: false });
    expect(choreCreateInput({ ...draft, missedPolicy: "KEEP", showInCalendar: true }, "Europe/Madrid")).toMatchObject({ missedPolicy: "KEEP", showInCalendar: true });
    expect(choreUpdateInput({ ...draft, title: "Baños" }, draft, "Europe/Madrid")).toEqual({ title: "Baños" });
  });
});

describe("URL y vivienda", () => {
  it("RF-MAN-01 (c): con una sola vivienda activa no se filtra; con varias, la de la URL y, si no, la última elegida", () => {
    const two = [property(), property({ id: "p2" })];
    expect(resolveProperty([property()], "p1", "p1")).toBeUndefined();
    expect(resolveProperty(two, "p2", "p1")).toBe("p2");
    expect(resolveProperty(two, undefined, "p1")).toBe("p1");
    expect(resolveProperty(two, "archivada", undefined)).toBeUndefined();
  });

  it("RF-MAN-26 (URL): un parámetro desconocido se ignora en lugar de romper la pantalla", () => {
    expect(parseTaskSearch({ view: "mine", propertyId: "p1", otro: 1 })).toEqual({ view: "mine", propertyId: "p1" });
    expect(parseTaskSearch({ view: "nada" })).toEqual({});
    expect(parseAssetSearch({ status: "RETIRED", group: "x", q: "bosch" })).toEqual({ status: "RETIRED", q: "bosch" });
    expect(parseHistorySearch({ from: "2026-02-31", to: "2026-03-01" })).toEqual({ to: "2026-03-01" });
    expect(parseEditSearch({ edit: 1 })).toEqual({ edit: true });
  });
});

it("RF-MAN-05 (b) (iconos): la web tiene todos los iconos de categorías, ideas, plantillas y descriptor", () => {
  const used = [...ASSET_CATEGORIES, ...CHORE_PRESETS, ...SYSTEM_TEMPLATES, ...maintenanceDescriptor.entities, ...maintenanceDescriptor.navigation].map((item) => item.icon);
  expect(used.filter((name) => !ICON_NAMES.includes(name))).toEqual([]);
});
