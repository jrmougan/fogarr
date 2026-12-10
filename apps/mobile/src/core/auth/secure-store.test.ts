import { beforeEach, describe, expect, it, jest } from "@jest/globals";

// Almacén seguro simulado: se comprueba QUÉ se le pide (clave, accesibilidad), no Keychain.
const mockItems = new Map<string, string>();
const mockCalls: Array<{ op: string; key: string; options: unknown }> = [];
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY",
  getItemAsync: async (key: string, options: unknown) => {
    mockCalls.push({ op: "get", key, options });
    return mockItems.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string, options: unknown) => {
    mockCalls.push({ op: "set", key, options });
    mockItems.set(key, value);
  },
  deleteItemAsync: async (key: string, options: unknown) => {
    mockCalls.push({ op: "delete", key, options });
    mockItems.delete(key);
  },
}));

import { credentialKey, secureCredentialStore } from "./secure-store";

const CREDENTIALS = {
  deviceId: "dev_1",
  accessToken: "fgd_a_x",
  accessTokenExpiresAt: "2026-12-10T11:00:00.000Z",
  refreshToken: "fgd_r_y",
  user: { id: "u1", name: "Ana", email: null },
};

beforeEach(() => {
  mockItems.clear();
  mockCalls.length = 0;
});

describe("RF-NUC-155: credenciales en expo-secure-store", () => {
  it("guarda, lee y borra con accesibilidad AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY y una clave por servidor", async () => {
    const store = secureCredentialStore("srv1");
    expect(await store.load()).toBeNull();
    await store.save(CREDENTIALS);
    expect(await store.load()).toEqual(CREDENTIALS);
    expect(await secureCredentialStore("srv2").load()).toBeNull();
    await store.clear();
    expect(await store.load()).toBeNull();
    expect(mockCalls.every((call) => (call.options as { keychainAccessible?: string }).keychainAccessible === "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY")).toBe(true);
    expect(new Set(mockCalls.map((call) => call.key))).toEqual(new Set(["fogarr.device.srv1", "fogarr.device.srv2"]));
  });

  it("descarta lo guardado que no tiene la forma esperada", async () => {
    mockItems.set(credentialKey("srv1"), "{no es json");
    expect(await secureCredentialStore("srv1").load()).toBeNull();
    mockItems.set(credentialKey("srv1"), JSON.stringify({ accessToken: "fgd_a_x" }));
    expect(await secureCredentialStore("srv1").load()).toBeNull();
  });

  it("rechaza identificadores de servidor que no sirven de clave", () => {
    expect(() => credentialKey("../otro")).toThrow();
    expect(() => credentialKey("")).toThrow();
  });
});
