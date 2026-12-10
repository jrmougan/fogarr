// Credencial de dispositivo de la aplicación (RF-NUC-155 y RF-NUC-157; 05-clientes-y-api.md,
// apartados 4.3 a 4.5). Puro: el almacén seguro, la red y el reloj entran por parámetro.
//
// - Las credenciales se leen y escriben SOLO en el almacén que se le da (en la aplicación,
//   `expo-secure-store`). Nada de este fichero registra ni devuelve en errores un *token*.
// - Renovación SERIALIZADA: una sola en curso; las peticiones que la necesitan esperan a
//   esa misma. Se renueva cuando faltan menos de 5 minutos para caducar o ante un 401
//   `UNAUTHORIZED`.
// - Respuesta perdida al renovar (sin respuesta o 5xx): se reintenta con el MISMO *token* de
//   refresco dentro de los 60 segundos de gracia del servidor, que entonces emite un par
//   nuevo. Pasado ese margen, presentar el anterior revocaría el dispositivo: por eso los
//   reintentos se acotan a `REFRESH_RETRY_WINDOW_MS` desde el primer intento.
// - 401 `DEVICE_REVOKED` (o un *token* de refresco que el servidor ya no reconoce) → se borra
//   todo lo local y se avisa una sola vez (`onRevoked`): la aplicación vuelve a conectar.
// - 426 `CLIENT_TOO_OLD` → `onClientTooOld`: pantalla bloqueante.
import type { DeviceCredentials } from "@fogarr/core/contract";

/** Lo que se guarda en el almacén seguro: las credenciales y a quién pertenecen. */
export interface StoredCredentials {
  deviceId: string;
  accessToken: string;
  /** ISO 8601 UTC. */
  accessTokenExpiresAt: string;
  refreshToken: string;
  user: { id: string; name: string; email: string | null };
}

/** Almacén seguro de las credenciales de UN servidor. */
export interface CredentialStore {
  load(): Promise<StoredCredentials | null>;
  save(credentials: StoredCredentials): Promise<void>;
  clear(): Promise<void>;
}

/** Se renueva cuando faltan menos de 5 minutos para caducar (RF-NUC-155). */
export const REFRESH_MARGIN_MS = 5 * 60_000;
/** Los reintentos con el mismo *token* de refresco caben holgados en los 60 s de gracia. */
export const REFRESH_RETRY_WINDOW_MS = 40_000;
/** Esperas entre reintentos de una renovación sin respuesta. */
export const REFRESH_RETRY_DELAYS_MS = [1_000, 3_000, 8_000] as const;

/** El dispositivo ya no vale: se han borrado las credenciales. */
export class DeviceRevokedError extends Error {
  readonly code = "DEVICE_REVOKED";
  constructor() {
    super("Este dispositivo se ha desvinculado");
    this.name = "DeviceRevokedError";
  }
}

/** No hay credenciales (nunca se emparejó o ya se borraron). */
export class NotPairedError extends Error {
  readonly code = "NOT_PAIRED";
  constructor() {
    super("La aplicación no está vinculada a ningún servidor");
    this.name = "NotPairedError";
  }
}

/** No se pudo renovar por un fallo pasajero (sin red, 5xx, 429). Las credenciales siguen. */
export class RefreshUnavailableError extends Error {
  readonly code = "REFRESH_UNAVAILABLE";
  constructor() {
    super("No se pudo renovar la credencial del dispositivo");
    this.name = "RefreshUnavailableError";
  }
}

export function toStoredCredentials(credentials: DeviceCredentials): StoredCredentials {
  return {
    deviceId: credentials.deviceId,
    accessToken: credentials.accessToken,
    accessTokenExpiresAt: credentials.accessTokenExpiresAt,
    refreshToken: credentials.refreshToken,
    user: { id: credentials.user.id, name: credentials.user.name, email: credentials.user.email },
  };
}

