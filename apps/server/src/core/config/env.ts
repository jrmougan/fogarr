import { hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { z } from "zod";
import { DEFAULT_LOCALE, LOCALES } from "@fogarr/core/i18n";
import { MODULE_IDS, type ModuleId } from "@fogarr/core/kernel";

/**
 * Configuración por variables de entorno, validada con zod
 * (03-tenancy-y-seguridad.md, apartado 6). Si falta algo obligatorio o es inseguro,
 * el proceso no arranca y explica por qué.
 *
 * La validación es PEREZOSA (`getEnv()`), no al importar: nada se ejecuta al importar un
 * módulo, y las pruebas unitarias no necesitan ni base de datos ni secretos. `src/main.ts`
 * la llama al arrancar: sin un entorno válido el proceso no sirve ni una petición.
 *
 * Los secretos admiten la variante `<NOMBRE>_FILE` (secretos de Docker): la variable apunta
 * a un fichero cuyo contenido es el valor.
 *
 * Todo mensaje va en español, nombra la variable y dice qué valor vale: los que no son propios
 * de una variable los pone `spanishIssue`. Nunca llevan el valor recibido, que puede ser un secreto.
 */
const EXAMPLE_SECRETS = new Set(["", "change-me", "changeme", "cambia-esto", "secret", "password", "example"]);

function isExampleSecret(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return EXAMPLE_SECRETS.has(normalized) || normalized.startsWith("cambia") || normalized.startsWith("change");
}

/**
 * Qué le pasa a `DATABASE_URL`, o `null`. Con Compose, `POSTGRES_PASSWORD` va dentro de la URL tal
 * cual: un `/`, un `#` o un `?` la parte por la contraseña y a veces lo que queda SIGUE siendo una
 * URL (`postgresql://fogarr:12/x@db:5432/fogarr` apunta al anfitrión `fogarr`), así que también se
 * mira si el «@anfitrión/» ha quedado detrás.
 */
function databaseUrlProblem(value: string): string | null {
  if (!/^postgres(ql)?:\/\//.test(value)) return "debe empezar por postgresql:// (postgresql://usuario:contraseña@host:5432/bd)";
  let password: string | null = null;
  try {
    // `pg` admite una URL con usuario y sin anfitrión (socket); `URL`, no.
    const url = new URL(value.replace("@/", "@localhost/"));
    const split = /^[^:]+:\/\/[^/?#]*[/?#].*@[^/?#@]+\//.test(value);
    if (!split) password = decodeURIComponent(url.password);
  } catch {
    // No es una URL, o la contraseña lleva un `%` que no codifica nada.
  }
  if (password === null) {
    return (
      "no se puede leer como URL. La causa habitual es una POSTGRES_PASSWORD con caracteres que no valen en una URL " +
      "(/, #, ?, %…): pon una de solo letras y cifras, p. ej. la que da `openssl rand -hex 24`"
    );
  }
  if (password !== "" && isExampleSecret(password)) {
    return "la contraseña de PostgreSQL es un valor de ejemplo: cambia POSTGRES_PASSWORD (openssl rand -hex 24)";
  }
  return null;
}

/** Anfitrión de ejemplo de `.env.example`: una instancia no puede quedarse con él. */
const EXAMPLE_HOSTS = new Set(["casa.ejemplo.org"]);

const PUBLIC_URL_HINT = "la URL pública del servidor, p. ej. https://fogarr.midominio.org";

/**
 * Qué le pasa a `FOGARR_URL`, o `null`. Solo un origen: la web, la API y las cookies cuelgan de la
 * raíz, así que fogarr no se puede publicar bajo una ruta (`https://casa.org/fogarr`).
 */
function publicUrlProblem(value: string): string | null {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return `debe ser ${PUBLIC_URL_HINT}; empieza por https:// o http://`;
  const url = new URL(value);
  if (url.username || url.password) return "no puede llevar usuario ni contraseña: pon solo la dirección, p. ej. https://fogarr.midominio.org";
  if (!/^\/+$/.test(url.pathname) || /[?#]/.test(value)) {
    return "no puede llevar ruta, consulta ni fragmento: fogarr solo funciona en la raíz de un dominio o subdominio, p. ej. https://fogarr.midominio.org";
  }
  if (EXAMPLE_HOSTS.has(url.hostname.toLowerCase())) {
    return "es la dirección de ejemplo: pon la URL con la que el navegador y la aplicación abrirán ESTE servidor";
  }
  return null;
}

/** Zona horaria IANA (`Europe/Madrid`); `Intl` admite además desplazamientos (`+01:00`), que no lo son. */
function isIanaTimeZone(value: string): boolean {
  if (/^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Comprobación con UN mensaje: el primero que se incumple. */
const problemCheck = (problemOf: (value: string) => string | null) => (value: string, ctx: z.RefinementCtx) => {
  const message = problemOf(value);
  if (message !== null) ctx.addIssue({ code: "custom", message });
};

/** Número entero de un intervalo, con el mismo mensaje sea cual sea el fallo. */
const integer = (min: number, max: number | null, unit = "un número entero") => {
  const message = max === null ? `debe ser ${unit}, ${min} o mayor` : `debe ser ${unit} entre ${min} y ${max}`;
  return z.coerce.number({ error: message }).int({ message }).min(min, { message }).max(max ?? Number.MAX_SAFE_INTEGER, { message });
};

/**
 * Mensajes en español de lo que una variable no explica por su cuenta. Es el mapa de errores de
 * `loadEnv`: una variable nueva no puede volver a responder en inglés.
 */
const spanishIssue: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case "invalid_value":
      return `debe ser uno de estos valores: ${issue.values.map(String).join(", ")}`;
    case "invalid_type":
      return issue.input === undefined ? "falta" : "no tiene el formato esperado";
    case "too_small":
      if (issue.origin === "string" && issue.minimum === 1) return "no puede estar vacía";
      return issue.origin === "string" ? `debe tener ${issue.minimum} caracteres como mínimo` : `debe ser ${issue.minimum} o mayor`;
    case "too_big":
      return issue.origin === "string" ? `debe tener ${issue.maximum} caracteres como máximo` : `debe ser ${issue.maximum} o menor`;
    default:
      return "no es un valor válido";
  }
};

/**
 * Cadena obligatoria con mensaje propio cuando falta: sin esto zod responde en inglés
 * («Invalid input: expected string, received undefined»).
 */
const required = (hint: string) =>
  z.string({ error: (issue) => (issue.input === undefined ? `falta: ${hint}` : `debe ser un texto: ${hint}`) });

/** Variables que admiten `<NOMBRE>_FILE`. */
export const FILE_VARIABLES = ["FOGARR_SECRET", "DATABASE_URL", "FOGARR_GEMINI_API_KEY", "FOGARR_OPENROUTER_API_KEY", "FOGARR_OCR_API_KEY", "FOGARR_OIDC_CLIENT_SECRET", "FOGARR_SETUP_TOKEN", "FOGARR_SMTP_URL", "FOGARR_HERMES_SECRET"] as const;

type Source = Record<string, string | undefined>;

interface FileVariables {
  values: Source;
  problems: string[];
  /** Variables cuyo valor no se conoce por culpa de su `_FILE`: no se dice además que faltan. */
  failed: Set<string>;
}

function readFileVariables(source: Source, readFile: (path: string) => string = (path) => readFileSync(path, "utf8")): FileVariables {
  const values = { ...source };
  const problems: string[] = [];
  const failed = new Set<string>();
  for (const name of FILE_VARIABLES) {
    const path = source[`${name}_FILE`];
    if (!path) continue;
    if (source[name]) {
      problems.push(`${name}: define ${name} o ${name}_FILE, no las dos`);
      failed.add(name);
      continue;
    }
    try {
      values[name] = readFile(path).replace(/\r?\n$/, "");
    } catch {
      problems.push(`${name}_FILE: no se puede leer el fichero ${path}`);
      failed.add(name);
    }
  }
  return { values, problems, failed };
}

/**
 * Resuelve las variantes `<NOMBRE>_FILE`: devuelve una copia del entorno con el contenido
 * del fichero (sin el salto de línea final) en `<NOMBRE>`. Definir las dos a la vez, o
 * apuntar a un fichero ilegible, es un error de configuración.
 */
export function expandFileVariables(source: Source, readFile?: (path: string) => string): Source {
  const { values, problems } = readFileVariables(source, readFile);
  if (problems.length > 0) throw new EnvError(problems);
  return values;
}

/** URL de la base de datos del proceso (`DATABASE_URL` o `DATABASE_URL_FILE`), sin validar el resto. */
export function getDatabaseUrl(source: Record<string, string | undefined> = process.env): string | undefined {
  return expandFileVariables(source)["DATABASE_URL"];
}

/**
 * Carpeta de datos del proceso (`FOGARR_DATA_DIR`, por defecto `/data`), sin validar el resto
 * del entorno. La usa la CLI (`fogarr import-killbill`) para guardar adjuntos en el mismo
 * almacén que el servidor sin exigir `FOGARR_URL` ni `FOGARR_SECRET`.
 */
export function getDataDir(source: Record<string, string | undefined> = process.env): string {
  const value = source["FOGARR_DATA_DIR"]?.trim();
  return value ? value : "/data";
}

/** Cinco campos de cron (minuto, hora, día, mes, día de la semana), solo con números, `*`, `,`, `-` y `/`. */
const CRON_PATTERN = /^([0-9*,/-]+)( [0-9*,/-]+){4}$/;

/** ¿Es una expresión cron de cinco campos? Comprobación de FORMA; los rangos los valida la cola al programarla. */
export function isCronExpression(value: string): boolean {
  return CRON_PATTERN.test(value.trim());
}

/** ¿Vale como URL base de `openai-compatible`? http(s), sin credenciales, consulta ni fragmento. */
export function isOcrBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "" && url.search === "" && url.hash === "";
  } catch {
    return false;
  }
}

const flag = (defaultValue: boolean) =>
  z
    .enum(["true", "false"])
    .default(defaultValue ? "true" : "false")
    .transform((value) => value === "true");

const moduleList = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  )
  .refine((items) => items.every((item) => (MODULE_IDS as readonly string[]).includes(item)), {
    message: `debe ser una lista separada por comas de: ${MODULE_IDS.join(", ")}`,
  })
  .transform((items) => items as ModuleId[]);

/** Proveedores de OCR admitidos en `FOGARR_OCR_PROVIDER` (docs/spec/02-gastos.md, RF-GAS-22). */
export const OCR_PROVIDERS = ["gemini", "openrouter", "openai-compatible"] as const;
export type OcrProviderName = (typeof OCR_PROVIDERS)[number];

/** Lista ordenada de proveedores de OCR. `none` (o vacío) = desactivado; no se combina con otros. */
const ocrProviderList = z
  .string()
  .default("none")
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  )
  .refine((items) => items.every((item) => item === "none" || (OCR_PROVIDERS as readonly string[]).includes(item)), {
    message: `debe ser \`none\` o una lista separada por comas de: ${OCR_PROVIDERS.join(", ")}`,
  })
  .refine((items) => !items.includes("none") || items.length === 1, { message: "`none` no se combina con otros proveedores" })
  .refine((items) => new Set(items).size === items.length, { message: "no repitas un proveedor" })
  .transform((items) => items.filter((item) => item !== "none") as OcrProviderName[]);

