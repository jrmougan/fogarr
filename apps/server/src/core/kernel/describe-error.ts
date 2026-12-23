/**
 * Lo que se registra de un error inesperado: lo suficiente para encontrar la línea que ha fallado y
 * nada que pueda llevar datos de una persona. Se ELIGE qué sale (tipo, código, columnas, rutas de
 * validación, posiciones de la traza); nunca se vuelca el error: `detail` y `where` de PostgreSQL
 * traen los valores de la fila, un `ValidationError` trae el objeto entero y muchos errores llevan
 * la petición o la respuesta colgando.
 */
export interface ErrorReport {
  type: string;
  message: string;
  code?: string;
  /** De PostgreSQL: solo nombres del esquema, nunca valores. */
  db?: Record<string, string>;
  /** De una validación: dónde y qué clase de fallo, nunca el valor. */
  issues?: string[];
  stack?: string[];
  cause?: ErrorReport;
}

const MAX_MESSAGE = 300;
const MAX_FRAMES = 20;
const MAX_ISSUES = 10;
const MAX_CAUSES = 4;
const HIDDEN = "[…]";

const NAME = /^[A-Za-z_$][\w$]{0,79}$/;
const CODE = /^[A-Z][A-Z0-9_]{1,49}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
/**
 * Una posición de V8: `at función (fichero:línea:columna)`, `at async fichero:…` o `at async Promise.all (index 0)`.
 * Exigir la forma descarta las líneas del mensaje.
 */
const FRAME = /^\s+at (?:async Promise\.\w{1,20} \(index \d+\)|(?:[^"'`]{1,200} \(|async )?(?:file:\/\/|node:|\/|[A-Za-z]:\\|<anonymous>)[^"'`\s]*(?::\d+){0,2}\)?)$/;

/**
 * El mensaje sin lo que se interpola en él: todo desde la primera comilla (dónde se cierra no es
 * fiable: el dato puede llevar las suyas), lo que sigue a «: » o a «=», direcciones, correos, secretos y toda cifra.
 */
export function sanitizeMessage(message: string): string {
  return (message.split(/[\r\n\u2028\u2029]/, 1)[0] ?? "")
    .slice(0, 2_000)
    .replace(/(?:["`«»“”‘]|(?<!\p{L})['’]|['’](?!\p{L})).*$/u, HIDDEN)
    .replace(/:\s.*$/, `: ${HIDDEN}`)
    .replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/gi, HIDDEN)
    .replace(/=.*$/, `=${HIDDEN}`)
    .replace(/\S+@\S+/g, HIDDEN)
    .replace(/\bfg[a-z]_\S+/g, HIDDEN)
    .replace(/[\w+/=-]{24,}/g, HIDDEN)
    .replace(/\d[\d.,\s]*(?<=\d)/g, "#")
    .slice(0, MAX_MESSAGE);
}

const matching = (value: unknown, pattern: RegExp): string | undefined => (typeof value === "string" && pattern.test(value) ? value : undefined);

function typeOf(error: Error): string {
  const own = matching(error.name, NAME);
  if (own && own.toLowerCase() !== "error") return own;
  // `pg` llama `error` a los suyos; la clase dice más.
  return matching(error.constructor?.name, NAME) ?? "Error";
}

/** Las últimas líneas seguidas con forma de posición: lo de encima es el mensaje, que no se copia. */
function framesOf(stack: unknown, message: string): string[] {
  if (typeof stack !== "string") return [];
  // El mensaje puede tener varias líneas, y alguna, forma de posición: se quita antes si está tal cual.
  const at = message === "" ? -1 : stack.indexOf(message);
  const lines = (at === -1 ? stack : stack.slice(at + message.length)).split("\n");
  let first = lines.length;
  while (first > 0 && FRAME.test(lines[first - 1] ?? "")) first -= 1;
  return lines.slice(first, first + MAX_FRAMES).map((line) => line.trim());
}

function issuesOf(issues: unknown): string[] {
  if (!Array.isArray(issues)) return [];
  return issues.slice(0, MAX_ISSUES).map((issue: { path?: unknown; code?: unknown } | null) => {
    const path = Array.isArray(issue?.path) ? issue.path : [];
    // Un segmento puede ser la clave de un registro, que la escribe una persona: solo nombres de campo.
    const segments = path.map((part: unknown) => {
      const key = typeof part === "object" && part !== null && "key" in part ? part.key : part;
      return typeof key === "number" ? "#" : (matching(key, /^[a-z][A-Za-z]{0,39}$/) ?? HIDDEN);
    });
    return `${segments.join(".") || "(raíz)"} ${matching(issue?.code, /^[a-z_]{1,40}$/) ?? "invalid"}`;
  });
}

const described = new WeakSet<object>();

export function describeError(error: unknown, depth = 0): ErrorReport {
  if (typeof error === "object" && error !== null && described.has(error)) return error as ErrorReport;
  const report: ErrorReport = { type: `(${error === null ? "null" : typeof error})`, message: "" };
  described.add(report);
  if (!(error instanceof Error)) return report;

  const source = error as Error & Record<string, unknown>;
  report.type = typeOf(error);
  report.message = sanitizeMessage(String(error.message));
  const isDatabase = typeof source["severity"] === "string" && matching(source["code"], SQLSTATE) !== undefined;
  const code = matching(source["code"], isDatabase ? SQLSTATE : CODE);
  if (code) report.code = code;
  if (isDatabase) {
    const names = ["schema", "table", "column", "constraint", "routine"].flatMap((key) => {
      const value = matching(source[key], NAME);
      return value ? [[key, value] as const] : [];
    });
    if (names.length > 0) report.db = Object.fromEntries(names);
  }
  const issues = issuesOf(source["issues"]);
  if (issues.length > 0) report.issues = issues;
  const stack = framesOf(error.stack, String(error.message));
  if (stack.length > 0) report.stack = stack;
  if (error.cause !== undefined && error.cause !== null && depth < MAX_CAUSES) report.cause = describeError(error.cause, depth + 1);
  return report;
}