export interface DeviceAuthOptions {
  store: CredentialStore;
  /** `devices.token { grant: "refresh_token" }` sin credencial; lanza el error de la API. */
  refresh: (refreshToken: string) => Promise<DeviceCredentials>;
  /** `fetch` real (sin credencial). */
  fetch: (request: Request, init?: RequestInit) => Promise<Response>;
  /**
   * Tras borrar las credenciales por revocación: borrar el resto de lo local y volver a
   * conectar. NO debe llamar a `forget` (ya está dentro de él).
   */
  onRevoked: () => void | Promise<void>;
  /** 426 `CLIENT_TOO_OLD`: pantalla bloqueante «Actualiza la aplicación». */
  onClientTooOld?: () => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Un envío con el *token* de acceso que se le da (pone él la cabecera `Authorization`). */
export type SendWithToken = (accessToken: string) => Promise<Response>;

export interface DeviceAuth {
  /** Lee el almacén. `true` si hay credenciales. */
  load(): Promise<boolean>;
  /** Guarda credenciales recién emitidas (canje del emparejamiento). */
  adopt(credentials: DeviceCredentials): Promise<StoredCredentials>;
  current(): StoredCredentials | null;
  /** *Token* de acceso vigente, renovando antes si caduca en menos de 5 minutos. */
  accessToken(): Promise<string>;
  /** Renovación serializada. `usedToken`: si ya no es el vigente, otro la hizo y no se repite. */
  refresh(usedToken?: string): Promise<StoredCredentials>;
  /** `fetch` con `Authorization: Bearer`, renovación ante 401 y tratamiento de la revocación. */
  fetch: (request: Request, init?: RequestInit) => Promise<Response>;
  /**
   * Lo mismo que `fetch` para un envío que no es un `fetch` (la subida nativa de un fichero):
   * `send` recibe el *token* vigente, pone él la cabecera `Authorization` y puede llamarse
   * dos veces (tras renovar ante un 401). 426 y `DEVICE_REVOKED` se tratan igual.
   */
  authorized: (send: SendWithToken) => Promise<Response>;
  /** Borra las credenciales (desvincular o revocación) y avisa con `onRevoked` si `notify`. */
  forget(options?: { notify?: boolean }): Promise<void>;
}

type RefreshError = { kind: "revoked" } | { kind: "transient" } | { kind: "fatal" };

function classifyRefreshError(error: unknown): RefreshError {
  if (typeof error !== "object" || error === null) return { kind: "transient" };
  const status = "status" in error ? Number(error.status) : 0;
  const code = "code" in error ? String(error.code) : "";
  // Revocado, o un *token* de refresco que el servidor no reconoce: no hay forma de seguir.
  if (status === 401 || code === "DEVICE_REVOKED") return { kind: "revoked" };
  // Sin respuesta (`TypeError` de red, sin `status`), 5xx o 408: la respuesta pudo perderse.
  if (status === 0 || status >= 500 || status === 408) return { kind: "transient" };
  if (status === 429) return { kind: "fatal" };
  return { kind: "fatal" };
}

/** Código de error de una respuesta de la API (`{ code }` de oRPC), sin consumir el cuerpo. */
async function errorCodeOf(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as unknown;
    return typeof body === "object" && body !== null && "code" in body ? String(body.code) : null;
  } catch {
    return null;
  }
}

