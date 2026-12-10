import { beforeEach, describe, expect, it, jest } from "@jest/globals";

// `expo-notifications` y `expo-constants`, falsos: ninguna prueba llama a los servidores de Expo.
const mockGetToken = jest.fn(async (_options: { projectId: string }) => ({ type: "expo", data: "ExponentPushToken[nativo123456]" }));
const mockGetPermissions = jest.fn(async () => ({ granted: false, status: "undetermined", canAskAgain: true }) as Record<string, unknown>);
const mockRequestPermissions = jest.fn(async () => ({ granted: true, status: "granted", canAskAgain: true }) as Record<string, unknown>);
const mockConstants: { expoConfig: { extra: Record<string, unknown> } } = { expoConfig: { extra: {} } };

jest.mock("expo-notifications", () => ({
  getExpoPushTokenAsync: (options: { projectId: string }) => mockGetToken(options),
  getPermissionsAsync: () => mockGetPermissions(),
  requestPermissionsAsync: () => mockRequestPermissions(),
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
}));
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return mockConstants.expoConfig;
    },
    easConfig: null,
  },
}));

// eslint-disable-next-line import/first -- después de los `jest.mock`
import { easProjectId, nativePushPort } from "./native";

describe("piezas nativas de los avisos push", () => {
  beforeEach(() => {
    mockGetToken.mockClear();
    mockConstants.expoConfig.extra = {};
  });

  it("RF-NUC-91 (a): sin proyecto de EAS no pide ningún token (los avisos no están disponibles en esta compilación)", async () => {
    expect(easProjectId()).toBeNull();
    await expect(nativePushPort.getToken()).rejects.toThrow();
    expect(mockGetToken).not.toHaveBeenCalled();
  });

  it("RF-NUC-91 (a): con proyecto de EAS pide el token de Expo de ese proyecto", async () => {
    mockConstants.expoConfig.extra = { eas: { projectId: "00000000-0000-0000-0000-000000000000" } };
    expect(await nativePushPort.getToken()).toBe("ExponentPushToken[nativo123456]");
    expect(mockGetToken).toHaveBeenCalledWith({ projectId: "00000000-0000-0000-0000-000000000000" });
  });

  it("RF-NUC-91 (a): traduce el permiso del sistema", async () => {
    expect(await nativePushPort.getPermission()).toBe("undetermined");
    expect(await nativePushPort.requestPermission()).toBe("granted");
    mockGetPermissions.mockResolvedValueOnce({ granted: false, status: "denied", canAskAgain: false });
    expect(await nativePushPort.getPermission()).toBe("denied");
    mockGetPermissions.mockResolvedValueOnce({ granted: false, status: "undetermined", ios: { status: 3 } });
    expect(await nativePushPort.getPermission()).toBe("granted");
  });
});
