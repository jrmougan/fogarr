// `pnpm spec:check`: comprobación de la especificación y de su trazabilidad con las pruebas.
//
// 1. Lee las definiciones de requisito de `docs/spec` (formatos admitidos: tabla, negrita y
//    viñeta; descritos en `docs/arquitectura/04-convenciones.md`, apartado 10) y falla ante
//    identificadores duplicados, mal formados o sin prioridad.
// 2. Falla si el código, las pruebas, las propuestas de `docs/cambios` o cualquier otro
//    Markdown del repositorio citan un requisito que no existe.
// 3. Valida la forma de las propuestas de `docs/cambios` (`docs/cambios/README.md`).
// 4. Informa del avance: por módulo y prioridad, cuántos requisitos tienen al menos una prueba
//    que los cita en su título. Ese es el ÚNICO estado «implementado» que existe: no hay lista
//    aparte.
//
// Se prueba a sí misma con `scripts/spec-fixtures`: un árbol válido que no debe dar errores y
// otro con un caso por cada error; si deja de detectar alguno, falla.
//
// Uso: tsx scripts/check-spec.ts [--detalle]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

type Priority = "MVP" | "v1" | "futuro";
const PRIORITIES: Priority[] = ["MVP", "v1", "futuro"];

interface Requirement {
  id: string;
  /** `RF` (funcional, con prioridad) o `RNF` (no funcional, sin prioridad). */
  kind: "RF" | "RNF";
  prefix: string;
  priority: Priority | null;
  retired: boolean;
  file: string;
  line: number;
}

interface Problem {
  code: string;
  file: string;
  line: number;
  message: string;
}

interface Analysis {
  requirements: Map<string, Requirement>;
  /** Requisito → pruebas no omitidas cuyo título (o el de un `describe` que las contiene) lo cita. */
  covered: Map<string, string[]>;
  proposals: { proposed: number; applied: number };
  filesScanned: number;
  problems: Problem[];
}

// --- Identificadores ---------------------------------------------------------------------

const ID = "RN?F-[A-Z]{3}-\\d{2,3}[a-z]?";
const STRICT_ID = new RegExp(`^${ID}$`);
/** Todo lo que parece un identificador de requisito, bien o mal escrito. */
const TOKEN = /(?<![\w-])RN?F-(?:`?<MOD>`?|\w*)(?:-\w+)*/g;
/** Formas que no son citas: el patrón genérico (`RF-<MOD>-nn`, `RF-GAS-nn`) y el prefijo solo (`RF-LIS`). */
const PLACEHOLDER = /^RN?F-(?:`?<MOD>`?|[A-Z]{3})(?:-nn)?$/;
/** Continuación abreviada de una cita en Markdown: «RF-VEH-08, 09 y 39». */
const LIST_TAIL = /^(?:\s*(?:,|y|e|o)\s*\d{2,3}[a-z]?(?![\w.%-]))+/;
/** Rango en Markdown: «RF-NUC-10 a 13», «RF-NUC-152 a RF-NUC-158». */
const RANGE_TAIL = /^\s*(?:a|al|–|—)\s*(?:RN?F-[A-Z]{3}-)?(\d{2,3})(?![\w.%-])/;

/**
 * Registros de decisión que citan, como ejemplo, identificadores que nunca existieron. Los
 * registros no se reescriben, así que se exceptúan aquí, uno a uno.
 */
const HISTORICAL_EXCEPTIONS: Record<string, string[]> = {
  "docs/decisiones/0006-comparativa-de-flujos-de-trabajo.md": ["RF-VEH-08d", "RF-NUC-11b"],
};

// --- Ficheros ----------------------------------------------------------------------------

