import { describe, expect, it } from "vitest";
import es from "@fogarr/module-expenses/i18n/es.json";
import { SYSTEM_CATEGORIES, seedExpenses, systemCategoryId } from "./seed";

describe("categorías de sistema", () => {
  it("son las 8 de killbill más pets, vehicle y home, con clave única y orden en centenas", () => {
    const keys = SYSTEM_CATEGORIES.map((category) => category.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(
      expect.arrayContaining(["shopping", "food", "rent", "utilities", "transport", "entertainment", "health", "other"]),
    );
    expect(keys).toEqual(expect.arrayContaining(["pets", "vehicle", "home"]));
    expect(SYSTEM_CATEGORIES.every((category) => category.sortOrder % 100 === 0)).toBe(true);
    expect(SYSTEM_CATEGORIES.every((category) => /^#[0-9a-f]{6}$/.test(category.hex))).toBe(true);
  });

  it("todas tienen nombre traducible en es", () => {
    const names: Record<string, string> = es.expenses.systemCategory;
    for (const category of SYSTEM_CATEGORIES) expect(names[category.key]).toBeTruthy();
  });

  it("la semilla hace un upsert por categoría y es idempotente", async () => {
    const rows = new Map<string, unknown>();
    const db = {
      expenseCategory: {
        upsert: async (args: { where: { id: string }; create: unknown; update: unknown }) => {
          rows.set(args.where.id, rows.has(args.where.id) ? args.update : args.create);
        },
      },
    };
    await seedExpenses({ db } as never);
    await seedExpenses({ db } as never);
    expect(rows.size).toBe(SYSTEM_CATEGORIES.length);
    expect(rows.get(systemCategoryId("other"))).toMatchObject({ key: "other", isSystem: true, householdId: null });
  });
});
