// Registro del *token* push de la aplicación (docs/spec/01-nucleo.md, RF-NUC-91 a y e). Puro:
// sin React Native ni `expo-notifications`; las piezas nativas llegan por `PushPort`, para
// que las pruebas lo ejerzan sin dispositivo.
//
//  - Tras emparejar se pide el permiso del sistema UNA vez (`push.asked`). Si el usuario lo
//    niega, no se vuelve a pedir solo: «Este dispositivo» permite activarlo después.
//  - En cada arranque, si hay permiso y el usuario no ha desactivado los avisos, se obtiene
//    el *token* de Expo y se registra si es distinto del último registrado en este proceso
//    (el sistema puede cambiarlo; `PUT …/push-token` es idempotente).
//  - Desactivar borra el *token* en el servidor (`DELETE …/push-token`) y lo recuerda (`off`).
//  - El *token* es SECRETO: no se guarda en el dispositivo (se vuelve a pedir al sistema) y no
//    se registra en ningún sitio.

export type PermissionState = "granted" | "denied" | "undetermined";

/** Capacidades nativas (`expo-notifications`). */
export interface PushPort {
  getPermission(): Promise<PermissionState>;
  requestPermission(): Promise<PermissionState>;
  /** *Token* de Expo de esta instalación. Lanza si no se puede obtener (sin red, sin proyecto de EAS). */
  getToken(): Promise<string>;
}

/** Rutas del contrato (`devices.setPushToken` y `devices.clearPushToken`), con la credencial del dispositivo. */
export interface PushApi {
  setPushToken(token: string): Promise<unknown>;
  clearPushToken(): Promise<unknown>;
}

/** Almacén clave-valor (no secreto). */
export interface PushPrefs {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/**
 * - `unavailable`: el servidor tiene los avisos apagados (`FOGARR_PUSH=off`) o esta
 *   compilación no puede obtener un *token* (sin proyecto de EAS).
 * - `off`: el usuario los ha desactivado en «Este dispositivo».
 * - `denied` / `undetermined`: falta el permiso del sistema.
 * - `on`: registrado en el servidor.
 * - `error`: no se ha podido obtener o registrar el *token* (sin red); se reintentará.
 */
export type PushState = "unavailable" | "off" | "denied" | "undetermined" | "on" | "error";

export interface PushRegistrationOptions {
  port: PushPort;
  api: PushApi;
  prefs: PushPrefs;
  /** ¿Anuncia el servidor `features.push = "expo"` y puede esta compilación obtener un *token*? */
  available: () => boolean;
  choiceKey: string;
  askedKey: string;
}

export interface PushRegistration {
  /**
   * Al arrancar emparejado y cuando el sistema cambia el *token*. `ask: true` pide el permiso
   * si nunca se ha pedido en este emparejamiento (el momento «tras emparejar»).
   */
  sync(options?: { ask?: boolean }): Promise<PushState>;
  /** «Activar avisos» en «Este dispositivo»: pide el permiso si hace falta y registra. */
  enable(): Promise<PushState>;
  /** «Desactivar avisos»: borra el *token* en el servidor y lo recuerda. */
  disable(): Promise<PushState>;
  /** Olvida lo de este emparejamiento (al desvincular; el servidor ya borró el *token*). */
  forget(): void;
}

export function createPushRegistration(options: PushRegistrationOptions): PushRegistration {
  const { port, api, prefs, choiceKey, askedKey } = options;
  /** Último *token* registrado por ESTE proceso (solo en memoria). */
  let registered: string | null = null;
  /** Con los avisos desactivados, el borrado en el servidor ya se ha confirmado en este proceso. */
  let cleared = false;
  /** Serializa las operaciones: un `sync` y un `disable` simultáneos no se pisan. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };

  async function register(): Promise<PushState> {
    let token: string;
    try {
      token = await port.getToken();
    } catch {
      return "error";
    }
    if (token === registered) return "on";
    try {
      await api.setPushToken(token);
    } catch {
      return "error";
    }
    registered = token;
    return "on";
  }

  const permissionOutcome = (permission: PermissionState): PushState => (permission === "denied" ? "denied" : "undetermined");

  return {
    sync: ({ ask = false } = {}) =>
      serial(async () => {
        if (!options.available()) return "unavailable";
        if (prefs.get(choiceKey) === "off") {
          // Por si el borrado no llegó al servidor (sin red al desactivar). Es idempotente.
          if (!cleared) cleared = await api.clearPushToken().then(() => true, () => false);
          return "off";
        }
        let permission = await port.getPermission();
        if (permission === "undetermined" && ask && prefs.get(askedKey) !== "1") {
          prefs.set(askedKey, "1");
          permission = await port.requestPermission();
        }
        if (permission !== "granted") return permissionOutcome(permission);
        return register();
      }),

    enable: () =>
      serial(async () => {
        if (!options.available()) return "unavailable";
        prefs.set(choiceKey, "on");
        prefs.set(askedKey, "1");
        cleared = false;
        let permission = await port.getPermission();
        if (permission !== "granted") permission = await port.requestPermission();
        if (permission !== "granted") return permissionOutcome(permission);
        return register();
      }),

    disable: () =>
      serial(async () => {
        prefs.set(choiceKey, "off");
        registered = null;
        try {
          await api.clearPushToken();
        } catch {
          // Sin red: queda desactivado aquí y el siguiente `sync` vuelve a pedir el borrado.
          cleared = false;
          return "error";
        }
        cleared = true;
        return "off";
      }),

    forget() {
      registered = null;
      cleared = false;
      prefs.remove(choiceKey);
      prefs.remove(askedKey);
    },
  };
}
