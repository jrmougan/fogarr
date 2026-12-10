// Almacén seguro de la credencial de dispositivo (05-clientes-y-api.md, apartado 4.4):
// Keychain en iOS y Keystore en Android, con `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` (no
// migra a otro dispositivo ni entra en copias de seguridad, y permite trabajar en segundo
// plano). NUNCA AsyncStorage, ni el almacén clave-valor de SQLite, ni registros.
import * as SecureStore from "expo-secure-store";
import type { CredentialStore, StoredCredentials } from "./device-auth";
import { parseStoredCredentials } from "./stored-credentials";

const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** Clave de las credenciales de un servidor: el almacenamiento se particiona por servidor. */
export function credentialKey(serverId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(serverId)) throw new Error("Identificador de servidor no válido");
  return `fogarr.device.${serverId}`;
}

export function secureCredentialStore(serverId: string): CredentialStore {
  const key = credentialKey(serverId);
  return {
    async load() {
      return parseStoredCredentials(await SecureStore.getItemAsync(key, OPTIONS));
    },
    async save(credentials: StoredCredentials) {
      await SecureStore.setItemAsync(key, JSON.stringify(credentials), OPTIONS);
    },
    async clear() {
      await SecureStore.deleteItemAsync(key, OPTIONS);
    },
  };
}
