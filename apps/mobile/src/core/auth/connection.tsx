import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocale } from "use-intl";
import type { ApiClient, ApiQueryUtils } from "@fogarr/api/client";
import type { ServerMeta } from "@fogarr/core/contract";
import { clientIdentity, createDeviceApi, createDeviceApiClient, createPublicApiClient, mobileClientHeader, networkFetch } from "@/core/api";
import { deleteAttachmentImages } from "@/core/attachments";
import { restoreQueryCache } from "@/core/cache";
import { probeServer, type ProbeResult } from "@/core/compat";
import {
  deleteLocalDatabase,
  deletePendingFiles,
  kv,
  openLocalDatabase,
  pendingFileStore,
  type KeyValueStore,
  type LocalDatabase,
  type PendingFileStore,
} from "@/core/db";
import { createDeviceAuth, type DeviceAuth, type StoredCredentials } from "./device-auth";
import { pairLinkInbox } from "./link-inbox";
import { randomLocalId, secureRandom, sha256 } from "./native";
import { createPairingFlow, type PairingFlow, type RedeemCode } from "./pairing";
import { secureCredentialStore } from "./secure-store";
import { LAST_HOUSEHOLD_KEY, LEGACY_SERVER_URL_KEY, parseServerRecord, PUSH_ASKED_KEY, PUSH_CHOICE_KEY, SERVER_RECORD_KEY, type ServerRecord } from "./server-record";

export type BlockReason = "client-too-old" | "server-too-old";

export interface Blocked {
  reason: BlockReason;
  /** Versión del servidor, si se conoce (se enseña en la pantalla de bloqueo). */
  serverVersion?: string;
}

/** Almacenamiento local del servidor emparejado: la base SQLite y los ficheros pendientes de subir. */
export interface LocalStorage {
  db: LocalDatabase;
  files: PendingFileStore;
}

export interface Connection {
  /** `loading` mientras se lee el almacén seguro al arrancar. */
  status: "loading" | "disconnected" | "paired";
  server: ServerRecord | null;
  user: StoredCredentials["user"] | null;
  /** Pantalla bloqueante por incompatibilidad de versiones (RF-NUC-158), o `null`. */
  blocked: Blocked | null;
  /** Aviso que la pantalla de conexión enseña una vez («este dispositivo se ha desvinculado»). */
  notice: "revoked" | null;
  /** Utilidades de consulta con la credencial de dispositivo (`null` sin emparejar). */
  api: ApiQueryUtils | null;
  /** Cliente con la credencial de dispositivo, para llamadas fuera de React Query (`null` sin emparejar). */
  client: ApiClient | null;
  /** Envío con la credencial de dispositivo que no es un `fetch` (subida nativa); `null` sin emparejar. */
  authorized: DeviceAuth["authorized"] | null;
  /** Cabeceras comunes de la aplicación (`X-Fogarr-Client`, `Accept-Language`), para lo que no va por el cliente tipado. */
  requestHeaders: Record<string, string>;
  /** Base local y ficheros pendientes del servidor emparejado (`null` sin emparejar o si no se pudo abrir). */
  storage: LocalStorage | null;
  /** Emparejamiento (flujos A y B). */
  pairing: PairingFlow;
  /** Comprueba un servidor con `meta` y recuerda su nombre para cuando se empareje. */
  probe(url: string): Promise<ProbeResult>;
  block(blocked: Blocked | null): void;
  /** Vuelve a comprobar la compatibilidad del servidor emparejado. */
  recheck(): Promise<void>;
  /** «Desvincular este dispositivo»: avisa al servidor (si puede) y borra todo lo local. */
  unpair(): Promise<{ serverNotified: boolean }>;
  dismissNotice(): void;
}

const ConnectionContext = createContext<Connection | null>(null);

interface Session {
  server: ServerRecord;
  auth: DeviceAuth;
  user: StoredCredentials["user"];
  storage: LocalStorage | null;
}

/**
 * El emparejamiento vive lo que el proceso: un flujo A en curso sobrevive a que el usuario
 * cambie de pantalla mientras está en el navegador. El canje (que guarda las credenciales y
 * cambia el estado) lo aporta el proveedor montado; sin proveedor no hay canje.
 */
const pairingHost: { redeem: RedeemCode | null } = { redeem: null };
const pairing = createPairingFlow({
  random: secureRandom,
  sha256,
  redeem: (input) => {
    if (!pairingHost.redeem) return Promise.reject(new Error("La conexión no está lista"));
    return pairingHost.redeem(input);
  },
});
pairLinkInbox.setReturnHandler((link) => {
  void pairing.handleReturn(link);
});

