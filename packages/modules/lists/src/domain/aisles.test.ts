import { describe, expect, it } from "vitest";
import es from "../i18n/es.json";
import { AISLE_KEYWORDS_ES } from "./aisle-keywords.es";
import { aisleOrder, autoAssignAisle, isSystemAisle, keywordMatches, normalizeAisle, SYSTEM_AISLES } from "./aisles";

describe("RF-LIS-14: vocabulario de pasillos", () => {
  it("son los 9 de killbill, con «other» al final y sin palabras clave", () => {
    expect(SYSTEM_AISLES.map((aisle) => aisle.key)).toEqual(["produce", "dairy_eggs", "meat_fish", "bakery", "frozen", "pantry", "beverages", "household_hygiene", "other"]);
    expect(SYSTEM_AISLES.map((aisle) => aisle.sortOrder)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 99]);
    expect(Object.keys(AISLE_KEYWORDS_ES)).not.toContain("other");
  });

  it("cada pasillo tiene su etiqueta traducible en es", () => {
    const labels: Record<string, string> = es.lists.aisle;
    for (const aisle of SYSTEM_AISLES) expect(labels[aisle.key], aisle.key).toBeTruthy();
  });

  it("orden de la vista: el del vocabulario y «sin pasillo» al final", () => {
    expect(aisleOrder("produce")).toBeLessThan(aisleOrder("other"));
    expect(aisleOrder("other")).toBeLessThan(aisleOrder(null));
    expect(isSystemAisle("bakery")).toBe(true);
    expect(isSystemAisle("panaderia")).toBe(false);
  });
});

describe("RF-LIS-14 CA1: pasillo de la petición", () => {
  it("sin aisleKey se autoasigna; null o «» deja sin pasillo; una clave desconocida es inválida", () => {
    expect(normalizeAisle(undefined)).toEqual({ kind: "auto" });
    expect(normalizeAisle(null)).toEqual({ kind: "set", key: null });
    expect(normalizeAisle("  ")).toEqual({ kind: "set", key: null });
    expect(normalizeAisle("dairy_eggs")).toEqual({ kind: "set", key: "dairy_eggs" });
    expect(normalizeAisle("lacteos")).toEqual({ kind: "invalid" });
  });
});

describe("RF-LIS-14 CA2: autoasignación por nombre", () => {
  it.each([
    ["Leche", "dairy_eggs"],
    ["leche entera", "dairy_eggs"],
    ["Plátanos", "produce"],
    ["Pan", "bakery"],
    ["Pollo", "meat_fish"],
    ["Helado de vainilla", "frozen"],
    ["Arroz", "pantry"],
    ["Cerveza", "beverages"],
    ["Papel higiénico", "household_hygiene"],
    ["Champú", "household_hygiene"],
    ["HUEVOS", "dairy_eggs"],
  ])("«%s» → %s", (name, aisle) => {
    expect(autoAssignAisle(name)).toBe(aisle);
  });

  it("sin coincidencia queda null: nunca se fuerza «other»", () => {
    expect(autoAssignAisle("Regalo para Ana")).toBeNull();
    expect(autoAssignAisle("")).toBeNull();
    expect(autoAssignAisle("   ")).toBeNull();
  });

  it("gana la palabra clave más larga: «Tomate frito» → despensa, «Tomate» → fruta y verdura", () => {
    expect(autoAssignAisle("Tomate frito")).toBe("pantry");
    expect(autoAssignAisle("tomate")).toBe("produce");
    expect(autoAssignAisle("Atún fresco")).toBe("meat_fish");
    // «atun» (carne y pescado) y «lata» (despensa) miden lo mismo: gana el primer pasillo, como en killbill.
    expect(autoAssignAisle("Atún en lata")).toBe("meat_fish");
    expect(autoAssignAisle("Pan de molde")).toBe("bakery");
    expect(autoAssignAisle("Patatas fritas")).toBe("pantry");
  });

  it("a igual longitud gana el primer pasillo según el orden de la tabla", () => {
    // «leche» (dairy_eggs, 5) y «fruta» (produce, 5): produce va antes en el vocabulario.
    expect(autoAssignAisle("Leche con fruta")).toBe("produce");
  });

  it("no distingue mayúsculas ni tildes", () => {
    expect(autoAssignAisle("CHAMPIÑONES")).toBe("produce");
    expect(autoAssignAisle("salmon")).toBe(autoAssignAisle("Salmón"));
  });
});

describe("RF-LIS-14 CA3: palabra completa o prefijo de palabra, nunca subcadena", () => {
  it("«Pantalones» ya no cae en panadería por contener «pan»; «Empanada» sí, por su propia palabra clave", () => {
    expect(autoAssignAisle("Pantalones")).toBeNull();
    expect(autoAssignAisle("Empanada")).toBe("bakery");
  });

  it("los plurales y los prefijos de palabra sí casan: «tomates», «quesos», «pescados»", () => {
    expect(autoAssignAisle("Tomates")).toBe("produce");
    expect(autoAssignAisle("quesos")).toBe("dairy_eggs");
    expect(autoAssignAisle("Pescados")).toBe("meat_fish");
    expect(autoAssignAisle("limones")).toBe("produce");
  });

  it.each([
    ["Té verde", "pantry"],
    ["Tenedores de plástico", null],
    ["Sal", "pantry"],
    ["Salmón", "meat_fish"],
    ["Salsa de soja", "pantry"],
    ["Salchichas", "meat_fish"],
    ["Pantalón", null],
    ["Panceta", null],
    ["Ajos", "produce"],
    ["Gel de ducha", "household_hygiene"],
    ["Gelatina", null],
    ["Coca cola", "beverages"],
    ["Colador", null],
    ["Peras", "produce"],
    ["Perejil", null],
    ["Polos", "frozen"],
    ["Pollo", "meat_fish"],
  ])("falso positivo conocido: «%s» → %s", (name, aisle) => {
    expect(autoAssignAisle(name)).toBe(aisle);
  });

  it("regla de casado de palabras: corta exige la palabra o su plural; larga admite prefijo", () => {
    expect(keywordMatches("pan", "pan")).toBe(true);
    expect(keywordMatches("panes", "pan")).toBe(true);
    expect(keywordMatches("pantalon", "pan")).toBe(false);
    expect(keywordMatches("empanada", "pan")).toBe(false);
    expect(keywordMatches("tomates", "tomate")).toBe(true);
    expect(keywordMatches("tomatera", "tomate")).toBe(true);
    expect(keywordMatches("colador", "cola")).toBe(false);
    expect(keywordMatches("colas", "cola")).toBe(true);
  });
});

describe("RF-LIS-14 CA6: palabras clave", () => {
  it("todas están normalizadas o se normalizan sin perderse, y ninguna se repite en dos pasillos", () => {
    const seen = new Map<string, string>();
    for (const [aisle, keywords] of Object.entries(AISLE_KEYWORDS_ES)) {
      for (const keyword of keywords) {
        expect(keyword.trim(), keyword).toBe(keyword);
        expect(keyword, keyword).toBe(keyword.toLowerCase());
        const previous = seen.get(keyword);
        expect(previous, `«${keyword}» en ${aisle} y ${previous}`).toBeUndefined();
        seen.set(keyword, aisle);
      }
    }
  });

  it("cada palabra clave, escrita sola, cae en su pasillo (salvo que otra más larga y distinta la contenga)", () => {
    for (const [aisle, keywords] of Object.entries(AISLE_KEYWORDS_ES)) {
      for (const keyword of keywords) expect(autoAssignAisle(keyword), keyword).toBe(aisle);
    }
  });
});
