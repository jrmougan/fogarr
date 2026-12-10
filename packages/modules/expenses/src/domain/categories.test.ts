import { describe, expect, it } from "vitest";
import {
  CATEGORY_COLORS,
  CATEGORY_ICONS,
  CATEGORY_KEY_PATTERN,
  CategoryError,
  categoryKeyFromName,
  duplicateCategoryKey,
  effectiveCategories,
  newCategoryKey,
  normalizeCategoryAppearance,
  normalizeTagName,
  searchText,
  SYSTEM_CATEGORY_KEYS,
} from "./categories";
import { defaultIncludeInSplit, latestExpenseDate, showsInBalances } from "./policy";

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof CategoryError) return error.code;
    throw error;
  }
  return "(sin error)";
}

describe("RF-GAS-44: conjunto efectivo de categorías", () => {
  it("es sistema ∪ personalizadas, una personalizada con la misma key sustituye a la de sistema y el orden es (sortOrder, key)", () => {
    const effective = effectiveCategories([
      { key: "other", isSystem: true, sortOrder: 1100, id: "sys_other" },
      { key: "food", isSystem: true, sortOrder: 200, id: "sys_food" },
      { key: "food", isSystem: false, sortOrder: 1102, id: "mia_food" },
      { key: "zeta", isSystem: false, sortOrder: 1101, id: "zeta" },
      { key: "alfa", isSystem: false, sortOrder: 1101, id: "alfa" },
    ]);
    expect(effective.map((category) => category.id)).toEqual(["sys_other", "alfa", "zeta", "mia_food"]);
  });

  it("las 11 claves de sistema son las 8 de killbill más pets, vehicle y home", () => {
    expect([...SYSTEM_CATEGORY_KEYS].sort()).toEqual(["entertainment", "food", "health", "home", "other", "pets", "rent", "shopping", "transport", "utilities", "vehicle"]);
  });
});

describe("RF-GAS-45 CA1: paleta e iconos compatibles con killbill", () => {
  it("RF-GAS-45 CA1: la paleta es exactamente la de killbill (20 colores) y todo icono de killbill se admite", () => {
    // Datos de killbill (`src/lib/category-colors.ts` y `src/lib/category-icons.ts`), como oráculo.
    const killbillPalette = ["#f472b6", "#fb923c", "#60a5fa", "#facc15", "#4ade80", "#c084fc", "#f87171", "#9ca3af", "#8b5cf6", "#06b6d4", "#10b981", "#ef4444", "#ec4899", "#3b82f6", "#84cc16", "#14b8a6", "#f43f5e", "#eab308", "#a855f7", "#0ea5e9"];
    const killbillIcons = ["ShoppingBag", "ShoppingCart", "Package", "Gift", "Shirt", "Coffee", "Utensils", "Pizza", "Wine", "Home", "Lightbulb", "Zap", "Droplet", "Wifi", "Flame", "Wrench", "TramFront", "Car", "Bus", "Bike", "Plane", "Fuel", "Clapperboard", "Film", "Music", "Gamepad2", "Tv", "Ticket", "Heart", "HeartPulse", "Pill", "Stethoscope", "Dumbbell", "Receipt", "CreditCard", "Coins", "PiggyBank", "Briefcase", "GraduationCap", "MoreHorizontal"];
    expect([...CATEGORY_COLORS]).toEqual(killbillPalette);
    expect(killbillIcons.filter((icon) => !(CATEGORY_ICONS as readonly string[]).includes(icon))).toEqual([]);
  });
});

