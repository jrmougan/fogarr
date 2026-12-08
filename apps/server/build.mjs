// Empaquetado del servidor (docs/arquitectura/01-stack.md, apartado 6):
//   src/main.ts     → dist/main.js   (el proceso del servidor)
//   scripts/cli.ts  → dist/cli.js    (la CLI `fogarr`: migraciones, semillas, importación)
//
// Regla: el paquete incluye el código PROPIO (apps/server y los paquetes `@fogarr/*`, que
// son TypeScript fuente) y deja FUERA las dependencias de terceros, que se cargan del único
// `node_modules` de producción. Por eso los `@fogarr/*` van en `devDependencies` y todo lo
// que el paquete importa de terceros debe estar en `dependencies`: este script lo comprueba.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";

const root = import.meta.dirname;
const outdir = join(root, "dist");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/**
 * Dependencias opcionales: se cargan con `import()` y NO van en la imagen normal
 * (`pnpm deploy --prod --no-optional`). Hoy, `mysql2` para `fogarr import-killbill`
 * (imagen `importer`).
 */
const OPTIONAL_EXTERNALS = new Set(Object.keys(pkg.optionalDependencies ?? {}));

const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
const packageNameOf = (specifier) =>
  specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : (specifier.split("/")[0] ?? specifier);

/** Marca como externa toda importación de un paquete de terceros; el código propio se incluye. */
const externalizeThirdParty = {
  name: "externalize-third-party",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith("@/") || args.path.startsWith("@fogarr/")) return undefined;
      return { path: args.path, external: true };
    });
  },
};

rmSync(outdir, { recursive: true, force: true });

const result = await build({
  absWorkingDir: root,
  entryPoints: { main: "src/main.ts", cli: "scripts/cli.ts" },
  outdir,
  bundle: true,
  splitting: true, // el código común a las dos entradas sale una sola vez
  chunkNames: "chunks/[name]-[hash]",
  format: "esm",
  platform: "node",
  target: "node24",
  sourcemap: true,
  metafile: true,
  legalComments: "none",
  logLevel: "info",
  tsconfig: join(root, "tsconfig.json"),
  plugins: [externalizeThirdParty],
});

// Comprobación: toda importación externa del paquete es un módulo de Node o una
// dependencia de PRODUCCIÓN declarada. Si no, la imagen arrancaría y fallaría al importar.
const declared = new Set(Object.keys(pkg.dependencies ?? {}));
const missing = new Set();
const used = new Set();
for (const output of Object.values(result.metafile.outputs)) {
  for (const imported of output.imports) {
    if (!imported.external || builtins.has(imported.path)) continue;
    const name = packageNameOf(imported.path);
    used.add(name);
    if (!declared.has(name) && !OPTIONAL_EXTERNALS.has(name)) missing.add(name);
  }
}
if (missing.size > 0) {
  console.error(
    `build: el paquete importa dependencias que no están en "dependencies" de @fogarr/server: ${[...missing].sort().join(", ")}`,
  );
  process.exit(1);
}

writeFileSync(join(outdir, "meta.json"), JSON.stringify(result.metafile));
console.log(`build: dependencias externas (${used.size}): ${[...used].sort().join(", ")}`);