/** Texto opcional: vacío o solo espacios cuenta como no definido. */
const optionalText = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === "" ? undefined : value.trim()));

/**
 * Nombre de modelo: letras, cifras y `. _ - / :`. Va en el cuerpo de la petición y, con
 * Gemini, en la ruta de la URL: no admite nada que pueda cambiar esa ruta.
 */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const modelName = (fallback?: string) =>
  optionalText
    .transform((value) => value ?? fallback)
    .refine((value) => value === undefined || (MODEL_PATTERN.test(value) && !value.includes("..")), {
      message: "nombre de modelo no válido (letras, cifras y . _ - / :)",
    });

const SMTP_URL_HINT = "debe tener la forma smtp://usuario:clave@servidor:587 o smtps://usuario:clave@servidor:465";

/**
 * Qué le pasa a `FOGARR_SMTP_URL`, o `null`. Sin ruta ni consulta: `nodemailer` leería de la consulta
 * opciones como la que deja de comprobar el certificado. Los mensajes nunca llevan el valor.
 */
function smtpUrlProblem(value: string): string | null {
  if (!/^smtps?:\/\//i.test(value) || !URL.canParse(value)) return SMTP_URL_HINT;
  const url = new URL(value);
  if (!url.hostname || !/^\/?$/.test(url.pathname) || /[?#]/.test(value)) {
    return `${SMTP_URL_HINT}, sin ruta ni opciones detrás. Si la clave lleva /, #, ? o @, escríbelos como %2F, %23, %3F o %40`;
  }
  if ((url.username === "") !== (url.password === "")) return "lleva usuario o clave, pero no los dos";
  try {
    if (/[\r\n\0]/.test(decodeURIComponent(url.username) + decodeURIComponent(url.password))) return "el usuario o la clave llevan caracteres no válidos";
  } catch {
    return "el usuario o la clave llevan un % que no codifica nada: escríbelo como %25";
  }
  return null;
}

/** `nombre <correo>` o solo el correo. */
const MAIL_FROM_PATTERN = /^(?:([^<>"\r\n]{1,80}?)\s*<([^<>\s]+)>|([^<>\s]+))$/;

/** Remitente de `FOGARR_MAIL_FROM`, o `null` si no se entiende. */
export function parseMailFrom(value: string): { name: string | null; address: string } | null {
  const match = MAIL_FROM_PATTERN.exec(value.trim());
  const address = match?.[2] ?? match?.[3];
  if (!address || !z.email().safeParse(address).success) return null;
  return { name: match?.[1]?.trim() || null, address };
}

/** `http(s)://anfitrión[:puerto]` y nada más: ni ruta, ni usuario, ni consulta. */
function isHermesUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.hostname !== "" && url.pathname === "/" && url.username === "" && url.password === "" && !/[?#]/.test(value);
}

/** Límite de uso `<n>/<ventana>`, con la ventana en s, m, h o d: `10/5m`, `100/24h`. */
const RATE_PATTERN = /^(\d{1,6})\/(\d{1,4})([smhd])$/;
const RATE_UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export interface RateSetting {
  limit: number;
  windowMs: number;
}

const rateSetting = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value) => value.trim())
    .refine((value) => RATE_PATTERN.test(value) && Number(RATE_PATTERN.exec(value)?.[1]) > 0 && Number(RATE_PATTERN.exec(value)?.[2]) > 0, {
      message: "debe tener la forma <número>/<ventana>, con la ventana en s, m, h o d (p. ej. `10/5m`)",
    })
    .transform((value): RateSetting => {
      const [, limit = "1", amount = "1", unit = "m"] = RATE_PATTERN.exec(value) ?? [];
      return { limit: Number(limit), windowMs: Number(amount) * RATE_UNIT_MS[unit as keyof typeof RATE_UNIT_MS] };
    });

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: integer(1, 65535).default(3000),
  // Queda como origen, sin barra final.
  FOGARR_URL: required(PUBLIC_URL_HINT)
    .trim()
    .superRefine(problemCheck(publicUrlProblem))
    .transform((value) => (URL.canParse(value) ? new URL(value).origin : value)),
  FOGARR_SECRET: required("un secreto aleatorio de al menos 32 caracteres (openssl rand -base64 48)")
    .min(32, { message: "mínimo 32 caracteres aleatorios (openssl rand -base64 48)" })
    .refine((value) => !isExampleSecret(value), {
      message: "es un valor de ejemplo: genera uno con `openssl rand -base64 48`",
    }),
  DATABASE_URL: required("la URL de PostgreSQL, postgresql://usuario:contraseña@host:5432/bd").superRefine(
    problemCheck(databaseUrlProblem),
  ),
  // Código que pide `/setup` (RF-NUC-03). SECRETO: es un `Secret` desde aquí.
  FOGARR_SETUP_TOKEN: optionalText
    .superRefine((value, ctx) => {
      if (value === undefined) return;
      if (value.length < 16 || value.length > 256) ctx.addIssue({ code: "custom", message: "debe tener entre 16 y 256 caracteres (openssl rand -hex 16)" });
      else if (isExampleSecret(value)) ctx.addIssue({ code: "custom", message: "es un valor de ejemplo: genera uno con `openssl rand -hex 16`" });
    })
    .transform((value) => (value === undefined ? undefined : new Secret(value))),
  FOGARR_INSTANCE_NAME: z.string().min(1).max(60).default("fogarr"),
  FOGARR_DATA_DIR: z.string().default("/data"),
  // Carpeta con la web compilada (`apps/web/dist`). Vacío = el servidor no sirve la web
  // (desarrollo: la sirve Vite). La imagen la fija a /app/public.
  FOGARR_WEB_DIR: z.string().default(""),
  FOGARR_DEFAULT_LOCALE: z.enum(LOCALES).default(DEFAULT_LOCALE),
  FOGARR_DEFAULT_TIMEZONE: z
    .string()
    .default("Europe/Madrid")
    .refine(isIanaTimeZone, { message: "debe ser una zona horaria IANA, p. ej. Europe/Madrid" }),
  FOGARR_DEFAULT_CURRENCY: z
    .string()
    .default("EUR")
    .refine((value) => /^[A-Z]{3}$/.test(value), { message: "debe ser el código de una moneda, tres letras mayúsculas, p. ej. EUR" }),
  FOGARR_REGISTRATION: z.enum(["invite", "open", "closed"]).default("invite"),
  FOGARR_MAX_MEMBERS: integer(1, 200).default(20),
  FOGARR_MAX_UPLOAD_MB: integer(1, 200).default(15),
  FOGARR_DISABLED_MODULES: moduleList,
  FOGARR_EPHEMERAL_ENABLED: flag(false),
  FOGARR_WORKER: z.enum(["inline", "off"]).default("inline"),
  FOGARR_TRUST_PROXY: flag(false),
  FOGARR_INSECURE_COOKIES: flag(false),
  // Lectura de tickets (docs/spec/02-gastos.md, RF-GAS-22). Los proveedores listados deben
  // tener su configuración completa: lo comprueba `loadEnv`. Las claves son SECRETOS: nunca
  // se registran ni salen en errores ni en `/api/v1/meta`.
  FOGARR_OCR_PROVIDER: ocrProviderList,
  FOGARR_GEMINI_API_KEY: optionalText,
  FOGARR_GEMINI_MODEL: modelName("gemini-flash-latest"),
  FOGARR_OPENROUTER_API_KEY: optionalText,
  FOGARR_OPENROUTER_MODEL: modelName("xiaomi/mimo-v2.6-flash"),
  // URL base del proveedor compatible con OpenAI. La pone el ADMINISTRADOR: ninguna petición
  // de usuario aporta una URL. Sin credenciales, consulta ni fragmento.
  FOGARR_OCR_BASE_URL: optionalText.refine((value) => value === undefined || isOcrBaseUrl(value), {
    message: "debe ser una URL http(s) sin usuario, contraseña, consulta ni fragmento (p. ej. http://ollama:11434/v1)",
  }),
  FOGARR_OCR_API_KEY: optionalText,
  FOGARR_OCR_MODEL: modelName(),
  FOGARR_OCR_IMAGE_FORMAT: optionalText.pipe(z.enum(["webp", "jpeg"], { error: "debe ser `webp` o `jpeg`" }).optional()),
  FOGARR_OCR_TIMEOUT_MS: integer(1000, 55_000, "un número de milisegundos").default(30_000),
  FOGARR_OCR_USER_LIMIT: rateSetting("10/5m"),
  FOGARR_OCR_HOUSEHOLD_LIMIT: rateSetting("100/24h"),
  FOGARR_DEVICE_PAIRING: z.enum(["on", "off"]).default("on"),
  FOGARR_PUSH: z.enum(["expo", "off"]).default("expo"),
  FOGARR_PUSH_CONTENT: z.enum(["generic", "full"]).default("generic"),
  // Correo opcional (RF-NUC-92). La URL lleva la clave: es un `Secret` desde aquí.
  FOGARR_SMTP_URL: optionalText
    .superRefine((value, ctx) => {
      if (value !== undefined) problemCheck(smtpUrlProblem)(value, ctx);
    })
    .transform((value) => (value === undefined ? undefined : new Secret(value))),
  FOGARR_SMTP_TLS: z.enum(["required", "off"]).default("required"),
  FOGARR_MAIL_FROM: optionalText.refine((value) => value === undefined || parseMailFrom(value) !== null, {
    message: "debe ser un correo o «nombre <correo>», p. ej. fogarr <fogarr@midominio.org>",
  }),
  // Avisos en Telegram a través de Hermes (RF-NUC-178): las dos, o ninguna (lo comprueba `loadEnv`).
  FOGARR_HERMES_URL: optionalText
    .refine((value) => value === undefined || isHermesUrl(value), { message: "debe ser la dirección de los webhooks de Hermes, sin ruta, p. ej. http://hermes.local:8644" })
    .transform((value) => value && new URL(value).origin),
  FOGARR_HERMES_SECRET: optionalText
    .refine((value) => value === undefined || value.length >= 32, { message: "debe tener al menos 32 caracteres (openssl rand -hex 32)" })
    .transform((value) => (value === undefined ? undefined : new Secret(value))),
  // SSO por OIDC (RF-NUC-16): las tres primeras, o ninguna (lo comprueba `loadEnv`).
  FOGARR_OIDC_ISSUER: optionalText,
  FOGARR_OIDC_CLIENT_ID: optionalText,
  FOGARR_OIDC_CLIENT_SECRET: optionalText,
  FOGARR_OIDC_AUTO_REGISTER: flag(false),
  // Copia programada de la base de datos: expresión cron de cinco campos, en la zona horaria
  // del proceso (`TZ`), u `off` para desactivarla. Y cuántas copias automáticas se conservan.
  FOGARR_BACKUP_CRON: z
    .string()
    .default("0 3 * * *")
    .transform((value) => value.trim())
    .refine((value) => value === "off" || isCronExpression(value), {
      message: "debe ser una expresión cron de cinco campos (p. ej. `0 3 * * *`) u `off`",
    }),
  FOGARR_BACKUP_KEEP: integer(1, 365).default(7),
  FOGARR_ACTIVITY_RETENTION_DAYS: integer(1, null).default(730),
  FOGARR_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Configuración no válida:\n- ${problems.join("\n- ")}`);
    this.name = "EnvError";
  }
}

/** Lo que ocupa el sitio de una variable obligatoria que está mal, para poder revisar el resto. */
const STAND_INS: Source = { FOGARR_URL: "http://fogarr.invalid", FOGARR_SECRET: "x".repeat(32), DATABASE_URL: "postgresql://fogarr.invalid/fogarr" };

/**
 * Valida un conjunto de variables. Función pura: la usan `getEnv()` y los tests. Junta TODOS los
 * problemas: con una variable mal, lo que depende de varias (OCR, SSO) se revisa igualmente.
 */
export function loadEnv(source: Source, readFile?: (path: string) => string): Env {
  const { values, problems, failed } = readFileVariables(source, readFile);
  // Un fichero vacío dejaría el asistente abierto a quien creía haberlo protegido.
  if (source["FOGARR_SETUP_TOKEN_FILE"] && !failed.has("FOGARR_SETUP_TOKEN") && !values["FOGARR_SETUP_TOKEN"]?.trim()) {
    problems.push("FOGARR_SETUP_TOKEN_FILE: el fichero está vacío; escribe en él el código de instalación (openssl rand -hex 16)");
  }
  let result = envSchema.safeParse(values, { error: spanishIssue });
  if (!result.success) {
    const invalid = new Set<string>();
    for (const issue of result.error.issues) {
      const name = String(issue.path[0] ?? "(entorno)");
      if (!failed.has(name)) problems.push(`${name}: ${issue.message}`);
      invalid.add(name);
    }
    for (const name of invalid) failed.add(name);
    const rest = { ...values };
    for (const name of failed) rest[name] = STAND_INS[name];
    result = envSchema.safeParse(rest, { error: spanishIssue });
  }
  // Better Auth la lee por su cuenta y la prefiere a `secret`: con ella, las cookies y los
  // secretos TOTP dejarían de depender de FOGARR_SECRET.
  if (source["BETTER_AUTH_SECRETS"]) problems.push("BETTER_AUTH_SECRETS: fogarr no la admite; quítala del entorno y usa FOGARR_SECRET");
  if (result.success) problems.push(...combinedProblems(result.data).filter((problem) => !failed.has(problem.split(":")[0] ?? "")));
  if (problems.length > 0 || !result.success) throw new EnvError([...new Set(problems)]);
  return result.data;
}

/** Lo que depende de más de una variable. */
function combinedProblems(env: Env): string[] {
  const cookies =
    env.NODE_ENV === "production" && env.FOGARR_INSECURE_COOKIES && env.FOGARR_URL.startsWith("https://")
      ? ["FOGARR_INSECURE_COOKIES: no tiene sentido con una FOGARR_URL https; quítala"]
      : [];
  return [...cookies, ...ocrConfigProblems(env), ...oidcConfigProblems(env), ...mailConfigProblems(env), ...hermesConfigProblems(env)];
}

type MailVariables = Pick<Env, "FOGARR_SMTP_URL" | "FOGARR_SMTP_TLS" | "FOGARR_MAIL_FROM">;

function mailConfigProblems(env: MailVariables): string[] {
  if (!env.FOGARR_SMTP_URL) return [];
  const problems = env.FOGARR_MAIL_FROM ? [] : ["FOGARR_MAIL_FROM: falta; con FOGARR_SMTP_URL hay que decir quién envía, p. ej. fogarr <fogarr@midominio.org>"];
  if (env.FOGARR_SMTP_TLS === "off" && /^smtps:/i.test(env.FOGARR_SMTP_URL.reveal())) {
    problems.push("FOGARR_SMTP_TLS: off no tiene sentido con smtps://, que siempre va cifrado; quítala o usa smtp://");
  }
  return problems;
}

/** Lo que el envío de correo necesita del entorno. */
export interface MailEnv {
  host: string;
  port: number;
  /** `implicit`: TLS desde el principio (`smtps://`). `starttls`: exigido antes de nada. `off`: sin cifrar, a propósito. */
  tls: "implicit" | "starttls" | "off";
  auth: { user: string; password: Secret } | null;
  from: { name: string | null; address: string };
}

/** `null`: sin `FOGARR_SMTP_URL` no hay correo. */
export function toMailEnv(env: MailVariables): MailEnv | null {
  const from = env.FOGARR_MAIL_FROM === undefined ? null : parseMailFrom(env.FOGARR_MAIL_FROM);
  if (!env.FOGARR_SMTP_URL || !from) return null;
  const url = new URL(env.FOGARR_SMTP_URL.reveal());
  const implicit = url.protocol.toLowerCase() === "smtps:";
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port ? Number(url.port) : implicit ? 465 : 587,
    tls: implicit ? "implicit" : env.FOGARR_SMTP_TLS === "off" ? "off" : "starttls",
    auth: url.username ? { user: decodeURIComponent(url.username), password: new Secret(decodeURIComponent(url.password)) } : null,
    from,
  };
}

type HermesVariables = Pick<Env, "FOGARR_HERMES_URL" | "FOGARR_HERMES_SECRET">;

function hermesConfigProblems(env: HermesVariables): string[] {
  if (env.FOGARR_HERMES_URL && !env.FOGARR_HERMES_SECRET) return ["FOGARR_HERMES_SECRET: falta; con FOGARR_HERMES_URL hay que fijar el secreto con el que se firman los avisos"];
  if (env.FOGARR_HERMES_SECRET && !env.FOGARR_HERMES_URL) return ["FOGARR_HERMES_URL: falta; FOGARR_HERMES_SECRET no sirve de nada sin ella"];
  return [];
}

/** A dónde y con qué firma salen los avisos en Telegram. */
export interface HermesEnv {
  /** Origen, sin barra final. */
  url: string;
  secret: Secret;
}

/** `null`: sin `FOGARR_HERMES_URL` no hay avisos en Telegram. */
export const toHermesEnv = (env: HermesVariables): HermesEnv | null =>
  env.FOGARR_HERMES_URL && env.FOGARR_HERMES_SECRET ? { url: env.FOGARR_HERMES_URL, secret: env.FOGARR_HERMES_SECRET } : null;

type OidcVariables = Pick<Env, "FOGARR_OIDC_ISSUER" | "FOGARR_OIDC_CLIENT_ID" | "FOGARR_OIDC_CLIENT_SECRET" | "FOGARR_OIDC_AUTO_REGISTER" | "FOGARR_INSECURE_COOKIES">;

/** SSO a medias es un error de arranque. Los mensajes nombran la variable, nunca su valor. */
function oidcConfigProblems(env: OidcVariables): string[] {
  const names = ["FOGARR_OIDC_ISSUER", "FOGARR_OIDC_CLIENT_ID", "FOGARR_OIDC_CLIENT_SECRET"] as const;
  const missing = names.filter((name) => !env[name]);
  if (missing.length === names.length) {
    return env.FOGARR_OIDC_AUTO_REGISTER ? ["FOGARR_OIDC_AUTO_REGISTER: no tiene sentido sin FOGARR_OIDC_ISSUER"] : [];
  }
  const problems = missing.map((name) => `${name}: falta; el SSO necesita ${names.join(", ")}`);
  if (env.FOGARR_OIDC_ISSUER) {
    const url = URL.canParse(env.FOGARR_OIDC_ISSUER) ? new URL(env.FOGARR_OIDC_ISSUER) : null;
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
      problems.push("FOGARR_OIDC_ISSUER: debe ser la URL del emisor, sin usuario, contraseña, consulta ni fragmento");
    } else if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname) && !env.FOGARR_INSECURE_COOKIES) {
      problems.push("FOGARR_OIDC_ISSUER: debe ser https:// (http:// solo en esta máquina o, en una red local, con FOGARR_INSECURE_COOKIES=true)");
    }
  }
  return problems;
}