/** Bloqueo que corresponde a una comprobación de `meta`; `undefined` = no cambia nada. */
function blockedFrom(result: ProbeResult): Blocked | null | undefined {
  if (result.status === "incompatible") return { reason: result.verdict, serverVersion: result.meta.serverVersion };
  if (result.status === "ok") return null;
  // Sin conexión o una respuesta extraña: no se bloquea (se seguirá sin conexión).
  return undefined;
}

/**
 * Conexión con el servidor y credencial del dispositivo (05-clientes-y-api.md, apartado 4).
 * v1 admite un servidor emparejado por instalación; el almacenamiento ya se particiona por
 * `serverId` (credenciales en `expo-secure-store`, base local `fogarr-<serverId>.db`).
 */
export function ConnectionProvider({ children, store = kv }: { children: ReactNode; store?: KeyValueStore }) {
  const queryClient = useQueryClient();
  const locale = useLocale();
  const [status, setStatus] = useState<Connection["status"]>("loading");
  const [session, setSession] = useState<Session | null>(null);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [notice, setNotice] = useState<Connection["notice"]>(null);
  /** Nombre de la instancia y si es `http://` local, por dirección comprobada. */
  const probed = useRef(new Map<string, { meta: ServerMeta; insecureLocal: boolean }>());
  const started = useRef(false);
  /** La base local abierta, para cerrarla antes de borrarla. */
  const storageRef = useRef<LocalStorage | null>(null);

  const identity = useMemo(() => clientIdentity(), []);
  const publicClient = useCallback(
    (serverUrl: string): ApiClient => createPublicApiClient({ serverUrl, identity, locale }),
    [identity, locale],
  );

  const probe = useCallback(async (url: string) => {
    const result = await probeServer(`${url}/api/v1`);
    if (result.status === "ok" || result.status === "incompatible") {
      probed.current.set(url, { meta: result.meta, insecureLocal: url.startsWith("http://") });
    }
    return result;
  }, []);

  /** Negociación de versiones con `meta` (RF-NUC-151 y RF-NUC-158): al arrancar y al emparejar. */
  const checkCompatibility = useCallback(
    async (url: string) => {
      const next = blockedFrom(await probe(url));
      if (next !== undefined) setBlocked(next);
    },
    [probe],
  );

  /**
   * Abre la base local y la carpeta de ficheros pendientes del servidor emparejado, y recupera
   * la caché de consultas guardada en ella antes de que se pinte nada (nivel `cache`). Si la
   * base no se puede abrir, la aplicación sigue sin cola de escrituras ni caché guardada.
   */
  const openStorage = useCallback(
    (server: ServerRecord): LocalStorage | null => {
      storageRef.current?.db.close();
      storageRef.current = null;
      try {
        const storage = { db: openLocalDatabase(server.serverId), files: pendingFileStore(server.serverId) };
        storageRef.current = storage;
        restoreQueryCache(queryClient, storage.db.queryCache);
        return storage;
      } catch {
        return null;
      }
    },
    [queryClient],
  );

  /** Borra TODO lo local de un servidor (salvo las credenciales, que borra `DeviceAuth`). */
  const wipeLocal = useCallback(
    (server: ServerRecord | null) => {
      store.remove(SERVER_RECORD_KEY);
      store.remove(LAST_HOUSEHOLD_KEY);
      store.remove(LEGACY_SERVER_URL_KEY);
      // Avisos push: el servidor ya ha borrado el *token* al desvincular o revocar (RF-NUC-91 a).
      store.remove(PUSH_CHOICE_KEY);
      store.remove(PUSH_ASKED_KEY);
      // Base local (cola de escrituras y caché de consultas; más adelante, réplicas) y ficheros pendientes
      // de subir (RF-NUC-157): se cierra y se borra.
      try {
        storageRef.current?.db.close();
      } catch {
        // Ya estaba cerrada.
      }
      storageRef.current = null;
      if (server) {
        try {
          deleteLocalDatabase(server.serverId);
        } catch {
          // No existe todavía: no hay nada que borrar.
        }
        try {
          deletePendingFiles(server.serverId);
        } catch {
          // No hay carpeta de pendientes.
        }
        try {
          deleteAttachmentImages(server.serverId);
        } catch {
          // No hay imágenes guardadas.
        }
      }
      queryClient.clear();
      setSession(null);
      setBlocked(null);
      setStatus("disconnected");
    },
    [queryClient, store],
  );

  const makeAuth = useCallback(
    (server: ServerRecord): DeviceAuth =>
      createDeviceAuth({
        store: secureCredentialStore(server.serverId),
        refresh: (refreshToken) => publicClient(server.url).core.devices.token({ grant: "refresh_token", refreshToken }),
        // Los fallos de transporte llegan como `NetworkError` (pasajeros para la cola).
        fetch: networkFetch((request, init) => fetch(request, init)),
        onRevoked: () => {
          setNotice("revoked");
          wipeLocal(server);
        },
        onClientTooOld: () => setBlocked({ reason: "client-too-old" }),
      }),
    [publicClient, wipeLocal],
  );

  const redeem = useCallback<RedeemCode>(
    async ({ serverUrl, code, codeVerifier, device }) => {
      const credentials = await publicClient(serverUrl).core.devices.token({
        grant: "pairing_code",
        code,
        ...(codeVerifier ? { codeVerifier } : {}),
        device,
      });
      const known = probed.current.get(serverUrl);
      const server: ServerRecord = {
        url: serverUrl,
        serverId: randomLocalId(),
        instanceName: known?.meta.instanceName ?? serverUrl,
        insecureLocal: known?.insecureLocal ?? serverUrl.startsWith("http://"),
      };
      const auth = makeAuth(server);
      const stored = await auth.adopt(credentials);
      store.set(SERVER_RECORD_KEY, JSON.stringify(server));
      queryClient.clear();
      setNotice(null);
      setBlocked(null);
      setSession({ server, auth, user: stored.user, storage: openStorage(server) });
      setStatus("paired");
      void checkCompatibility(serverUrl);
      return { serverUrl, credentials };
    },
    [checkCompatibility, makeAuth, openStorage, publicClient, queryClient, store],
  );

  useEffect(() => {
    pairingHost.redeem = redeem;
  }, [redeem]);

  useEffect(() => {
    pairLinkInbox.setAcceptQr(status === "disconnected");
  }, [status]);

  // Arranque (una vez): servidor del almacén clave-valor y credenciales del almacén seguro.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      store.remove(LEGACY_SERVER_URL_KEY);
      const server = parseServerRecord(store.get(SERVER_RECORD_KEY));
      if (!server) {
        setStatus("disconnected");
        return;
      }
      const auth = makeAuth(server);
      let loaded = false;
      try {
        loaded = await auth.load();
      } catch {
        loaded = false;
      }
      const user = auth.current()?.user;
      if (!loaded || !user) {
        // Hay servidor pero no credencial (instalación restaurada en otro móvil, almacén
        // borrado): se empieza de cero.
        // Si el almacén seguro fallara al borrar, lo que quede está bajo un `serverId` que
        // nadie volverá a leer (el siguiente emparejamiento usa otro).
        await auth.forget().catch(() => undefined);
        wipeLocal(server);
        return;
      }
      setSession({ server, auth, user, storage: openStorage(server) });
      setStatus("paired");
      await checkCompatibility(server.url);
    })();
  }, [checkCompatibility, makeAuth, openStorage, store, wipeLocal]);

  const recheck = useCallback(async () => {
    if (session) await checkCompatibility(session.server.url);
  }, [checkCompatibility, session]);

  const unpair = useCallback(async () => {
    const current = session;
    if (!current) return { serverNotified: false };
    let serverNotified = false;
    try {
      await createDeviceApiClient({ serverUrl: current.server.url, identity, locale, auth: current.auth }).core.devices.removeCurrent({});
      serverNotified = true;
    } catch {
      serverNotified = false;
    }
    // Igual que al arrancar: un fallo del almacén seguro deja algo que nadie volverá a leer.
    await current.auth.forget().catch(() => undefined);
    wipeLocal(current.server);
    return { serverNotified };
  }, [identity, locale, session, wipeLocal]);

  const api = useMemo(
    () => (session ? createDeviceApi({ serverUrl: session.server.url, identity, locale, auth: session.auth }) : null),
    [identity, locale, session],
  );
  const client = useMemo(
    () => (session ? createDeviceApiClient({ serverUrl: session.server.url, identity, locale, auth: session.auth }) : null),
    [identity, locale, session],
  );

  const requestHeaders = useMemo(() => ({ "X-Fogarr-Client": mobileClientHeader(identity), "Accept-Language": locale }), [identity, locale]);

  const value = useMemo<Connection>(
    () => ({
      status,
      server: session?.server ?? null,
      user: session?.user ?? null,
      blocked,
      notice,
      api,
      client,
      authorized: session?.auth.authorized ?? null,
      requestHeaders,
      storage: session?.storage ?? null,
      pairing,
      probe,
      block: setBlocked,
      recheck,
      unpair,
      dismissNotice: () => setNotice(null),
    }),
    [api, blocked, client, notice, probe, recheck, requestHeaders, session, status, unpair],
  );
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

export function useConnection(): Connection {
  const value = useContext(ConnectionContext);
  if (!value) throw new Error("useConnection: falta <ConnectionProvider>");
  return value;
}
