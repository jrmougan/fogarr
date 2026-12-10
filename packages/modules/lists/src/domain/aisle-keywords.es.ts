import type { SystemAisleKey } from "./aisles";

/**
 * Palabras clave de los pasillos en español (docs/spec/03-listas.md, RF-LIS-14 y apartado
 * 4.6): copiadas **tal cual** de killbill (`src/lib/aisles.ts`, última migración
 * `20260711130000_remove_list_bridge_add_aisle`), en su orden y con sus claves traducidas
 * (`fruta_verdura` → `produce`, …). Se comparan normalizadas (minúsculas, sin tildes: «panal»
 * es «pañal»); la coincidencia admite el plural y, en las de 5 letras o más, cualquier prefijo
 * de palabra (`aisles.ts`, `keywordMatches`). Una palabra clave de varias palabras
 * («tomate frito») exige esas palabras seguidas.
 *
 * Lo único que cambia respecto a killbill es la REGLA de coincidencia (palabra o prefijo, no
 * subcadena; RF-LIS-14 CA3), no la lista. El orden importa: a igual longitud gana la primera
 * según el orden de los pasillos y, dentro de un pasillo, el de esta tabla. `other` no tiene
 * palabras clave (nunca se fuerza).
 */
export const AISLE_KEYWORDS_ES: Readonly<Record<Exclude<SystemAisleKey, "other">, readonly string[]>> = {
  produce: [
    "fruta", "verdura", "manzana", "platano", "banana", "naranja", "limon", "pera",
    "uva", "fresa", "melon", "sandia", "tomate", "lechuga", "cebolla", "ajo", "patata",
    "zanahoria", "pepino", "pimiento", "calabacin", "brocoli", "espinaca", "aguacate",
    "champinon", "seta", "kiwi", "mandarina", "apio", "puerro", "berenjena",
  ],
  dairy_eggs: [
    "leche", "yogur", "queso", "mantequilla", "nata", "huevo", "huevos", "cuajada",
    "batido", "kefir", "flan", "natillas", "margarina",
  ],
  meat_fish: [
    "carne", "pollo", "pavo", "cerdo", "ternera", "filete", "bistec", "chuleta",
    "salchicha", "hamburguesa", "jamon", "chorizo", "bacon", "pescado", "salmon",
    "atun", "merluza", "gamba", "marisco", "bacalao", "sardina", "lomo", "costilla",
  ],
  bakery: [
    "pan", "barra", "baguette", "bolleria", "croissant", "napolitana", "magdalena",
    "bizcocho", "tostada", "pan de molde", "donut", "ensaimada", "empanada",
  ],
  frozen: [
    "congelado", "helado", "pizza", "croqueta", "varitas", "guisantes congelados",
    "hielo", "polo",
  ],
  pantry: [
    "arroz", "pasta", "macarrones", "espagueti", "harina", "azucar", "sal", "aceite",
    "vinagre", "conserva", "lata", "legumbre", "garbanzo", "lenteja", "alubia",
    "cereal", "galleta", "chocolate", "cafe", "te", "mermelada", "miel", "salsa",
    "tomate frito", "caldo", "especia", "snack", "patatas fritas", "frutos secos",
  ],
  beverages: [
    "agua", "refresco", "cola", "zumo", "cerveza", "vino", "bebida", "gaseosa",
    "tonica", "energetica", "isotonica", "sidra",
  ],
  household_hygiene: [
    "papel", "higienico", "servilleta", "detergente", "suavizante", "lejia",
    "limpiador", "friegasuelos", "lavavajillas", "jabon", "champu", "gel", "pasta de dientes",
    "cepillo", "desodorante", "compresa", "panal", "bolsa de basura", "estropajo", "bayeta",
  ],
};