const SKIP_DIRS = new Set(["node_modules", "dist", "android", "ios", "coverage", "test-results", "playwright-report", "spec-fixtures"]);
/** Carpetas ocultas que sí se recorren (el resto, `.git` incluido, se salta). */
const HIDDEN_DIRS = new Set([".agents", ".github"]);
const IS_CODE = /\.(?:[cm]?tsx?|[cm]?js|sql)$/;
const IS_TEST = /\.(?:test|spec)\.[cm]?tsx?$|(?:^|\/)e2e\//;
/** Este fichero contiene, por fuerza, los identificadores inventados de su autoprueba. */
const SELF = "scripts/check-spec.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Los enlaces simbólicos (`.claude/skills/*`) no son directorios para `Dirent`: no se siguen.
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || (entry.name.startsWith(".") && !HIDDEN_DIRS.has(entry.name))) continue;
      walk(join(dir, entry.name), out);
    } else if (entry.isFile() && (entry.name.endsWith(".md") || IS_CODE.test(entry.name))) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

// --- 1. Definiciones de docs/spec ----------------------------------------------------------

const DEF_TABLE = new RegExp(`^(~~)?(${ID})(~~)?(?=$|\\s)`);
const DEF_BOLD = new RegExp(`^\\*\\*(~~)?(${ID})(~~)? · `);
const DEF_BULLET = new RegExp(`^- (${ID}) \\S`);
const FUTURE_HEADING = /futuro|más adelante/i;

function priorityIn(text: string): Priority | null {
  const match = /\b(MVP|v1|futuro)\b/i.exec(text);
  return match ? (PRIORITIES.find((priority) => priority.toLowerCase() === match[1]?.toLowerCase()) ?? null) : null;
}

/** Celdas de una fila de tabla, respetando las barras escapadas (`\|`). */
const cells = (line: string) => line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());