type OcrVariables = Pick<
  Env,
  | "FOGARR_OCR_PROVIDER"
  | "FOGARR_GEMINI_API_KEY"
  | "FOGARR_GEMINI_MODEL"
  | "FOGARR_OPENROUTER_API_KEY"
  | "FOGARR_OPENROUTER_MODEL"
  | "FOGARR_OCR_BASE_URL"
  | "FOGARR_OCR_API_KEY"
  | "FOGARR_OCR_MODEL"
  | "FOGARR_OCR_IMAGE_FORMAT"
  | "FOGARR_OCR_TIMEOUT_MS"
  | "FOGARR_OCR_USER_LIMIT"
  | "FOGARR_OCR_HOUSEHOLD_LIMIT"
>;

/**
 * Un proveedor listado en `FOGARR_OCR_PROVIDER` sin su configuración es un error de arranque
 * (no un fallo en la primera lectura). Los mensajes nombran la variable, nunca su valor.
 */
function ocrConfigProblems(env: OcrVariables): string[] {
  const problems: string[] = [];
  for (const provider of env.FOGARR_OCR_PROVIDER) {
    if (provider === "gemini" && !env.FOGARR_GEMINI_API_KEY) problems.push("FOGARR_GEMINI_API_KEY: falta la clave del proveedor `gemini` de FOGARR_OCR_PROVIDER");
    if (provider === "openrouter" && !env.FOGARR_OPENROUTER_API_KEY) problems.push("FOGARR_OPENROUTER_API_KEY: falta la clave del proveedor `openrouter` de FOGARR_OCR_PROVIDER");
    if (provider === "openai-compatible") {
      if (!env.FOGARR_OCR_BASE_URL) problems.push("FOGARR_OCR_BASE_URL: falta la URL base del proveedor `openai-compatible` de FOGARR_OCR_PROVIDER");
      if (!env.FOGARR_OCR_MODEL) problems.push("FOGARR_OCR_MODEL: falta el modelo del proveedor `openai-compatible` de FOGARR_OCR_PROVIDER");
    }
  }
  return problems;
}

