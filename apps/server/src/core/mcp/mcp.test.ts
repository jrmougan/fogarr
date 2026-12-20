import { describe, expect, it } from "vitest";
import { z } from "zod";
import { isClientId } from "@fogarr/core/lib/ids";
import { CORE_PERMISSIONS } from "@fogarr/core/kernel";
import type { McpTool } from "@/core/kernel";
import { defineMcpTool, deterministicId, validateMcpTools } from "./define";
import { withReadableMoney } from "./money";
import { calendarTools } from "./calendar-tools";
import { reminderTools } from "./reminder-tools";

describe("importes legibles", () => {
  it("RF-NUC-144 (importes): añade el texto de cada campo …Cents a cualquier profundidad, sin tocar el resto", () => {
    const output = { amountCents: 1250, splits: [{ memberId: "a", amountCents: -5 }], note: null, count: 3, limitCents: null };
    expect(withReadableMoney(output, "EUR", "es")).toEqual({
      amountCents: 1250,
      amountFormatted: "12,50\u00a0€",
      splits: [{ memberId: "a", amountCents: -5, amountFormatted: "-0,05\u00a0€" }],
      note: null,
      count: 3,
      limitCents: null,
    });
  });
});

describe("identificadores deterministas", () => {
  it("son cuid2 válidos, estables y distintos si cambia cualquier parte", () => {
    const id = deterministicId(["hogar", "persona", "lists_add_item", "clave", ""]);
    expect(isClientId(id)).toBe(true);
    expect(id).toHaveLength(24);
    expect(deterministicId(["hogar", "persona", "lists_add_item", "clave", ""])).toBe(id);
    expect(deterministicId(["hogar", "persona", "lists_add_item", "clave", "1"])).not.toBe(id);
    expect(deterministicId(["hogarp", "ersona", "lists_add_item", "clave", ""])).not.toBe(id);
  });
});

describe("validateMcpTools", () => {
  it("RF-NUC-145: las herramientas de recordatorios y de la agenda cumplen las mismas reglas que las de un módulo", () => {
    expect(validateMcpTools({ id: "core", permissions: CORE_PERMISSIONS }, [...reminderTools, ...calendarTools])).toEqual([]);
  });

  const descriptor = { id: "lists" as const, permissions: [{ key: "lists.list.read", labelKey: "x", minRole: "LIMITED" as const }] };
  const tool = (overrides: Partial<McpTool> = {}) =>
    defineMcpTool({ name: "lists_list_lists", title: "t", description: "d", access: "read", permission: "lists.list.read", input: z.object({}), handler: async () => null, ...overrides });

  it("RF-NUC-144: exige el prefijo del módulo, un permiso declarado y que no se repitan ni se pisen las claves del núcleo", () => {
    expect(validateMcpTools(descriptor, [tool()])).toEqual([]);
    const problems = validateMcpTools(descriptor, [
      tool(),
      tool(),
      tool({ name: "expenses_list_expenses" }),
      tool({ name: "lists_get_list", permission: "lists.otro" }),
      tool({ name: "lists_add_item", input: z.object({ householdId: z.string() }) }),
      tool({ name: "lists_check_item", input: z.object({ a: z.number() }).refine((value) => value.a > 0) }),
      tool({ name: "lists_get_item", idempotencyKey: "required" }),
    ]).join("\n");
    for (const expected of ["lists_list_lists: herramienta repetida", "expenses_list_expenses: el nombre debe ser", "permiso no declarado: lists.otro", "householdId lo añade el núcleo", "lists_check_item: las reglas entre campos", "una lectura no lleva"]) expect(problems).toContain(expected);
  });
});
