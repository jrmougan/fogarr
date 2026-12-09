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
 * TODO(core): el resto de variables (OCR, SMTP, OIDC) cuando existan sus servicios;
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
export const FILE_VARIABLES = ["FOGARR_SECRET", "DATABASE_URL"] as const;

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

/** Cinco campos de cron (minuto, hora, día, mes, día de la semana), solo con números, `*`, `,`, `-` y `/`. */
const CRON_PATTERN = /^([0-9*,/-]+)( [0-9*,/-]+){4}$/;

/** ¿Es una expresión cron de cinco campos? Comprobación de FORMA; los rangos los valida la cola al programarla. */
export function isCronExpression(value: string): boolean {
  return CRON_PATTERN.test(value.trim());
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
  FOGARR_OCR_PROVIDER: z.string().default("none"),
  FOGARR_DEVICE_PAIRING: z.enum(["on", "off"]).default("on"),
  FOGARR_PUSH: z.enum(["expo", "off"]).default("expo"),
  FOGARR_PUSH_CONTENT: z.enum(["generic", "full"]).default("generic"),
  FOGARR_OIDC_ISSUER: z.string().optional(),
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
  return env;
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
}

/**
 * Clave separada por propósito, derivada de `FOGARR_SECRET` con HKDF-SHA256
 * (03-tenancy-y-seguridad.md, apartado 6): el secreto maestro nunca se usa directamente.
 */
export function deriveSecret(secret: string, purpose: "auth" | "guest" | "feed" | "settings" | "pairing"): string {
  return Buffer.from(hkdfSync("sha256", secret, "fogarr", `fogarr:${purpose}`, 32)).toString("base64url");
}

export function toAuthEnv(env: Env): AuthEnv {
  const url = new URL(env.FOGARR_URL);
  return {
    publicUrl: env.FOGARR_URL.replace(/\/+$/, ""),
    publicOrigin: url.origin,
    secret: deriveSecret(env.FOGARR_SECRET, "auth"),
    secureCookies: !env.FOGARR_INSECURE_COOKIES,
  };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Aviso de arranque: con una `FOGARR_URL` http que no es la propia máquina y sin
 * `FOGARR_INSECURE_COOKIES=true`, el navegador descarta la cookie de sesión (lleva
 * `Secure`) y nadie puede iniciar sesión. Devuelve el texto del aviso, o `null`.
 */
export function insecureUrlWarning(env: Pick<Env, "FOGARR_URL" | "FOGARR_INSECURE_COOKIES">): string | null {
  const url = new URL(env.FOGARR_URL);
  if (url.protocol === "https:" || env.FOGARR_INSECURE_COOKIES || LOOPBACK_HOSTS.has(url.hostname)) return null;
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

/**
 * TODO(core/notifications): pasar a `true` cuando exista el envío de notificaciones push
 * (`PushProvider` de Expo). Hasta entonces el servidor no llama al servicio de Expo.
 */
const PUSH_IMPLEMENTED: boolean = false;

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
    ocrEnabled: env.FOGARR_OCR_PROVIDER !== "none",
    // Lo que se ANUNCIA en `/api/v1/meta`, no lo configurado: mientras el servidor no envíe
    // notificaciones push, anuncia `off` aunque `FOGARR_PUSH` valga `expo`.
    push: PUSH_IMPLEMENTED ? env.FOGARR_PUSH : ("off" as const),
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