/**
 * Un secreto de configuración. Su valor solo sale con `reveal()`: convertirlo a texto o a
 * JSON (un registro, un mensaje de error, una respuesta) da `[secreto]`.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return "[secreto]";
  }

  toJSON(): string {
    return "[secreto]";
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return "[secreto]";
  }
}

export type OcrProviderSettings =
  | { id: "gemini"; apiKey: Secret; model: string }
  | { id: "openrouter"; apiKey: Secret; model: string }
  | { id: "openai-compatible"; baseUrl: string; apiKey: Secret | null; model: string };

/** Lo que la lectura de tickets necesita del entorno (docs/spec/02-gastos.md, apartado 5.4). */
export interface OcrEnv {
  /** Proveedores configurados, en el orden en que se prueban. Vacío = OCR desactivado. */
  providers: OcrProviderSettings[];
  /** Formato forzado para todos los proveedores, o `null` (según el proveedor). */
  imageFormat: "webp" | "jpeg" | null;
  /** Tiempo máximo de cada proveedor. */
  timeoutMs: number;
  userLimit: RateSetting;
  householdLimit: RateSetting;
}

export function toOcrEnv(env: OcrVariables): OcrEnv {
  const providers: OcrProviderSettings[] = [];
  for (const provider of env.FOGARR_OCR_PROVIDER) {
    if (provider === "gemini" && env.FOGARR_GEMINI_API_KEY && env.FOGARR_GEMINI_MODEL) {
      providers.push({ id: "gemini", apiKey: new Secret(env.FOGARR_GEMINI_API_KEY), model: env.FOGARR_GEMINI_MODEL });
    } else if (provider === "openrouter" && env.FOGARR_OPENROUTER_API_KEY && env.FOGARR_OPENROUTER_MODEL) {
      providers.push({ id: "openrouter", apiKey: new Secret(env.FOGARR_OPENROUTER_API_KEY), model: env.FOGARR_OPENROUTER_MODEL });
    } else if (provider === "openai-compatible" && env.FOGARR_OCR_BASE_URL && env.FOGARR_OCR_MODEL) {
      providers.push({
        id: "openai-compatible",
        baseUrl: env.FOGARR_OCR_BASE_URL.replace(/\/+$/, ""),
        apiKey: env.FOGARR_OCR_API_KEY ? new Secret(env.FOGARR_OCR_API_KEY) : null,
        model: env.FOGARR_OCR_MODEL,
      });
    }
  }
  return {
    providers,
    imageFormat: env.FOGARR_OCR_IMAGE_FORMAT ?? null,
    timeoutMs: env.FOGARR_OCR_TIMEOUT_MS,
    userLimit: env.FOGARR_OCR_USER_LIMIT,
    householdLimit: env.FOGARR_OCR_HOUSEHOLD_LIMIT,
  };
}