describe("RF-GAS-45: categorías personalizadas", () => {
  const valid = { name: "Niños y cole", emoji: "🎒", icon: "GraduationCap", hex: "#F472B6" };

  it("la key sale del nombre, sin acentos ni símbolos, y cumple el patrón", () => {
    expect(categoryKeyFromName("Niños y cole")).toBe("ninos-y-cole");
    expect(categoryKeyFromName("  Café & Té!! ")).toBe("cafe-te");
    expect(categoryKeyFromName("x".repeat(60))).toHaveLength(40);
    expect(categoryKeyFromName("🎉🎉")).toBe("categoria");
    for (const name of ["Niños y cole", "A", "100% ocio", "🎉", "a".repeat(39) + " b"]) expect(categoryKeyFromName(name)).toMatch(CATEGORY_KEY_PATTERN);
  });

  it("una key reservada (las de sistema) es RESERVED_KEY", () => {
    expect(codeOf(() => newCategoryKey("Other"))).toBe("RESERVED_KEY");
    expect(codeOf(() => newCategoryKey("Pets"))).toBe("RESERVED_KEY");
    expect(newCategoryKey("Otros")).toBe("otros");
  });

  it("normaliza el aspecto: nombre recortado y color en minúsculas", () => {
    expect(normalizeCategoryAppearance({ ...valid, name: "  Niños   y cole " })).toEqual({ name: "Niños y cole", emoji: "🎒", icon: "GraduationCap", hex: "#f472b6" });
  });

  it("nombre de 1 a 40, emoji de exactamente un grafema, icono del registro y color de la paleta", () => {
    expect(codeOf(() => normalizeCategoryAppearance({ ...valid, name: "   " }))).toBe("INVALID_LABEL");
    expect(codeOf(() => normalizeCategoryAppearance({ ...valid, name: "n".repeat(41) }))).toBe("INVALID_LABEL");
    expect(codeOf(() => normalizeCategoryAppearance({ ...valid, emoji: "🎒🎒" }))).toBe("INVALID_EMOJI");
    expect(codeOf(() => normalizeCategoryAppearance({ ...valid, emoji: "a" }))).toBe("INVALID_EMOJI");
    expect(codeOf(() => normalizeCategoryAppearance({ ...valid, icon: "NoExiste" }))).toBe("INVALID_ICON");
    expect(codeOf(() => normalizeCategoryAppearance({ ...valid, hex: "#123456" }))).toBe("INVALID_COLOR");
    expect(normalizeCategoryAppearance({ ...valid, emoji: "👩🏽‍🚀" }).emoji).toBe("👩🏽‍🚀");
  });

  it("la paleta tiene 20 colores en minúsculas sin repetir y el registro de iconos no repite", () => {
    expect(CATEGORY_COLORS).toHaveLength(20);
    expect(new Set(CATEGORY_COLORS).size).toBe(20);
    expect(CATEGORY_COLORS.every((color) => /^#[0-9a-f]{6}$/.test(color))).toBe(true);
    expect(new Set(CATEGORY_ICONS).size).toBe(CATEGORY_ICONS.length);
  });

  it("duplicar da <key>-copia, y -copia-2, -copia-3… si ya existen, sin pasar de 40 caracteres", () => {
    expect(duplicateCategoryKey("food", new Set())).toBe("food-copia");
    expect(duplicateCategoryKey("food", new Set(["food-copia"]))).toBe("food-copia-2");
    expect(duplicateCategoryKey("food", new Set(["food-copia", "food-copia-2"]))).toBe("food-copia-3");
    const long = duplicateCategoryKey("a".repeat(40), new Set());
    expect(long).toHaveLength(40);
    expect(long).toMatch(CATEGORY_KEY_PATTERN);
    expect(long.endsWith("-copia")).toBe(true);
  });
});

describe("RF-GAS-47: etiquetas", () => {
  it("el nombre se compara sin distinguir mayúsculas ni espacios de más", () => {
    expect(normalizeTagName("  Viaje   a LISBOA ")).toBe("viaje a lisboa");
    expect(normalizeTagName("Súper")).toBe(normalizeTagName("SÚPER"));
    // Los acentos sí distinguen: «papá» y «papa» son etiquetas distintas.
    expect(normalizeTagName("papá")).not.toBe(normalizeTagName("papa"));
  });
});

describe("RF-GAS-07: texto de búsqueda", () => {
  it("no distingue mayúsculas ni acentos", () => {
    expect(searchText("Panadería  LA Niña")).toBe("panaderia la nina");
  });
});

describe("políticas pendientes de confirmar", () => {
  it("RF-GAS-18: por defecto entran en el reparto los miembros con cuenta y no los que no la tienen", () => {
    expect(defaultIncludeInSplit({ hasAccount: true })).toBe(true);
    expect(defaultIncludeInSplit({ hasAccount: false })).toBe(false);
  });

  it("RF-GAS-35: un ex miembro aparece en los saldos solo mientras su saldo no sea cero", () => {
    expect(showsInBalances({ active: false, balanceCents: -1 })).toBe(true);
    expect(showsInBalances({ active: false, balanceCents: 0 })).toBe(false);
    expect(showsInBalances({ active: true, balanceCents: 0 })).toBe(true);
  });

  it("RF-GAS-02: la fecha de un gasto admite como mucho un día en el futuro", () => {
    expect(latestExpenseDate("2026-12-31")).toBe("2027-01-01");
  });
});