export function createDeviceAuth(options: DeviceAuthOptions): DeviceAuth {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let credentials: StoredCredentials | null = null;
  let inflight: Promise<StoredCredentials> | null = null;
  let revoking: Promise<void> | null = null;

  async function forget({ notify = false }: { notify?: boolean } = {}): Promise<void> {
    if (revoking) return revoking;
    revoking = (async () => {
      credentials = null;
      inflight = null;
      try {
        await options.store.clear();
      } finally {
        if (notify) await options.onRevoked();
      }
    })();
    try {
      await revoking;
    } finally {
      revoking = null;
    }
  }

  async function runRefresh(): Promise<StoredCredentials> {
    const startedWith = credentials;
    if (!startedWith) throw new NotPairedError();
    const firstAttempt = now();
    for (let attempt = 0; ; attempt += 1) {
      try {
        const issued = toStoredCredentials(await options.refresh(startedWith.refreshToken));
        // Si entretanto se desvinculó, la respuesta no resucita nada.
        if (credentials !== startedWith) throw new DeviceRevokedError();
        // Se guarda ANTES de usarla: el *token* de refresco anterior deja de valer en 60 s.
        await options.store.save(issued);
        credentials = issued;
        return issued;
      } catch (error) {
        if (error instanceof DeviceRevokedError) throw error;
        const verdict = classifyRefreshError(error);
        if (verdict.kind === "revoked") {
          await forget({ notify: true });
          throw new DeviceRevokedError();
        }
        const delay = REFRESH_RETRY_DELAYS_MS[attempt];
        const canRetry = verdict.kind === "transient" && delay !== undefined && now() + delay - firstAttempt <= REFRESH_RETRY_WINDOW_MS;
        if (!canRetry) throw new RefreshUnavailableError();
        await sleep(delay);
        if (credentials !== startedWith) throw new DeviceRevokedError();
      }
    }
  }

  function refresh(usedToken?: string): Promise<StoredCredentials> {
    if (!credentials) return Promise.reject(new NotPairedError());
    // Otra petición ya renovó después de que esta leyera su *token*: se usa el nuevo.
    if (usedToken !== undefined && credentials.accessToken !== usedToken && !inflight) return Promise.resolve(credentials);
    if (!inflight) {
      inflight = runRefresh().finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }

  async function accessToken(): Promise<string> {
    const current = credentials;
    if (!current) throw new NotPairedError();
    const expiresAt = Date.parse(current.accessTokenExpiresAt);
    const remaining = Number.isFinite(expiresAt) ? expiresAt - now() : 0;
    if (remaining >= REFRESH_MARGIN_MS && !inflight) return current.accessToken;
    try {
      return (await refresh()).accessToken;
    } catch (error) {
      // Un fallo pasajero con el *token* aún vigente: se sigue usando hasta que caduque.
      if (error instanceof RefreshUnavailableError && remaining > 0 && credentials === current) return current.accessToken;
      throw error;
    }
  }

  async function sendWith(send: SendWithToken, token: string): Promise<Response> {
    const response = await send(token);
    if (response.status === 426) options.onClientTooOld?.();
    return response;
  }

  async function authorized(send: SendWithToken): Promise<Response> {
    const token = await accessToken();
    const first = await sendWith(send, token);
    if (first.status !== 401) return first;
    const code = await errorCodeOf(first);
    if (code === "DEVICE_REVOKED") {
      await forget({ notify: true });
      return first;
    }
    let renewed: StoredCredentials;
    try {
      renewed = await refresh(token);
    } catch (error) {
      if (error instanceof RefreshUnavailableError) return first;
      throw error;
    }
    const second = await sendWith(send, renewed.accessToken);
    if (second.status === 401 && (await errorCodeOf(second)) === "DEVICE_REVOKED") await forget({ notify: true });
    // Un segundo 401 `UNAUTHORIZED` se devuelve tal cual: nunca se entra en bucle.
    return second;
  }

  function authFetch(request: Request, init?: RequestInit): Promise<Response> {
    // Copia ANTES de enviar: el cuerpo de una petición solo se puede leer una vez.
    const retry = request.clone();
    let sent = false;
    return authorized((token) => {
      const outgoing = sent ? retry : request;
      sent = true;
      outgoing.headers.set("authorization", `Bearer ${token}`);
      return options.fetch(outgoing, init);
    });
  }

  return {
    async load() {
      credentials = await options.store.load();
      return credentials !== null;
    },
    async adopt(issued) {
      const stored = toStoredCredentials(issued);
      await options.store.save(stored);
      credentials = stored;
      return stored;
    },
    current: () => credentials,
    accessToken,
    refresh,
    fetch: authFetch,
    authorized,
    forget,
  };
}