/** OCR desactivado: lo que vale mientras el arranque no entregue otra cosa. */
const OCR_DISABLED: OcrEnv = { providers: [], imageFormat: null, timeoutMs: 30_000, userLimit: { limit: 10, windowMs: 5 * 60_000 }, householdLimit: { limit: 100, windowMs: 24 * 3_600_000 } };
let ocrEnv: OcrEnv = OCR_DISABLED;

/** La llama `src/bootstrap.ts` una vez con el entorno validado. */
export function configureOcr(config: OcrEnv): void {
  ocrEnv = config;
}

/** Configuración de la lectura de tickets. Sin arranque (pruebas unitarias), desactivada. */
export function ocrConfig(): OcrEnv {
  return ocrEnv;
}

/** Margen sobre `FOGARR_MAX_UPLOAD_MB` para el resto de campos de una subida `multipart`. */
const REQUEST_MARGIN_BYTES = 1024 * 1024;

/**
 * Vista del entorno que usa el montaje HTTP (`src/app.ts`, `src/main.ts` y `@/core/http`),
 * con los nombres de 02-arquitectura-modular.md, apartado 2.1.
 */
export interface RuntimeEnv {
  port: number;
  /** Carpeta absoluta de los estáticos de la web, o `null` si el servidor no la sirve. */
  webDir: string | null;
  worker: "inline" | "off";
  /** Tamaño máximo del cuerpo de una petición a `/api/v1` (lo corta `bodyLimit`). */
  maxRequestBytes: number;
  /** `FOGARR_URL` es https: se envía HSTS. (El `Secure` de la cookie de sesión lo decide `AuthEnv.secureCookies`.) */
  isHttps: boolean;
  /** Origen de `FOGARR_URL` (esquema + anfitrión + puerto): el único admitido en la comprobación de `Origin`. */
  publicOrigin: string;
  trustProxy: boolean;
}

