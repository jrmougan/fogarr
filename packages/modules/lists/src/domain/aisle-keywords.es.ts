import type { SystemAisleKey } from "./aisles";

/**
 * Palabras clave de los pasillos en español (docs/spec/03-listas.md, RF-LIS-14 y apartado
 * 4.6). Se escriben normalizadas (minúsculas, sin tildes) y en SINGULAR: la coincidencia
 * admite el plural y, en las de 5 letras o más, cualquier prefijo de palabra
 * (`aisles.ts`, `keywordMatches`). Una palabra clave de varias palabras («tomate frito»)
 * exige esas palabras seguidas.
 *
 * El orden importa: a igual longitud gana la primera según el orden de los pasillos y,
 * dentro de un pasillo, el de esta tabla.
 *
 * Pendiente de confirmar: la especificación pide copiar «tal cual» las de killbill
 * (`src/lib/aisles.ts`), que no estaban disponibles al escribir esta lista; se redactó a
 * partir de la tabla de pasillos y de los casos de la especificación. `other` no tiene
 * palabras clave (nunca se fuerza).
 */
export const AISLE_KEYWORDS_ES: Readonly<Record<Exclude<SystemAisleKey, "other">, readonly string[]>> = {
  produce: [
    "fruta", "verdura", "tomate", "lechuga", "cebolla", "ajo", "patata", "zanahoria", "pimiento", "pepino",
    "calabacin", "berenjena", "brocoli", "coliflor", "espinaca", "acelga", "puerro", "apio", "perejil", "cilantro",
    "albahaca", "champiñon", "seta", "manzana", "pera", "platano", "naranja", "mandarina", "limon", "lima",
    "fresa", "uva", "melon", "sandia", "piña", "melocoton", "kiwi", "aguacate", "mango", "cereza",
    "ciruela", "frambuesa", "arandano", "granada", "higo", "calabaza", "rucula", "canonigo", "judia verde", "maiz dulce",
    "jengibre", "batata", "alcachofa", "esparrago", "remolacha", "rabano", "col", "repollo", "ensalada",
  ],
  dairy_eggs: [
    "leche", "yogur", "queso", "mantequilla", "nata", "huevo", "kefir", "requeson", "cuajada", "natillas",
    "flan", "margarina", "batido", "mozzarella", "burrata", "parmesano", "lacteo",
  ],
  meat_fish: [
    "carne", "pollo", "pavo", "ternera", "cerdo", "cordero", "conejo", "chuleta", "filete", "solomillo",
    "lomo", "costilla", "hamburguesa", "salchicha", "chorizo", "jamon", "bacon", "panceta", "morcilla", "longaniza",
    "pescado", "merluza", "salmon", "atun fresco", "bacalao", "dorada", "lubina", "sardina", "boqueron", "gamba",
    "langostino", "mejillon", "almeja", "calamar", "sepia", "pulpo", "marisco", "fiambre", "embutido", "pechuga",
    "muslo", "picada", "salami", "mortadela",
  ],
  bakery: [
    "pan", "barra", "baguette", "chapata", "hogaza", "bollo", "bolleria", "croissant", "magdalena", "bizcocho",
    "tostada", "pan de molde", "pan rallado", "picos", "regaña", "tarta", "rosquilla", "napolitana", "ensaimada",
  ],
  frozen: [
    "congelado", "helado", "polo", "hielo", "pizza congelada", "verdura congelada", "croqueta", "varitas de merluza", "empanadilla",
  ],
  pantry: [
    "arroz", "pasta", "macarron", "espagueti", "fideo", "harina", "azucar", "sal", "aceite", "vinagre",
    "legumbre", "lenteja", "garbanzo", "alubia", "tomate frito", "tomate triturado", "conserva", "atun", "caballa", "aceituna",
    "galleta", "cereal", "chocolate", "cacao", "cafe", "infusion", "manzanilla", "miel", "mermelada", "especia",
    "pimienta", "oregano", "pimenton", "caldo", "sopa", "mayonesa", "ketchup", "mostaza", "salsa", "levadura",
    "gelatina", "frutos secos", "almendra", "nuez", "cacahuete", "patatas fritas", "snack", "pan tostado", "quinoa", "avena",
  ],
  beverages: [
    "agua", "zumo", "refresco", "cola", "coca cola", "gaseosa", "tonica", "cerveza", "vino", "cava",
    "sidra", "licor", "ron", "ginebra", "whisky", "te", "bebida", "isotonica", "horchata", "vermut",
  ],
  household_hygiene: [
    "detergente", "suavizante", "lejia", "friegasuelos", "lavavajillas", "limpiador", "estropajo", "bayeta", "fregona", "papel higienico",
    "papel de cocina", "servilleta", "pañuelo", "bolsa de basura", "champu", "gel", "jabon", "desodorante", "pasta de dientes", "cepillo de dientes",
    "colutorio", "compresa", "tampon", "pañal", "toallita", "maquinilla", "espuma de afeitar", "crema", "colonia", "algodon",
    "bastoncillo", "insecticida", "ambientador", "pila", "bombilla",
  ],
};
