import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useTranslations } from "use-intl";
import type { ApiClient } from "@fogarr/api/client";
import { useCoreApi, useServerMeta } from "@fogarr/core/client";
import { PUSH_ASKED_KEY, PUSH_CHOICE_KEY, useConnection } from "@/core/auth";
import { kv } from "@/core/db";
import { configurePresentation, easProjectId, nativePushPort, onOpened, onReceived, onTokenChange, takeLaunchResponse } from "./native";
import { openFromPush } from "./open";
import { createPushRegistration, type PushRegistration, type PushState } from "./registration";

export interface PushControls {
  /** Estado de los avisos en este dispositivo (`unavailable` sin emparejar). */
  state: PushState;
  busy: boolean;
  enable(): Promise<void>;
  disable(): Promise<void>;
}

const UNPAIRED: PushControls = { state: "unavailable", busy: false, enable: async () => {}, disable: async () => {} };
const PushContext = createContext<PushControls>(UNPAIRED);

/** Avisos push de este dispositivo: estado y «Activar» / «Desactivar» (pantalla de la cuenta). */
export function usePush(): PushControls {
  return useContext(PushContext);
}

/**
 * Avisos push (RF-NUC-91): con el dispositivo emparejado, registra el *token* de Expo (pide
 * el permiso la primera vez tras emparejar), lo renueva si el sistema lo cambia y expone
 * activar y desactivar. Va dentro de la conexión y de la API.
 */
export function PushProvider({ children }: { children: ReactNode }) {
  const { status, blocked, client } = useConnection();
  if (status !== "paired" || blocked || !client) return <PushContext.Provider value={UNPAIRED}>{children}</PushContext.Provider>;
  return <ActivePush client={client}>{children}</ActivePush>;
}

function ActivePush({ client, children }: { client: ApiClient; children: ReactNode }) {
  const t = useTranslations();
  const { data: meta } = useServerMeta();
  const available = meta?.features.push === "expo" && easProjectId() !== null;
  const [state, setState] = useState<PushState>("unavailable");
  const [busy, setBusy] = useState(false);

  // Una por emparejamiento (el cliente cambia al emparejar de nuevo) y disponibilidad.
  const registration: PushRegistration = useMemo(
    () =>
      createPushRegistration({
        port: nativePushPort,
        api: {
          setPushToken: (token) => client.core.devices.setPushToken({ token }),
          clearPushToken: () => client.core.devices.clearPushToken({}),
        },
        prefs: kv,
        available: () => available,
        choiceKey: PUSH_CHOICE_KEY,
        askedKey: PUSH_ASKED_KEY,
      }),
    [available, client],
  );

  const channelName = t("core.app.pushChannel");
  useEffect(() => {
    void configurePresentation(channelName).catch(() => undefined);
  }, [channelName]);

  const metaLoaded = meta !== undefined;
  useEffect(() => {
    if (!metaLoaded) return;
    let alive = true;
    void registration.sync({ ask: true }).then((next) => alive && setState(next));
    const subscription = onTokenChange(() => {
      void registration.sync().then((next) => alive && setState(next));
    });
    return () => {
      alive = false;
      subscription.remove();
    };
  }, [metaLoaded, registration]);

  const run = useCallback(async (task: () => Promise<PushState>) => {
    setBusy(true);
    try {
      setState(await task());
    } finally {
      setBusy(false);
    }
  }, []);

  const controls = useMemo<PushControls>(
    () => ({ state, busy, enable: () => run(() => registration.enable()), disable: () => run(() => registration.disable()) }),
    [busy, registration, run, state],
  );
  return <PushContext.Provider value={controls}>{children}</PushContext.Provider>;
}

/**
 * Atiende los avisos tocados (RF-NUC-91 d) y los que llegan con la aplicación abierta (caduca
 * la bandeja y el contador). Se monta en la carcasa de la aplicación emparejada, donde ya hay
 * navegación.
 */
export function usePushOpenHandler(): void {
  const { client } = useConnection();
  const api = useCoreApi();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!client) return;
    let alive = true;
    const open = (data: unknown) =>
      void openFromPush(data, {
        getNotification: (householdId, notificationId) => client.core.notifications.get({ householdId, notificationId }),
        markRead: async (householdId, notificationId) => {
          await client.core.notifications.markRead({ householdId, ids: [notificationId] });
          await queryClient.invalidateQueries({ queryKey: api.notifications.key() });
        },
        navigate: (path) => {
          if (alive) router.push(path as never);
        },
      });
    void takeLaunchResponse()
      .then((data) => data && open(data))
      .catch(() => undefined);
    const opened = onOpened(open);
    const received = onReceived(() => {
      void queryClient.invalidateQueries({ queryKey: api.notifications.key() });
      void queryClient.invalidateQueries({ queryKey: api.households.list.key() });
    });
    return () => {
      alive = false;
      opened.remove();
      received.remove();
    };
  }, [api, client, queryClient]);
}

/** `usePushOpenHandler` como componente, para la carcasa de `(app)`. */
export function PushOpenHandler(): null {
  usePushOpenHandler();
  return null;
}