/** Lo que necesita la autenticación (`@/core/auth`) del entorno. */
export interface AuthEnv {
  /** `FOGARR_URL` sin barra final: `baseURL` de Better Auth. */
  publicUrl: string;
  publicOrigin: string;
  /** Clave derivada de `FOGARR_SECRET` para el propósito `auth` (nunca el secreto tal cual). */
  secret: string;
  /**
   * La cookie de sesión lleva `Secure` salvo con `FOGARR_INSECURE_COOKIES=true`
   * (03-tenancy-y-seguridad.md, apartado 5.1).
   */
  secureCookies: boolean;
  /** Clave propia del hash de los códigos de recuperación (RF-NUC-15). */
  recoveryCodeKey: string;
  /** Proveedor de SSO, o `null` si no está configurado (RF-NUC-16). */
  oidc: OidcEnv | null;
}

export interface OidcEnv {
  /** Tal como lo escribió quien administra: se compara EXACTO con el `issuer` del proveedor. */
  issuer: string;
  clientId: string;
  clientSecret: Secret;
  /** Crear la cuenta al entrar por primera vez: exige ADEMÁS `FOGARR_REGISTRATION=open` (RF-NUC-10). */
  autoRegister: boolean;
}

/** Aviso de arranque: el alta automática por SSO está pedida pero el registro no es abierto. */
export function oidcAutoRegisterWarning(env: Pick<Env, "FOGARR_OIDC_AUTO_REGISTER" | "FOGARR_REGISTRATION">): string | null {
  if (!env.FOGARR_OIDC_AUTO_REGISTER || env.FOGARR_REGISTRATION === "open") return null;
  return `FOGARR_OIDC_AUTO_REGISTER=true no tiene efecto con FOGARR_REGISTRATION=${env.FOGARR_REGISTRATION}: el alta automática por SSO exige FOGARR_REGISTRATION=open`;
}

