import Storage from "expo-sqlite/kv-store";

/**
 * Almacén clave-valor local (SQLite). Para datos NO secretos: dirección del servidor,
 * idioma, último hogar. Las credenciales van al almacén seguro (`expo-secure-store`).
 *
 * La base SQLite propia (tablas `outbox` y `sync_state`, una por servidor emparejado)
 * está en `./database.ts`.
 */
export const kv = {
  get(key: string): string | null {
    return Storage.getItemSync(key);
  },
  set(key: string, value: string): void {
    Storage.setItemSync(key, value);
  },
  remove(key: string): void {
    Storage.removeItemSync(key);
  },
};

export type KeyValueStore = typeof kv;
