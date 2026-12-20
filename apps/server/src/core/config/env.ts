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
 * TODO(core): el resto de variables (SMTP, OIDC) cuando existan sus servicios;
 * están documentadas, comentadas, en `.env.example`.
 */
const EXAMPLE_SECRETS = new Set(["", "change-me", "changeme", "cambia-esto", "secret", "password", "example"]);

function isExampleSecret(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return EXAMPLE_SECRETS.has(normalized) || normalized.startsWith("cambia") || normalized.startsWith("change");
}

/** Contraseña de una URL `postgresql://usuario:contraseña@host/bd` (cadena vacía si no hay). */
function databasePassword(url: string): string {
  try {
    return decodeURIComponent(new URL(url).password);
  } catch {
    return "";
  }
}

/** Anfitrión de ejemplo de `.env.example`: una instancia no puede quedarse con él. */
const EXAMPLE_HOSTS = new Set(["casa.ejemplo.org"]);

function isExampleUrl(value: string): boolean {
  try {
    return EXAMPLE_HOSTS.has(new URL(value).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Cadena obligatoria con mensaje propio cuando falta: sin esto zod responde en inglés
 * («Invalid input: expected string, received undefined»).
 */
const required = (hint: string) =>
  z.string({ error: (issue) => (issue.input === undefined ? `falta: ${hint}` : `debe ser un texto: ${hint}`) });

/** Variables que admiten `<NOMBRE>_FILE`. */
export const FILE_VARIABLES = ["FOGARR_SECRET", "DATABASE_URL", "FOGARR_GEMINI_API_KEY", "FOGARR_OPENROUTER_API_KEY", "FOGARR_OCR_API_KEY", "FOGARR_OIDC_CLIENT_SECRET"] as const;

/**
 * Resuelve las variantes `<NOMBRE>_FILE`: devuelve una copia del entorno con el contenido
 * del fichero (sin el salto de línea final) en `<NOMBRE>`. Definir las dos a la vez, o
 * apuntar a un fichero ilegible, es un error de configuración.
 */
export function expandFileVariables(
  source: Record<string, string | undefined>,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Record<string, string | undefined> {
  const result = { ...source };
  const problems: string[] = [];
  for (const name of FILE_VARIABLES) {
    const path = source[`${name}_FILE`];
    if (!path) continue;
    if (source[name]) {
      problems.push(`${name}: define ${name} o ${name}_FILE, no las dos`);
      continue;
    }
    try {
      result[name] = readFile(path).replace(/\r?\n$/, "");
    } catch {
      problems.push(`${name}_FILE: no se puede leer el fichero ${path}`);
    }
  }
  if (problems.length > 0) throw new EnvError(problems);
  return result;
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
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  FOGARR_URL: required("la URL pública del servidor, p. ej. https://fogarr.midominio.org")
    .pipe(z.url({ message: "debe ser la URL pública del servidor, p. ej. https://fogarr.midominio.org" }))
    .refine((value) => !isExampleUrl(value), {
      message:
        "es la dirección de ejemplo: pon la URL con la que el navegador y la aplicación abrirán ESTE servidor",
    }),
  FOGARR_SECRET: required("un secreto aleatorio de al menos 32 caracteres (openssl rand -base64 48)")
    .min(32, { message: "mínimo 32 caracteres aleatorios (openssl rand -base64 48)" })
    .refine((value) => !isExampleSecret(value), {
      message: "es un valor de ejemplo: genera uno con `openssl rand -base64 48`",
    }),
  DATABASE_URL: required("la URL de PostgreSQL, postgresql://usuario:contraseña@host:5432/bd")
    .regex(/^postgres(ql)?:\/\//, { message: "debe empezar por postgresql://" })
    .refine((value) => !isExampleSecret(databasePassword(value)) || databasePassword(value) === "", {
      message:
        "la contraseña de PostgreSQL es un valor de ejemplo: cambia POSTGRES_PASSWORD (openssl rand -hex 24)",
    }),
  FOGARR_INSTANCE_NAME: z.string().min(1).max(60).default("fogarr"),
  FOGARR_DATA_DIR: z.string().default("/data"),
  // Carpeta con la web compilada (`apps/web/dist`). Vacío = el servidor no sirve la web
  // (desarrollo: la sirve Vite). La imagen la fija a /app/public.
  FOGARR_WEB_DIR: z.string().default(""),
  FOGARR_DEFAULT_LOCALE: z.enum(LOCALES).default(DEFAULT_LOCALE),
  FOGARR_DEFAULT_TIMEZONE: z.string().default("Europe/Madrid"),
  FOGARR_DEFAULT_CURRENCY: z.string().length(3).default("EUR"),
  FOGARR_REGISTRATION: z.enum(["invite", "open", "closed"]).default("invite"),
  FOGARR_MAX_MEMBERS: z.coerce.number().int().min(1).max(200).default(20),
  FOGARR_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(200).default(15),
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
  FOGARR_OCR_TIMEOUT_MS: z.coerce
    .number({ error: "debe ser un número de milisegundos entre 1000 y 55000" })
    .int({ message: "debe ser un número de milisegundos entre 1000 y 55000" })
    .min(1000, { message: "debe ser un número de milisegundos entre 1000 y 55000" })
    .max(55_000, { message: "debe ser un número de milisegundos entre 1000 y 55000" })
    .default(30_000),
  FOGARR_OCR_USER_LIMIT: rateSetting("10/5m"),
  FOGARR_OCR_HOUSEHOLD_LIMIT: rateSetting("100/24h"),
  FOGARR_DEVICE_PAIRING: z.enum(["on", "off"]).default("on"),
  FOGARR_PUSH: z.enum(["expo", "off"]).default("expo"),
  FOGARR_PUSH_CONTENT: z.enum(["generic", "full"]).default("generic"),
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
  FOGARR_BACKUP_KEEP: z.coerce
    .number({ error: "debe ser un número entero entre 1 y 365" })
    .int({ message: "debe ser un número entero entre 1 y 365" })
    .min(1, { message: "debe ser un número entero entre 1 y 365" })
    .max(365, { message: "debe ser un número entero entre 1 y 365" })
    .default(7),
  FOGARR_ACTIVITY_RETENTION_DAYS: z.coerce.number().int().min(1).default(730),
  FOGARR_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Configuración no válida:\n- ${problems.join("\n- ")}`);
    this.name = "EnvError";
  }
}

/** Valida un conjunto de variables. Función pura: la usan `getEnv()` y los tests. */
export function loadEnv(
  source: Record<string, string | undefined>,
  readFile?: (path: string) => string,
): Env {
  const result = envSchema.safeParse(expandFileVariables(source, readFile));
  if (!result.success) {
    throw new EnvError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(entorno)"}: ${issue.message}`),
    );
  }
  const env = result.data;
  if (env.NODE_ENV === "production" && env.FOGARR_INSECURE_COOKIES && env.FOGARR_URL.startsWith("https://")) {
    throw new EnvError(["FOGARR_INSECURE_COOKIES: no tiene sentido con una FOGARR_URL https"]);
  }
  const ocrProblems = ocrConfigProblems(env);
  if (ocrProblems.length > 0) throw new EnvError(ocrProblems);
  // Better Auth la lee por su cuenta y la prefiere a `secret`: con ella, las cookies y los
  // secretos TOTP dejarían de depender de FOGARR_SECRET.
  if (source["BETTER_AUTH_SECRETS"]) throw new EnvError(["BETTER_AUTH_SECRETS: fogarr no la admite; quítala del entorno y usa FOGARR_SECRET"]);
  const oidcProblems = oidcConfigProblems(env);
  if (oidcProblems.length > 0) throw new EnvError(oidcProblems);
  return env;
}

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
export function deriveSecret(secret: string, purpose: "auth" | "guest" | "feed" | "settings" | "pairing" | "recovery-codes"): string {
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
      })
      .parse(source),
  );
}
