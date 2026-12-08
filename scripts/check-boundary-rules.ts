// Prueba de las reglas de fronteras: ejecuta dependency-cruiser sobre un árbol con
// importaciones prohibidas a propósito (`scripts/boundary-fixtures`) y falla si alguna regla
// esperada NO se dispara. Evita que una regla mal escrita pase en verde sin vigilar nada.
import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";

const EXPECTED = [
  "module-package-isolation-expenses",
  "packages-no-node-builtins",
  "domain-is-pure",
  "module-domain-deps",
  "core-kernel-lib-pure",
  "core-tokens-i18n-no-deps",
  "api-package-deps",
  "not-to-unresolvable",
  "no-non-package-json",
  "packages-no-platform",
  "server-core-services-public-api",
  "server-module-isolation-expenses",
  "server-modules-core-public-api",
  "root-db-only-in-core",
  "server-pg-only-in-db",
  "server-no-ui",
  "server-no-tsx",
  "server-hono-only-at-the-edge",
  "server-orpc-only-in-http",
  "server-core-no-modules",
  "server-no-other-apps",
  "web-core-no-modules",
  "web-ui-is-leaf",
  "web-core-services-public-api",
  "web-modules-core-public-api",
  "web-module-isolation-expenses",
  "web-registry-only-from-entry",
  "web-routes-only-pages",
  "web-no-server-libs",
  "web-no-node-builtins",
  "web-no-other-apps",
  "mobile-module-isolation-expenses",
  "mobile-modules-core-public-api",
  "mobile-no-other-apps",
  "mobile-no-server-libs",
];

// El servidor no contiene interfaz: ni un solo fichero .tsx (02-arquitectura-modular.md, 4.2).
const serverRoot = fileURLToPath(new URL("../apps/server/", import.meta.url));
const tsx = globSync("{src,scripts}/**/*.tsx", { cwd: serverRoot });
if (tsx.length > 0) {
  console.error(`apps/server no puede contener ficheros .tsx: ${tsx.join(", ")}`);
  process.exit(1);
}

const cwd = fileURLToPath(new URL("./boundary-fixtures/", import.meta.url));
const result = spawnSync(
  "pnpm",
  ["exec", "depcruise", "-c", "../../.dependency-cruiser.cjs", "--output-type", "json", "packages", "apps"],
  { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (!result.stdout.trim().startsWith("{")) {
  console.error(result.stderr || result.stdout);
  process.exit(1);
}
const report = JSON.parse(result.stdout) as { summary: { violations: Array<{ rule: { name: string } }> } };
const fired = new Set(report.summary.violations.map((violation) => violation.rule.name));
const missing = EXPECTED.filter((name) => !fired.has(name));
if (missing.length > 0) {
  console.error(`Reglas de fronteras que NO detectan su caso de prueba: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`Reglas de fronteras: ${EXPECTED.length} casos de prueba detectados`);
