// Regla de lint propia: fuera de `apps/server/src/core/**` y de `apps/server/scripts/**`, un
// fragmento `sql` de Kysely no puede nombrar tablas ni contener subconsultas, y no se usan
// `sql.raw`, `sql.table` ni `sql.id`.
//
// Por qué: el cliente acotado por hogar (`ctx.db`) filtra las tablas que ve en el árbol de
// la consulta; el texto de un fragmento `sql` es opaco para él. El plugin ya lo rechaza en
// ejecución (`apps/server/src/core/db/tenant-plugin.ts`, mismas palabras); esta regla lo
// avisa al escribirlo. Las tablas y las subconsultas se escriben con el constructor.
//
// Se prueba a sí misma con `scripts/boundary-fixtures/.../raw-sql.ts`: si deja de detectar
// esos casos, falla.
import { globSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const serverSrc = join(root, "apps/server/src");
const migrationsDir = join(root, "apps/server/migrations");
const fixture = join(root, "scripts/boundary-fixtures/apps/server/src/modules/lists/server/raw-sql.ts");
const EXPECTED_IN_FIXTURE = 6;

const FORBIDDEN_SQL = /\b(select|table|insert|update|delete|merge|into|copy|truncate)\b|;|--|\/\*/i;
const FORBIDDEN_HELPERS = new Set(["raw", "table", "id"]);

function tableNames(): string[] {
  const names = new Set<string>(["core_schema_migration"]);
  for (const owner of readdirSync(migrationsDir)) {
    for (const file of readdirSync(join(migrationsDir, owner))) {
      const source = readFileSync(join(migrationsDir, owner, file), "utf8");
      for (const match of source.matchAll(/CREATE TABLE "(\w+)"/g)) names.add(match[1] as string);
    }
  }
  return [...names];
}
const TABLE_NAMES = new RegExp(`\\b(${tableNames().join("|")})\\b`, "i");

interface Finding {
  file: string;
  line: number;
  message: string;
}

function check(file: string): Finding[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const findings: Finding[] = [];
  const report = (node: ts.Node, message: string) =>
    findings.push({ file: relative(root, file), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, message });

  const visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node) && ts.isIdentifier(node.tag) && node.tag.text === "sql") {
      const template = node.template;
      const text = ts.isNoSubstitutionTemplateLiteral(template)
        ? template.text
        : [template.head.text, ...template.templateSpans.map((span) => span.literal.text)].join(" ");
      const table = TABLE_NAMES.exec(text);
      const word = FORBIDDEN_SQL.exec(text);
      if (table) report(node, `el fragmento sql nombra la tabla «${table[1]}»`);
      else if (word) report(node, `el fragmento sql contiene «${word[0]}»`);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "sql" &&
      FORBIDDEN_HELPERS.has(node.expression.name.text)
    ) {
      report(node, `sql.${node.expression.name.text}() no se usa fuera del núcleo`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

const selfTest = check(fixture);
if (selfTest.length !== EXPECTED_IN_FIXTURE) {
  console.error(`check-raw-sql: la regla detecta ${selfTest.length} de los ${EXPECTED_IN_FIXTURE} casos de prueba de ${relative(root, fixture)}`);
  process.exit(1);
}

const files = globSync("**/*.ts", { cwd: serverSrc })
  .filter((file) => !file.startsWith("core/") && !file.endsWith(".d.ts"))
  .map((file) => join(serverSrc, file));
const findings = files.flatMap(check);
for (const finding of findings) {
  console.error(`${finding.file}:${finding.line}: ${finding.message}`);
}
if (findings.length > 0) {
  console.error(
    "\nFuera de core/** y scripts/**, las tablas y las subconsultas se escriben con el constructor de consultas de `ctx.db`, " +
      "que es lo que se acota por hogar (docs/arquitectura/03-tenancy-y-seguridad.md, apartado 4).",
  );
  process.exit(1);
}
console.log(`SQL crudo: ${files.length} ficheros sin fragmentos que nombren tablas (${EXPECTED_IN_FIXTURE} casos de prueba detectados)`);
