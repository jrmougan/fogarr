import { describe, expect, it } from "@jest/globals";
import { createPushRegistration, type PermissionState, type PushPort } from "./registration";

const CHOICE = "push.choice";
const ASKED = "push.asked";

function setup(options: { permission?: PermissionState; afterRequest?: PermissionState; token?: string; available?: boolean; failToken?: boolean } = {}) {
  const prefs = new Map<string, string>();
  const calls: string[] = [];
  let permission: PermissionState = options.permission ?? "undetermined";
  let token = options.token ?? "ExponentPushToken[aaaaaaaaaaaa]";
  let failSet = false;
  let failClear = false;
  let available = options.available ?? true;
  const port: PushPort = {
    getPermission: async () => permission,
    requestPermission: async () => {
      calls.push("request");
      permission = options.afterRequest ?? "granted";
      return permission;
    },
    getToken: async () => {
      if (options.failToken) throw new Error("sin proyecto");
      return token;
    },
  };
  const registration = createPushRegistration({
    port,
    api: {
      setPushToken: async (value) => {
        calls.push(`set:${value}`);
        if (failSet) throw new Error("sin red");
      },
      clearPushToken: async () => {
        calls.push("clear");
        if (failClear) throw new Error("sin red");
      },
    },
    prefs: { get: (key) => prefs.get(key) ?? null, set: (key, value) => void prefs.set(key, value), remove: (key) => void prefs.delete(key) },
    available: () => available,
    choiceKey: CHOICE,
    askedKey: ASKED,
  });
  return {
    registration,
    prefs,
    calls,
    setToken: (value: string) => (token = value),
    setPermission: (value: PermissionState) => (permission = value),
    failSet: (value: boolean) => (failSet = value),
    failClear: (value: boolean) => (failClear = value),
    setAvailable: (value: boolean) => (available = value),
  };
}

describe("registro del token push de la aplicación", () => {
  it("RF-NUC-91 (a): tras emparejar pide el permiso UNA vez y registra el token de Expo", async () => {
    const s = setup();
    expect(await s.registration.sync({ ask: true })).toBe("on");
    expect(s.calls).toEqual(["request", "set:ExponentPushToken[aaaaaaaaaaaa]"]);
    expect(s.prefs.get(ASKED)).toBe("1");
    // Siguiente arranque: no lo vuelve a registrar si no ha cambiado (en este proceso).
    expect(await s.registration.sync({ ask: true })).toBe("on");
    expect(s.calls).toHaveLength(2);
  });

  it("RF-NUC-91 (a): si el usuario niega el permiso no se vuelve a pedir solo; «Activar avisos» lo pide otra vez", async () => {
    const s = setup({ afterRequest: "undetermined" });
    expect(await s.registration.sync({ ask: true })).toBe("undetermined");
    expect(await s.registration.sync({ ask: true })).toBe("undetermined");
    expect(s.calls).toEqual(["request"]);
    const enabled = setup({ permission: "denied", afterRequest: "denied" });
    expect(await enabled.registration.enable()).toBe("denied");
    expect(enabled.calls).toEqual(["request"]);
  });

  it("RF-NUC-91 (a): sin `ask` (un arranque normal) nunca pide el permiso", async () => {
    const s = setup();
    expect(await s.registration.sync()).toBe("undetermined");
    expect(s.calls).toEqual([]);
  });

  it("RF-NUC-91 (a): si el sistema cambia el token, se registra el nuevo", async () => {
    const s = setup({ permission: "granted" });
    await s.registration.sync();
    s.setToken("ExponentPushToken[bbbbbbbbbbbb]");
    expect(await s.registration.sync()).toBe("on");
    expect(s.calls).toEqual(["set:ExponentPushToken[aaaaaaaaaaaa]", "set:ExponentPushToken[bbbbbbbbbbbb]"]);
  });

  it("RF-NUC-91 (a): sin red al registrar devuelve `error` y lo reintenta en el siguiente `sync`", async () => {
    const s = setup({ permission: "granted" });
    s.failSet(true);
    expect(await s.registration.sync()).toBe("error");
    s.failSet(false);
    expect(await s.registration.sync()).toBe("on");
    expect(s.calls.filter((call) => call.startsWith("set:"))).toHaveLength(2);
  });

  it("RF-NUC-91 (a): desactivar borra el token en el servidor, lo recuerda y no lo vuelve a registrar; si no hay red, el borrado se reintenta", async () => {
    const s = setup({ permission: "granted" });
    await s.registration.sync();
    s.failClear(true);
    expect(await s.registration.disable()).toBe("error");
    expect(s.prefs.get(CHOICE)).toBe("off");
    s.failClear(false);
    expect(await s.registration.sync()).toBe("off");
    expect(await s.registration.sync()).toBe("off");
    expect(s.calls).toEqual(["set:ExponentPushToken[aaaaaaaaaaaa]", "clear", "clear"]);
    // Activar de nuevo vuelve a registrarlo.
    expect(await s.registration.enable()).toBe("on");
    expect(s.calls.at(-1)).toBe("set:ExponentPushToken[aaaaaaaaaaaa]");
  });

  it("RF-NUC-91 (a): al desvincular se olvida todo lo de este emparejamiento", async () => {
    const s = setup({ permission: "granted" });
    await s.registration.sync({ ask: true });
    await s.registration.disable();
    s.registration.forget();
    expect(s.prefs.size).toBe(0);
    // Con el emparejamiento nuevo se registra de nuevo (el servidor lo borró al desvincular).
    expect(await s.registration.sync({ ask: true })).toBe("on");
    expect(s.calls.at(-1)).toBe("set:ExponentPushToken[aaaaaaaaaaaa]");
  });

  it("RF-NUC-91 (b): con el servidor en FOGARR_PUSH=off o sin proyecto de EAS no pide permiso ni llama a nada", async () => {
    const off = setup({ available: false });
    expect(await off.registration.sync({ ask: true })).toBe("unavailable");
    expect(await off.registration.enable()).toBe("unavailable");
    expect(off.calls).toEqual([]);
    expect(off.prefs.size).toBe(0);
    const noToken = setup({ permission: "granted", failToken: true });
    expect(await noToken.registration.sync()).toBe("error");
    expect(noToken.calls).toEqual([]);
  });

  it("RF-NUC-91 (a): un `sync` y un `disable` simultáneos no se pisan: gana el último", async () => {
    const s = setup({ permission: "granted" });
    const [synced, disabled] = await Promise.all([s.registration.sync(), s.registration.disable()]);
    expect([synced, disabled]).toEqual(["on", "off"]);
    expect(s.calls).toEqual(["set:ExponentPushToken[aaaaaaaaaaaa]", "clear"]);
  });
});