function readDefinitions(file: string, source: string, analysis: Analysis): void {
  const problem = (code: string, line: number, message: string) => analysis.problems.push({ code, file, line, message });
  let header: string[] | null = null;
  let heading = "";
  let fenced = false;

  source.split("\n").forEach((text, index) => {
    const line = index + 1;
    if (text.startsWith("```")) fenced = !fenced;
    if (fenced) return;
    if (!text.startsWith("|")) header = null;

    let id: string | undefined;
    let retired = false;
    let priority: Priority | null = null;

    if (text.startsWith("|")) {
      const row = cells(text);
      if (row[0]?.toLowerCase() === "id") {
        header = row.map((cell) => cell.toLowerCase());
        return;
      }
      // Solo definen las tablas «| ID | Requisito | … |» (no las de casos de uso ni las de API).
      if (header?.[1] !== "requisito" || /^:?-+:?$/.test(row[0] ?? "")) return;
      const match = DEF_TABLE.exec(row[0] ?? "");
      if (!match) {
        if (/^(~~)?RN?F\b/.test(row[0] ?? "")) problem("id-mal-formado", line, `la primera celda «${row[0]}» no es un identificador válido (RF-<MOD>-nn)`);
        return;
      }
      id = match[2];
      retired = Boolean(match[1] && match[3]);
      const column = header.findIndex((cell) => cell.startsWith("prio"));
      priority = column >= 0 ? priorityIn(row[column] ?? "") : FUTURE_HEADING.test(heading) ? "futuro" : null;
    } else if (/^\*\*(~~)?RN?F\b/.test(text)) {
      const match = DEF_BOLD.exec(text);
      if (!match) {
        problem("id-mal-formado", line, "la cabecera en negrita no tiene la forma «**RF-<MOD>-nn · Título · prioridad**»");
        return;
      }
      id = match[2];
      retired = Boolean(match[1] && match[3]);
      // Tras el identificador y el título, separados por «·» o «—»: «… · MVP**» o «…** — MVP — …».
      priority = priorityIn(text.split(/ · | — /).slice(2).join(" "));
    } else if (/^- RN?F\b/.test(text)) {
      const match = DEF_BULLET.exec(text);
      if (!match) {
        problem("id-mal-formado", line, "la viñeta no tiene la forma «- RF-<MOD>-nn Texto»");
        return;
      }
      if (!FUTURE_HEADING.test(heading)) {
        problem("vineta-fuera-de-futuro", line, `${match[1]}: una viñeta solo define un requisito bajo un epígrafe «Futuro»; si es una cita, no empieces la viñeta por el identificador`);
        return;
      }
      id = match[1];
      priority = "futuro";
    } else {
      if (/^#+ /.test(text) || /^\*\*[^*]+\*\*$/.test(text)) heading = text;
      return;
    }
    if (!id) return;

    const kind = id.startsWith("RNF") ? "RNF" : "RF";
    const previous = analysis.requirements.get(id);
    if (previous) {
      problem("id-duplicado", line, `${id} ya está definido en ${previous.file}:${previous.line}`);
      return;
    }
    if (kind === "RF" && !priority) problem("sin-prioridad", line, `${id} no indica prioridad (MVP, v1 o futuro)`);
    analysis.requirements.set(id, { id, kind, prefix: id.slice(0, id.lastIndexOf("-")), priority, retired, file, line });
  });
}

// --- 2. Citas ------------------------------------------------------------------------------

interface Citation {
  id: string;
  line: number;
  /** Viene de una lista o un rango abreviados («RF-VEH-08, 09»): solo en Markdown. */
  expanded: boolean;
}

function readCitations(file: string, source: string, analysis: Analysis): Citation[] {
  const markdown = file.endsWith(".md");
  const citations: Citation[] = [];
  source.split("\n").forEach((text, index) => {
    if (!text.includes("F-")) return;
    const line = index + 1;
    for (const match of text.matchAll(TOKEN)) {
      const token = match[0];
      if (PLACEHOLDER.test(token)) continue;
      if (!STRICT_ID.test(token)) {
        analysis.problems.push({ code: "id-mal-formado", file, line, message: `«${token}» no es un identificador válido (RF-<MOD>-nn, con dos o tres cifras)` });
        continue;
      }
      citations.push({ id: token, line, expanded: false });
      if (!markdown) continue;
      const base = token.slice(0, token.lastIndexOf("-"));
      const number = token.slice(token.lastIndexOf("-") + 1);
      const rest = text.slice(match.index + token.length);
      for (const short of LIST_TAIL.exec(rest)?.[0].match(/\d{2,3}[a-z]?/g) ?? []) citations.push({ id: `${base}-${short}`, line, expanded: true });
      const range = RANGE_TAIL.exec(rest);
      if (range && /^\d+$/.test(number)) {
        const [from, to] = [Number(number), Number(range[1])];
        if (to > from && to - from < 60) {
          for (let n = from + 1; n <= to; n++) citations.push({ id: `${base}-${String(n).padStart(number.length, "0")}`, line, expanded: true });
        }
      }
    }
  });
  return citations;
}

// --- 3. Títulos de prueba --------------------------------------------------------------------

const GROUP_ROOTS = new Set(["describe", "suite", "xdescribe", "fdescribe"]);
const TEST_ROOTS = new Set(["it", "test", "specify", "xit", "xtest", "fit"]);
const SKIPPING = new Set(["skip", "todo", "fixme"]);

/** `it.each(tabla)("título")` → raíz `it`, miembros `["each"]`. */
function callee(expression: ts.Expression): { root: string; members: string[] } | null {
  if (ts.isIdentifier(expression)) return { root: expression.text, members: [] };
  if (ts.isCallExpression(expression)) return callee(expression.expression);
  if (ts.isPropertyAccessExpression(expression)) {
    const inner = callee(expression.expression);
    return inner && { root: inner.root, members: [...inner.members, expression.name.text] };
  }
  return null;
}

function titleOf(node: ts.CallExpression): string | null {
  const first = node.arguments[0];
  if (!first) return null;
  if (ts.isStringLiteralLike(first)) return first.text;
  if (ts.isTemplateExpression(first)) return [first.head.text, ...first.templateSpans.map((span) => span.literal.text)].join(" ");
  return null;
}

/**
 * Requisitos cubiertos por un fichero de pruebas: los que cita el título de un `it`/`test` no
 * omitido o el de un `describe` que lo contiene. Un comentario no cuenta; `it.skip`, `it.todo`
 * y `test.fixme` (o un `describe.skip` por encima) tampoco.
 */
function coveredBy(file: string, source: string): Array<{ id: string; line: number }> {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Array<{ id: string; line: number }> = [];
  const idsIn = (title: string) => [...title.matchAll(TOKEN)].map((match) => match[0]).filter((token) => STRICT_ID.test(token));

  const visit = (node: ts.Node, inherited: string[], skipped: boolean): void => {
    if (ts.isCallExpression(node)) {
      const target = callee(node.expression);
      const title = titleOf(node);
      if (target && title !== null) {
        const skips = skipped || target.root.startsWith("x") || target.members.some((member) => SKIPPING.has(member));
        const group = GROUP_ROOTS.has(target.root) || (target.root === "test" && target.members.includes("describe"));
        if (group) {
          const ids = [...inherited, ...idsIn(title)];
          ts.forEachChild(node, (child) => visit(child, ids, skips));
          return;
        }
        if (TEST_ROOTS.has(target.root) && !target.members.includes("step") && !skips) {
          const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          for (const id of new Set([...inherited, ...idsIn(title)])) found.push({ id, line });
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, inherited, skipped));
  };
  visit(tree, [], false);
  return found;
}

// --- 4. Propuestas de docs/cambios -----------------------------------------------------------

const CHANGES_DIR = "docs/cambios";
const CHANGE_NAME = /^(\d{4})-(\d{2})-(\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const CHANGE_SECTIONS = ["Por qué", "RF afectados", "Alcance", "Fuera de alcance", "Tareas", "Verificación"];
const CHANGE_STATES = ["propuesto", "aplicado"];
/** «Una página»: por encima de este número de palabras la propuesta se rechaza. */
const CHANGE_MAX_WORDS = 800;
/** En «RF afectados» se cita, no se copia: una línea más larga que esto es texto del requisito. */
const CHANGE_MAX_RF_LINE = 200;

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

function checkChange(file: string, source: string, analysis: Analysis): void {
  const problem = (code: string, line: number, message: string) => analysis.problems.push({ code, file, line, message });
  const name = basename(file);
  const template = name === "PLANTILLA.md";
  const lines = source.split("\n");

  if (!template) {
    const match = CHANGE_NAME.exec(name);
    const date = match && new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`);
    if (!match || !date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== `${match[1]}-${match[2]}-${match[3]}`) {
      problem("cambio-nombre", 1, "el fichero debe llamarse <AAAA-MM-DD>-<slug>.md, con una fecha real y el slug en kebab-case sin tildes");
    }
  }
  if (!lines[0]?.startsWith("# ")) problem("cambio-titulo", 1, "la primera línea debe ser el título («# …»)");

  const stateLine = lines.findIndex((text) => text.startsWith("- **Estado:**"));
  const state = stateLine >= 0 ? (/^- \*\*Estado:\*\* (\S+)/.exec(lines[stateLine] ?? "")?.[1] ?? "") : "";
  if (!CHANGE_STATES.includes(state)) {
    problem("cambio-estado", Math.max(stateLine, 0) + 1, `falta la línea «- **Estado:** …» con uno de: ${CHANGE_STATES.join(", ")}`);
  }

  // Secciones obligatorias, en orden y con contenido.
  const sections = new Map<string, { line: number; body: string[] }>();
  let current: { line: number; body: string[] } | null = null;
  let order: string[] = [];
  lines.forEach((text, index) => {
    const heading = /^## (.+?)\s*$/.exec(text);
    if (heading?.[1]) {
      current = { line: index + 1, body: [] };
      sections.set(heading[1], current);
      order.push(heading[1]);
    } else current?.body.push(text);
  });
  order = order.filter((title) => CHANGE_SECTIONS.includes(title));
  for (const title of CHANGE_SECTIONS) {
    const section = sections.get(title);
    if (!section) problem("cambio-seccion", 1, `falta la sección «## ${title}»`);
    else if (!section.body.some((text) => text.trim() !== "" && !text.trim().startsWith("<!--"))) problem("cambio-seccion", section.line, `la sección «## ${title}» está vacía`);
  }
  if (order.length === CHANGE_SECTIONS.length && order.some((title, index) => title !== CHANGE_SECTIONS[index])) {
    problem("cambio-seccion", sections.get(order[0] ?? "")?.line ?? 1, `las secciones deben ir en este orden: ${CHANGE_SECTIONS.join(", ")}`);
  }
  if (template) return;

  const affected = sections.get("RF afectados");
  if (affected) {
    const body = affected.body.join("\n");
    if (![...body.matchAll(TOKEN)].some((match) => STRICT_ID.test(match[0])) && !/\bninguno\b/i.test(body)) {
      problem("cambio-sin-rf", affected.line, "«RF afectados» debe citar al menos un requisito, o decir «Ninguno» y por qué");
    }
    affected.body.forEach((text, index) => {
      if (text.length > CHANGE_MAX_RF_LINE) problem("cambio-rf-copiado", affected.line + index + 1, `línea de ${text.length} caracteres: los requisitos se citan por su identificador, no se copia su texto`);
    });
  }
  const tasks = sections.get("Tareas");
  if (tasks && !tasks.body.some((text) => /^\s*- \[[ xX]\] /.test(text))) problem("cambio-sin-tareas", tasks.line, "«Tareas» debe ser una lista de casillas («- [ ] …»)");

  if (state === "aplicado") {
    lines.forEach((text, index) => {
      if (/^\s*- \[ \] /.test(text)) problem("cambio-aplicado-con-pendientes", index + 1, "una propuesta aplicada no puede tener casillas sin marcar (tareas o preguntas bloqueantes)");
    });
  }
  const words = wordCount(source);
  if (words > CHANGE_MAX_WORDS) problem("cambio-largo", 1, `${words} palabras: una propuesta ocupa una página (máximo ${CHANGE_MAX_WORDS}); el detalle va en docs/spec o en un registro de decisión`);
  if (state === "propuesto") analysis.proposals.proposed++;
  if (state === "aplicado") analysis.proposals.applied++;
}

// --- Análisis completo -----------------------------------------------------------------------

export function analyze(root: string): Analysis {
  const analysis: Analysis = { requirements: new Map(), covered: new Map(), proposals: { proposed: 0, applied: 0 }, filesScanned: 0, problems: [] };
  const files = walk(root)
    .map((path) => ({ path, rel: relative(root, path).split(sep).join("/") }))
    .filter((file) => file.rel !== SELF);
  const read = (path: string) => readFileSync(path, "utf8");

  const specs = files.filter((file) => /^docs\/spec\/[^/]+\.md$/.test(file.rel)).sort((a, b) => a.rel.localeCompare(b.rel));
  for (const spec of specs) readDefinitions(spec.rel, read(spec.path), analysis);

  // Un prefijo, un documento: el informe por módulo depende de ello.
  const owners = new Map<string, Requirement>();
  for (const requirement of analysis.requirements.values()) {
    const prefix = requirement.prefix.replace(/^RNF/, "RF");
    const owner = owners.get(prefix);
    if (!owner) owners.set(prefix, requirement);
    else if (owner.file !== requirement.file) {
      analysis.problems.push({ code: "prefijo-repartido", file: requirement.file, line: requirement.line, message: `${requirement.id}: el prefijo ${prefix} ya pertenece a ${owner.file}` });
    }
  }

  for (const file of files) {
    analysis.filesScanned++;
    const source = read(file.path);
    const isTest = IS_TEST.test(file.rel);
    const allowed = HISTORICAL_EXCEPTIONS[file.rel] ?? [];
    for (const citation of readCitations(file.rel, source, analysis)) {
      if (analysis.requirements.has(citation.id) || allowed.includes(citation.id)) continue;
      analysis.problems.push({
        code: "cita-inexistente",
        file: file.rel,
        line: citation.line,
        message: `cita ${citation.id}, que no existe en docs/spec${citation.expanded ? " (expandido de una lista o un rango abreviados)" : ""}`,
      });
    }
    if (isTest && source.includes("F-")) {
      for (const { id, line } of coveredBy(file.rel, source)) {
        const requirement = analysis.requirements.get(id);
        if (!requirement) continue; // ya señalado como cita inexistente
        if (requirement.retired) {
          analysis.problems.push({ code: "prueba-de-retirado", file: file.rel, line, message: `la prueba cita ${id}, que está retirado` });
          continue;
        }
        const tests = analysis.covered.get(id) ?? [];
        tests.push(`${file.rel}:${line}`);
        analysis.covered.set(id, tests);
      }
    }
    if (file.rel.startsWith(`${CHANGES_DIR}/`) && file.rel.endsWith(".md") && file.rel !== `${CHANGES_DIR}/README.md`) {
      if (file.rel.slice(CHANGES_DIR.length + 1).includes("/")) {
        analysis.problems.push({ code: "cambio-nombre", file: file.rel, line: 1, message: "las propuestas son ficheros sueltos de docs/cambios, sin subcarpetas" });
      } else checkChange(file.rel, source, analysis);
    }
  }
  return analysis;
}

// --- Autoprueba ------------------------------------------------------------------------------

/** Cada error que la comprobación sabe dar, con el fichero de `spec-fixtures/errores` que lo provoca. */
const EXPECTED_ERRORS = [
  "id-duplicado docs/spec/01-demo.md",
  "id-mal-formado docs/spec/01-demo.md",
  "sin-prioridad docs/spec/01-demo.md",
  "vineta-fuera-de-futuro docs/spec/01-demo.md",
  "prefijo-repartido docs/spec/02-otro.md",
  "cita-inexistente apps/demo/src/demo.test.ts",
  "cita-inexistente apps/demo/src/demo.ts",
  "cita-inexistente docs/guia.md",
  "cita-inexistente docs/cambios/2026-01-15-cita-rota.md",
  "id-mal-formado apps/demo/src/demo.ts",
  "prueba-de-retirado apps/demo/src/demo.test.ts",
  "cambio-nombre docs/cambios/sin-fecha.md",
  "cambio-nombre docs/cambios/2026-02-30-fecha-imposible.md",
  "cambio-titulo docs/cambios/2026-01-16-mal-formada.md",
  "cambio-estado docs/cambios/2026-01-16-mal-formada.md",
  "cambio-seccion docs/cambios/2026-01-16-mal-formada.md",
  "cambio-sin-rf docs/cambios/2026-01-16-mal-formada.md",
  "cambio-sin-tareas docs/cambios/2026-01-16-mal-formada.md",
  "cambio-rf-copiado docs/cambios/2026-01-17-aplicada-a-medias.md",
  "cambio-aplicado-con-pendientes docs/cambios/2026-01-17-aplicada-a-medias.md",
  "cambio-largo docs/cambios/2026-01-18-demasiado-larga.md",
];

function selfTest(fixtures: string): string[] {
  const failures: string[] = [];

  const valid = analyze(join(fixtures, "valido"));
  for (const problem of valid.problems) failures.push(`valido: error inesperado ${problem.code} en ${problem.file}:${problem.line}`);
  const summary = [...valid.requirements.values()].map((r) => `${r.id}:${r.retired ? "retirado" : (r.priority ?? "-")}`).join(" ");
  const expectedSummary = "RF-DEM-01:MVP RF-DEM-02:v1 RF-DEM-02b:MVP RF-DEM-03:futuro RF-DEM-04:retirado RNF-DEM-01:- RNF-DEM-02:- RF-DEM-10:MVP RF-DEM-11:v1 RF-DEM-12:MVP RF-DEM-20:futuro RF-DEM-21:futuro RF-DEM-30:futuro";
  if (summary !== expectedSummary) failures.push(`valido: definiciones leídas «${summary}», se esperaba «${expectedSummary}»`);
  // RF-DEM-01 (título de `it`), RF-DEM-02 (título de `describe`), RF-DEM-10 (Playwright) y
  // RNF-DEM-01; NO los de `it.skip`, `it.todo`, `describe.skip` ni los de un comentario.
  const covered = [...valid.covered.keys()].sort().join(" ");
  if (covered !== "RF-DEM-01 RF-DEM-02 RF-DEM-10 RNF-DEM-01") failures.push(`valido: requisitos con prueba «${covered}»`);
  if (valid.proposals.proposed !== 1 || valid.proposals.applied !== 1) failures.push("valido: se esperaban una propuesta en curso y una aplicada");

  const fired = new Set(analyze(join(fixtures, "errores")).problems.map((problem) => `${problem.code} ${problem.file}`));
  for (const expected of EXPECTED_ERRORS) if (!fired.has(expected)) failures.push(`errores: no se detecta «${expected}»`);
  for (const actual of fired) if (!EXPECTED_ERRORS.includes(actual)) failures.push(`errores: error no previsto «${actual}»`);
  return failures;
}

// --- Informe ---------------------------------------------------------------------------------

function report(analysis: Analysis, detail: boolean): string {
  const active = [...analysis.requirements.values()].filter((requirement) => !requirement.retired);
  const functional = active.filter((requirement) => requirement.kind === "RF");
  const count = (list: Requirement[]) => `${list.filter((requirement) => analysis.covered.has(requirement.id)).length}/${list.length}`;
  const modules = [...new Set(functional.map((requirement) => requirement.prefix))];
  const row = (label: string, list: Requirement[]) =>
    [label.padEnd(26), ...PRIORITIES.map((priority) => count(list.filter((r) => r.priority === priority)).padStart(8)), count(list).padStart(8)].join("");

  const lines = [
    `Requisitos de docs/spec con al menos una prueba que los cita (con prueba/total):`,
    ["módulo".padEnd(26), ...PRIORITIES.map((priority) => priority.padStart(8)), "total".padStart(8)].join(""),
    ...modules.map((prefix) => {
      const list = functional.filter((requirement) => requirement.prefix === prefix);
      return row(`${prefix.slice(3)} (${basename(list[0]?.file ?? "", ".md")})`, list);
    }),
    row("Total RF", functional),
    `No funcionales (RNF): ${count(active.filter((requirement) => requirement.kind === "RNF"))}`,
    `Retirados: ${analysis.requirements.size - active.length} · Propuestas en docs/cambios: ${analysis.proposals.proposed} en curso, ${analysis.proposals.applied} aplicadas · ${analysis.filesScanned} ficheros leídos`,
  ];
  if (detail) {
    for (const [id, tests] of [...analysis.covered].sort(([a], [b]) => a.localeCompare(b))) lines.push(`${id}: ${tests.join(", ")}`);
  }
  return lines.join("\n");
}

// --- Entrada ---------------------------------------------------------------------------------

function main(): void {
  const started = performance.now();
  const root = fileURLToPath(new URL("../", import.meta.url));
  const fixtures = fileURLToPath(new URL("./spec-fixtures/", import.meta.url));

  const failures = existsSync(fixtures) ? selfTest(fixtures) : ["no existe scripts/spec-fixtures"];
  if (failures.length > 0) {
    console.error(`check-spec: la comprobación no supera sus propios casos de prueba (scripts/spec-fixtures):\n${failures.map((failure) => `  ${failure}`).join("\n")}`);
    process.exit(1);
  }

  const analysis = analyze(root);
  for (const problem of analysis.problems) console.error(`${problem.file}:${problem.line}: [${problem.code}] ${problem.message}`);
  if (analysis.problems.length > 0) {
    console.error(
      `\nspec:check: ${analysis.problems.length} error(es). Formatos de requisito y de cita: docs/arquitectura/04-convenciones.md, apartado 10; propuestas: docs/cambios/README.md.`,
    );
    process.exit(1);
  }
  console.log(report(analysis, process.argv.includes("--detalle")));
  console.log(`Especificación: sin errores (${EXPECTED_ERRORS.length} casos de error detectados en la autoprueba; ${Math.round(performance.now() - started)} ms)`);
}

main();
