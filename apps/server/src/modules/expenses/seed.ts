import type { SeedFn } from "@/core/kernel";

/**
 * Categorías de sistema (docs/spec/02-gastos.md, RF-GAS-44): las 8 de killbill, con su
 * emoji, icono y color (docs/killbill/05, apartado 1), más `pets`, `vehicle` y `home` para
 * los costes de otros módulos. El nombre no se guarda: se traduce con
 * `expenses.systemCategory.<key>`. `sortOrder` en múltiplos de 100 para que las
 * personalizadas no se intercalen.
 */
export const SYSTEM_CATEGORIES = [
  { key: "shopping", emoji: "🛍️", icon: "ShoppingBag", hex: "#f472b6", sortOrder: 100 },
  { key: "food", emoji: "🍕", icon: "Coffee", hex: "#fb923c", sortOrder: 200 },
  { key: "rent", emoji: "🏠", icon: "Home", hex: "#60a5fa", sortOrder: 300 },
  { key: "utilities", emoji: "💡", icon: "Lightbulb", hex: "#facc15", sortOrder: 400 },
  { key: "transport", emoji: "🚗", icon: "TramFront", hex: "#4ade80", sortOrder: 500 },
  { key: "entertainment", emoji: "🎬", icon: "Clapperboard", hex: "#c084fc", sortOrder: 600 },
  { key: "health", emoji: "💊", icon: "Heart", hex: "#f87171", sortOrder: 700 },
  { key: "pets", emoji: "🐾", icon: "PawPrint", hex: "#eab308", sortOrder: 800 },
  { key: "vehicle", emoji: "🚙", icon: "Car", hex: "#0ea5e9", sortOrder: 900 },
  { key: "home", emoji: "🔧", icon: "Wrench", hex: "#84cc16", sortOrder: 1000 },
  { key: "other", emoji: "📦", icon: "Receipt", hex: "#9ca3af", sortOrder: 1100 },
] as const;

/** Identificador estable de una categoría de sistema: el upsert se hace por clave primaria. */
export function systemCategoryId(key: string): string {
  return `sys_${key}`;
}

/**
 * Datos de sistema del módulo, idempotentes y ejecutados en cada arranque: upsert de cada
 * categoría por su identificador estable (una por `key`). No toca las personalizadas.
 * Usa el Kysely sin acotar porque las filas de sistema no pertenecen a ningún hogar.
 */
export const seedExpenses: SeedFn = async ({ db }) => {
  for (const category of SYSTEM_CATEGORIES) {
    const data = { ...category, isSystem: true, householdId: null, name: null };
    await db
      .insertInto("expenses_category")
      .values({ id: systemCategoryId(category.key), ...data })
      .onConflict((conflict) => conflict.column("id").doUpdateSet({ ...data, updatedAt: new Date() }))
      .execute();
  }
};