/**
 * Clave separada por propósito, derivada de `FOGARR_SECRET` con HKDF-SHA256
 * (03-tenancy-y-seguridad.md, apartado 6): el secreto maestro nunca se usa directamente.
 */
export function deriveSecret(secret: string, purpose: "auth" | "guest" | "settings" | "pairing" | "recovery-codes" | "setup-code"): string {
  return Buffer.from(hkdfSync("sha256", secret, "fogarr", `fogarr:${purpose}`, 32)).toString("base64url");
}

export function toAuthEnv(env: Env): AuthEnv {
  const url = new URL(env.FOGARR_URL);
  return {
    publicUrl: env.FOGARR_URL.replace(/\/+$/, ""),
    publicOrigin: url.origin,
    secret: deriveSecret(env.FOGARR_SECRET, "auth"),
    secureCookies: !env.FOGARR_INSECURE_COOKIES,
    recoveryCodeKey: deriveSecret(env.FOGARR_SECRET, "recovery-codes"),
    oidc:
      env.FOGARR_OIDC_ISSUER && env.FOGARR_OIDC_CLIENT_ID && env.FOGARR_OIDC_CLIENT_SECRET
        ? {
            issuer: env.FOGARR_OIDC_ISSUER,
            clientId: env.FOGARR_OIDC_CLIENT_ID,
            clientSecret: new Secret(env.FOGARR_OIDC_CLIENT_SECRET),
            autoRegister: env.FOGARR_OIDC_AUTO_REGISTER && env.FOGARR_REGISTRATION === "open",
          }
        : null,
  };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Aviso de arranque: con una `FOGARR_URL` http y sin `FOGARR_INSECURE_COOKIES=true`, la
 * cookie de sesión lleva `Secure`. Si la URL no es la propia máquina, todos los navegadores
 * la descartan y nadie puede iniciar sesión. En `localhost`, Chrome y Firefox la aceptan
 * (lo tratan como contexto seguro), pero Safari y WebKit —también el navegador del simulador
 * de iOS, el que abre el emparejamiento de la aplicación— la descartan: el inicio de sesión
 * responde bien y la siguiente petición llega sin sesión. Devuelve el texto del aviso, o `null`.
 */
export function insecureUrlWarning(env: Pick<Env, "FOGARR_URL" | "FOGARR_INSECURE_COOKIES">): string | null {
  const url = new URL(env.FOGARR_URL);
  if (url.protocol === "https:" || env.FOGARR_INSECURE_COOKIES) return null;
  if (LOOPBACK_HOSTS.has(url.hostname)) {
    return (
      "FOGARR_URL es http:// en esta máquina y la cookie de sesión lleva Secure: Chrome y Firefox la aceptan, " +
      "pero Safari (también el del simulador de iOS, que usa el emparejamiento de la aplicación) la descarta y " +
      "no se puede iniciar sesión. Para usar Safari o el simulador de iOS, define FOGARR_INSECURE_COOKIES=true"
    );
  }
  return (
    "FOGARR_URL es http:// y la cookie de sesión lleva Secure: los navegadores la descartarán y no se podrá " +
    "iniciar sesión. Usa HTTPS o, solo en una red local, define FOGARR_INSECURE_COOKIES=true"
  );
}

/** Nombres que solo existen dentro de una red: reservados, o de uso habitual en routers domésticos. */
const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".home", ".home.arpa", ".internal", ".test"];

/**
 * ¿`FOGARR_URL` es de esta máquina o de una red privada? Decide si el asistente pide código
 * (RF-NUC-03). El rango de Tailscale (100.64.0.0/10) NO cuenta: una máquina con esa dirección suele
 * ser un VPS, y Docker abre el puerto también en su dirección pública. Ante la duda, no es local.
 */
export function isLocalUrl(publicUrl: string): boolean {
  // `URL` ya normaliza las formas raras de una IPv4 (`0x7f.1`, `2130706433`).
  const host = new URL(publicUrl).hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) {
    // Bucle local, direcciones únicas locales (fc00::/7) y de enlace local (fe80::/10).
    return host === "[::1]" || /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host);
  }
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  // Un nombre sin puntos (`http://nas:3000`) solo se resuelve dentro de la red.
  return !host.includes(".") || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Sin letras que se confundan entre sí (base32 de Crockford). */
const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

export interface SetupCode {
  secret: Secret;
  /** Lo ha puesto el servidor: solo entonces se escribe en su registro (`setupCodeNotice`). */
  generated: boolean;
}

/**
 * Código que pide `/setup` (RF-NUC-03): `FOGARR_SETUP_TOKEN` o, si falta y `FOGARR_URL` no es local,
 * uno propio de 80 bits; `null`, el asistente no lo pide. El propio se deriva de `FOGARR_SECRET`:
 * es el mismo en cada arranque y en cada réplica sin guardarlo en ningún sitio, y no revela el secreto.
 */
