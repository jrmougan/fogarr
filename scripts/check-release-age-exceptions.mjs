// `pnpm deps:check`: las excepciones a la antigüedad mínima de publicación de pnpm
// (`minimumReleaseAgeExclude` en pnpm-workspace.yaml) son temporales. Mientras el bloque
// exista debe llevar una fecha de retirada (`# RETIRAR ANTES DE: AAAA-MM-DD`), y pasada esa
// fecha esta comprobación falla (también en CI) hasta que se borre el bloque o se
// justifique una fecha nueva (docs/arquitectura/01-stack.md, apartado 7).
//
//   node scripts/check-release-age-exceptions.mjs [--today=AAAA-MM-DD]
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MARK = /^# RETIRAR ANTES DE: (\d{4}-\d{2}-\d{2})\s*$/m;

/** Función pura (la usa también la prueba manual con `--today`). */
export function checkExceptions(yaml, today) {
  const block = /^minimumReleaseAgeExclude:\s*\n((?:\s+-.*\n?)+)/m.exec(yaml);
  if (!block) return { ok: true, message: "no hay excepciones a la antigüedad mínima de publicación" };
  const count = block[1].split("\n").filter((line) => line.trim().startsWith("-")).length;
  const deadline = MARK.exec(yaml)?.[1];
  if (!deadline) {
    return { ok: false, message: `hay ${count} excepciones sin fecha de retirada («# RETIRAR ANTES DE: AAAA-MM-DD»)` };
  }
  if (today > deadline) {
    return {
      ok: false,
      message:
        `las ${count} excepciones debían retirarse antes del ${deadline}. Borra el bloque ` +
        "`minimumReleaseAgeExclude` de pnpm-workspace.yaml y ejecuta `pnpm install`; si pnpm rechaza " +
        "alguna versión por reciente, deja solo esa, con su motivo y una fecha nueva.",
    };
  }
  return { ok: true, message: `${count} excepciones vigentes; se retiran antes del ${deadline}` };
}

if (import.meta.main) {
  const today =
    process.argv.find((arg) => arg.startsWith("--today="))?.slice("--today=".length) ??
    new Date().toISOString().slice(0, 10);
  const yaml = readFileSync(join(import.meta.dirname, "../pnpm-workspace.yaml"), "utf8");
  const result = checkExceptions(yaml, today);
  console.log(`deps:check: ${result.ok ? "correcto" : "FALLA"}: ${result.message}`);
  if (!result.ok) process.exit(1);
}
