// Regla de lint propia: en `apps/server/src/**`, un error se registra ENTERO y con la clave `err`
// (`logger.error({ err: error }, "…")`), para que `describeError` (`@/core/kernel`) elija qué sale.
//
// Por qué: `error.message` puede llevar datos de una persona (los valores de una fila, un correo,
// una ruta) y, pasado como texto, se registra tal cual (RNF-NUC-11).
//
// Detecta dos cosas: un `err:` cuyo valor no sea la variable del error, en cualquier objeto (también
// el que se prepara antes de registrarlo), y un `.message`, `.stack` o `String(error)` dentro de lo que
// se pasa a `logger`. Se prueba a sí misma con `scripts/boundary-fixtures/.../logged-errors.ts`.
import { globSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const serverSrc = join(root, "apps/server/src");
const fixture = join(root, "scripts/boundary-fixtures/apps/server/src/modules/lists/server/logged-errors.ts");
const EXPECTED_IN_FIXTURE = 9;

const LEVELS = new Set(["trace", "debug", "info", "warn", "error", "fatal"]);
const ERROR_NAMES = new Set(["error", "err", "cause"]);
const ERROR_TEXT = new Set(["message", "stack"]);

/** Excepciones, cada una con su porqué. Si una deja de hacer falta, se avisa sin fallar. */
const ALLOWED: ReadonlyArray<{ file: string; text: string }> = [
  // Un aviso de pg-boss, no un error: su texto es fijo y lo variable va en `data`, que no se registra.
  { file: "core/jobs/runner.ts", text: "warning.message" },
  // TODO(core/auth): pasar el error entero (`err: cause`).
  { file: "core/auth/http.ts", text: "cause.message" },
];

interface Finding {
  file: string;
  line: number;
  text: string;
  message: string;
}

const isLoggerCall = (node: ts.Node): node is ts.CallExpression => {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || !LEVELS.has(node.expression.name.text)) return false;
  const target = node.expression.expression;
  const name = ts.isIdentifier(target) ? target.text : ts.isPropertyAccessExpression(target) ? target.name.text : "";
  return /^(log|logger)$/i.test(name) || name.endsWith("Logger");
};

function check(file: string): Finding[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const findings: Finding[] = [];
  const report = (node: ts.Node, message: string) =>
    findings.push({ file: relative(serverSrc, file), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.getText(), message });

  const visit = (node: ts.Node, logged: boolean): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === "err") {
      const value = node.initializer;
      // El serializador de `core/kernel/logger.ts` es una función, no un error.
      if (!ts.isArrowFunction(value) && (!ts.isIdentifier(value) || !ERROR_NAMES.has(value.text))) {
        report(value, `\`err\` recibe el error entero, no \`${value.getText()}\``);
        return;
      }
    }
    if (logged && ts.isPropertyAccessExpression(node) && ERROR_TEXT.has(node.name.text)) {
      report(node, `se registra \`${node.getText()}\``);
      return;
    }
    if (logged && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "String" && node.arguments.some((argument) => ts.isIdentifier(argument) && ERROR_NAMES.has(argument.text))) {
      report(node, `se registra \`${node.getText()}\``);
      return;
    }
    if (isLoggerCall(node)) for (const argument of node.arguments) visit(argument, true);
    else ts.forEachChild(node, (child) => visit(child, logged));
  };
  visit(source, false);
  return findings;
}

const selfTest = check(fixture);
if (selfTest.length !== EXPECTED_IN_FIXTURE) {
  console.error(`check-logged-errors: la regla detecta ${selfTest.length} de los ${EXPECTED_IN_FIXTURE} casos de prueba de ${relative(root, fixture)}`);
  process.exit(1);
}

const files = globSync("**/*.ts", { cwd: serverSrc })
  .filter((file) => !file.endsWith(".test.ts") && !file.endsWith(".harness.ts") && !file.endsWith(".d.ts"))
  .map((file) => join(serverSrc, file));
const found = files.flatMap(check);
const isAllowed = (finding: Finding) => ALLOWED.some((item) => item.file === finding.file && item.text === finding.text);
const findings = found.filter((finding) => !isAllowed(finding));
const unused = ALLOWED.filter((item) => !found.some((finding) => item.file === finding.file && item.text === finding.text));
for (const finding of findings) console.error(`apps/server/src/${finding.file}:${finding.line}: ${finding.message}`);
for (const item of unused) console.warn(`check-logged-errors: la excepción «${item.text}» de ${item.file} ya no hace falta: quítala`);
if (findings.length > 0) {
  console.error("\nPasa el error entero: `logger.error({ err: error }, \"…\")`. `describeError` elige qué sale (RNF-NUC-11).");
  process.exit(1);
}
console.log(`Errores registrados: ${files.length} ficheros sin mensajes de error sueltos (${EXPECTED_IN_FIXTURE} casos de prueba detectados)`);