export function setupCodeOf(env: Pick<Env, "FOGARR_URL" | "FOGARR_SECRET" | "FOGARR_SETUP_TOKEN">): SetupCode | null {
  if (env.FOGARR_SETUP_TOKEN) return { secret: env.FOGARR_SETUP_TOKEN, generated: false };
  if (isLocalUrl(env.FOGARR_URL)) return null;
  const bytes = Buffer.from(deriveSecret(env.FOGARR_SECRET, "setup-code"), "base64url");
  // 256 es múltiplo de 32: el resto no favorece a ninguna letra.
  const letters = Array.from(bytes.subarray(0, 16), (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
  return { secret: new Secret(letters.replace(/(.{4})(?=.)/g, "$1-")), generated: true };
}

/**
 * Línea del registro que dice cuál es el código mientras el asistente está sin completar. ÚNICA
 * excepción a «no se registran secretos» (03-tenancy-y-seguridad.md, apartado 5.1): quien instala no
 * tiene otro sitio donde leer el que ha generado el servidor. El que puso él no se escribe nunca.
 */
export function setupCodeNotice(env: Pick<Env, "FOGARR_URL">, code: SetupCode): string {
  const page = `${env.FOGARR_URL}/setup`;
  return code.generated
    ? `Código de instalación: ${code.secret.reveal()} (te lo pide ${page} para crear la cuenta administradora)`
    : `Código de instalación: es el valor de FOGARR_SETUP_TOKEN (te lo pide ${page} para crear la cuenta administradora)`;
}

export function toRuntimeEnv(env: Env): RuntimeEnv {
  const url = new URL(env.FOGARR_URL);
  return {
    port: env.PORT,
    webDir: env.FOGARR_WEB_DIR.trim() ? resolvePath(env.FOGARR_WEB_DIR.trim()) : null,
    worker: env.FOGARR_WORKER,
    maxRequestBytes: env.FOGARR_MAX_UPLOAD_MB * 1024 * 1024 + REQUEST_MARGIN_BYTES,
    isHttps: url.protocol === "https:",
    publicOrigin: url.origin,
    trustProxy: env.FOGARR_TRUST_PROXY,
  };
}

let cached: Env | undefined;

/** Entorno validado del proceso (se valida la primera vez que se pide). */
export function getEnv(): Env {
  cached ??= loadEnv(process.env);
  return cached;
}

type PublicEnv = Pick<
  Env,
  | "FOGARR_INSTANCE_NAME"
  | "FOGARR_DISABLED_MODULES"
  | "FOGARR_EPHEMERAL_ENABLED"
  | "FOGARR_OCR_PROVIDER"
  | "FOGARR_PUSH"
  | "FOGARR_OIDC_ISSUER"
  | "FOGARR_DEFAULT_LOCALE"
  | "FOGARR_DEFAULT_TIMEZONE"
  | "FOGARR_DEFAULT_CURRENCY"
  | "FOGARR_MAX_MEMBERS"
  | "FOGARR_REGISTRATION"
  | "FOGARR_DEVICE_PAIRING"
  | "FOGARR_SMTP_URL"
>;

/** Subconjunto de la configuración que no es secreto (lo que puede salir en `/api/v1/meta`). */
export function publicConfigOf(env: PublicEnv) {
  return {
    instanceName: env.FOGARR_INSTANCE_NAME,
    disabledModules: env.FOGARR_DISABLED_MODULES,
    // Reservada: los hogares efímeros están aplazados sin fecha y la variable no tiene efecto
    // (docs/decisiones/0008-decisiones-de-alcance.md, punto 4). Se anuncia siempre `false`.
    ephemeralEnabled: false as boolean,
    // Hay al menos un proveedor en la lista (su configuración la exige `loadEnv` al arrancar).
    ocrEnabled: env.FOGARR_OCR_PROVIDER.length > 0,
    // Canal push (RF-NUC-91): `expo` envía por el servicio push de Expo; `off`, nada.
    push: env.FOGARR_PUSH,
    oidcEnabled: Boolean(env.FOGARR_OIDC_ISSUER),
    /** ¿Envía correo esta instancia? (RF-NUC-92). */
    mailEnabled: env.FOGARR_SMTP_URL !== undefined,
    defaultLocale: env.FOGARR_DEFAULT_LOCALE,
    /** Valores por defecto de un hogar nuevo. */
    defaultTimezone: env.FOGARR_DEFAULT_TIMEZONE,
    defaultCurrency: env.FOGARR_DEFAULT_CURRENCY,
    /** Tope de miembros activos por hogar (el personal tiene siempre uno). */
    maxMembers: env.FOGARR_MAX_MEMBERS,
    /** Quién puede crear una cuenta (docs/spec/01-nucleo.md, RF-NUC-10). Por defecto, `invite`. */
    registration: env.FOGARR_REGISTRATION,
    /** ¿Se puede emparejar la aplicación móvil? (`FOGARR_DEVICE_PAIRING`, RF-NUC-153). */
    devicePairing: env.FOGARR_DEVICE_PAIRING === "on",
  };
}

export type PublicConfig = ReturnType<typeof publicConfigOf>;

/**
 * Configuración pública a partir de variables SIN validar el resto: todas tienen valor por
 * defecto, así que las pruebas pueden construirla sin secretos ni base de datos.
 */
export function getPublicConfig(source: Record<string, string | undefined> = process.env): PublicConfig {
  return publicConfigOf(
    envSchema
      .pick({
        FOGARR_INSTANCE_NAME: true,
        FOGARR_DISABLED_MODULES: true,
        FOGARR_EPHEMERAL_ENABLED: true,
        FOGARR_OCR_PROVIDER: true,
        FOGARR_PUSH: true,
        FOGARR_OIDC_ISSUER: true,
        FOGARR_DEFAULT_LOCALE: true,
        FOGARR_DEFAULT_TIMEZONE: true,
        FOGARR_DEFAULT_CURRENCY: true,
        FOGARR_MAX_MEMBERS: true,
        FOGARR_REGISTRATION: true,
        FOGARR_DEVICE_PAIRING: true,
        FOGARR_SMTP_URL: true,
      })
      .parse(source),
  );
}
