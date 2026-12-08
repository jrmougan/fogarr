// `pnpm i18n:check`: comprueba las claves entre idiomas en todos los paquetes.
//  - `es` es la fuente de verdad: `gl` y `en` no pueden tener claves que no existan en `es` (error).
//  - `es` debe estar completo (error): toda clave i18n que declaran los descriptores (`labelKey`,
//    `nameKey`, `descriptionKey`, `titleKey`) y los permisos del núcleo existe en `es`, y ningún
//    valor de `es` es una clave cruda sin traducir (p. ej. "expense.read").
//  - Las claves que falten en `gl` o `en` recurren a `es` y se listan como aviso… salvo que
//    el idioma esté en `TRANSLATED_LOCALES` (los que un cliente elige por su cuenta): ahí es error.
//  - En los paquetes de módulo, el objeto raíz es el identificador del módulo.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TRANSLATED_LOCALES } from "../packages/core/src/i18n/locales";

type Tree = { [key: string]: string | Tree };

const root = fileURLToPath(new URL("..", import.meta.url));
const OTHER_LOCALES = ["gl", "en"];

function keysOf(tree: Tree, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string" ? [`${prefix}${key}`] : keysOf(value, `${prefix}${key}.`),
  );
}

function read(path: string): Tree {
  return JSON.parse(readFileSync(path, "utf8")) as Tree;
}

const modulesDir = join(root, "packages/modules");
const bundles = [
  { name: "@fogarr/core", dir: join(root, "packages/core/src/i18n/messages"), roots: ["core", "common", "errors"] },
  ...readdirSync(modulesDir)
    .filter((id) => existsSync(join(modulesDir, id, "src/i18n")))
    .map((id) => ({ name: `@fogarr/module-${id}`, dir: join(modulesDir, id, "src/i18n"), roots: [id] })),
];

const errors: string[] = [];
let warnings = 0;

function entriesOf(tree: Tree, prefix = ""): Array<[string, string]> {
  return Object.entries(tree).flatMap(([key, value]): Array<[string, string]> =>
    typeof value === "string" ? [[`${prefix}${key}`, value]] : entriesOf(value, `${prefix}${key}.`),
  );
}

/** Un valor como "expense.read" o "settings.manage" es una clave copiada, no un texto. */
const RAW_KEY = /^[a-z][A-Za-z]*(\.[A-Za-z]+)+$/;

/** Claves i18n referenciadas en el código compartido: `labelKey: "..."`, `nameKey: "..."`, etc. */
const KEY_REFERENCE = /\b(?:labelKey|nameKey|descriptionKey|titleKey|bodyKey)\s*:\s*"([^"]+)"/g;

function referencedKeys(file: string): string[] {
  if (!existsSync(file)) return [];
  return [...readFileSync(file, "utf8").matchAll(KEY_REFERENCE)].map((match) => match[1] as string);
}

const allEsKeys = new Set<string>();

for (const bundle of bundles) {
  const esPath = join(bundle.dir, "es.json");
  if (!existsSync(esPath)) {
    errors.push(`${bundle.name}: falta es.json`);
    continue;
  }
  const es = read(esPath);
  const unexpectedRoots = Object.keys(es).filter((key) => !bundle.roots.includes(key));
  if (unexpectedRoots.length > 0) {
    errors.push(`${bundle.name}: es.json tiene raíces no permitidas: ${unexpectedRoots.join(", ")}`);
  }
  const esKeys = new Set(keysOf(es));
  for (const key of esKeys) allEsKeys.add(key);
  const raw = entriesOf(es).filter(([, value]) => RAW_KEY.test(value));
  if (raw.length > 0) {
    errors.push(
      `${bundle.name}: es.json tiene ${raw.length} valores sin traducir (clave cruda): ${raw
        .slice(0, 5)
        .map(([key]) => key)
        .join(", ")}${raw.length > 5 ? "…" : ""}`,
    );
  }
  for (const locale of OTHER_LOCALES) {
    const path = join(bundle.dir, `${locale}.json`);
    if (!existsSync(path)) {
      errors.push(`${bundle.name}: falta ${locale}.json`);
      continue;
    }
    const keys = new Set(keysOf(read(path)));
    const extra = [...keys].filter((key) => !esKeys.has(key));
    if (extra.length > 0) {
      errors.push(`${bundle.name}: ${locale}.json tiene claves que no existen en es.json: ${extra.join(", ")}`);
    }
    const missing = [...esKeys].filter((key) => !keys.has(key));
    if (missing.length > 0 && (TRANSLATED_LOCALES as readonly string[]).includes(locale)) {
      errors.push(
        `${bundle.name}: ${locale} está en TRANSLATED_LOCALES (se elige automáticamente) pero a ${locale}.json le faltan ${missing.length} claves`,
      );
    } else if (missing.length > 0) {
      warnings += missing.length;
      console.warn(`aviso: ${bundle.name}: a ${locale}.json le faltan ${missing.length} claves (recurren a es)`);
    }
  }
}

// Toda clave que declaran los descriptores y los permisos del núcleo existe en `es`.
const sources = [
  join(root, "packages/core/src/kernel/permissions.ts"),
  ...readdirSync(modulesDir).map((id) => join(modulesDir, id, "src/descriptor.ts")),
];
for (const file of sources) {
  const missing = [...new Set(referencedKeys(file))].filter((key) => !allEsKeys.has(key));
  if (missing.length > 0) {
    errors.push(`${file.slice(root.length)}: claves que faltan en es.json: ${missing.join(", ")}`);
  }
}

if (errors.length > 0) {
  console.error(`i18n:check: ${errors.length} error(es)\n- ${errors.join("\n- ")}`);
  process.exit(1);
}
console.log(`i18n:check: correcto (${bundles.length} paquetes, ${warnings} claves sin traducir)`);
