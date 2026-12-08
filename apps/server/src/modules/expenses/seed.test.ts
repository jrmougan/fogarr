import { describe, expect, it } from "vitest";
import { createRecordingDb } from "@/core/testing";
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

  it("la semilla hace un upsert por categoría, por su identificador estable", async () => {
    const { db, queries } = createRecordingDb();
    await seedExpenses({ db });
    expect(queries).toHaveLength(SYSTEM_CATEGORIES.length);
    for (const query of queries) {
      expect(query.sql).toMatch(/^insert into "expenses_category" \(.+\) values \(.+\) on conflict \("id"\) do update set /);
    }
    const other = queries.find((query) => query.parameters[0] === systemCategoryId("other"));
    expect(other?.parameters).toEqual(expect.arrayContaining(["other", true, null]));
  });
});
