// Piezas nativas de los avisos push (`expo-notifications`). Es el ÚNICO sitio de la
// aplicación que importa `expo-notifications`. Nada de aquí registra el *token* ni el
// contenido de un aviso.
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import type { PermissionState, PushPort } from "./registration";

/** Canal de Android al que el servidor envía los avisos (`channelId: "default"`). */
export const ANDROID_CHANNEL_ID = "default";

/**
 * Identificador del proyecto de EAS de esta compilación. Sin él no se puede obtener un *token*
 * de Expo: los avisos no están disponibles (pendiente hasta abrir las cuentas, ver
 * `docs/cambios/2026-12-10-app-notificaciones-y-push.md`).
 */
export function easProjectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  const id = extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function stateOf(status: Notifications.NotificationPermissionsStatus): PermissionState {
  if (status.granted || status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL) return "granted";
  if (status.status === "denied" || status.canAskAgain === false) return "denied";
  return "undetermined";
}

export const nativePushPort: PushPort = {
  getPermission: async () => stateOf(await Notifications.getPermissionsAsync()),
  requestPermission: async () => stateOf(await Notifications.requestPermissionsAsync()),
  async getToken() {
    const projectId = easProjectId();
    if (!projectId) throw new Error("Sin proyecto de EAS: esta compilación no puede recibir avisos");
    return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  },
};

/** Con la aplicación abierta, el aviso se enseña igual (banner y lista), sin sonido. Crea el canal de Android. */
export async function configurePresentation(channelName: string): Promise<void> {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL_ID, { name: channelName, importance: Notifications.AndroidImportance.DEFAULT });
  }
}

export interface Subscription {
  remove(): void;
}

/** El sistema ha cambiado el *token* del dispositivo: hay que volver a registrar el de Expo. */
export function onTokenChange(listener: () => void): Subscription {
  return Notifications.addPushTokenListener(() => listener());
}

/** Llega un aviso con la aplicación abierta. */
export function onReceived(listener: () => void): Subscription {
  return Notifications.addNotificationReceivedListener(() => listener());
}

/** El usuario toca un aviso (con la aplicación abierta o en segundo plano). Devuelve sus datos. */
export function onOpened(listener: (data: unknown) => void): Subscription {
  return Notifications.addNotificationResponseReceivedListener((response) => {
    if (response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) listener(response.notification.request.content.data);
  });
}

/** El aviso que abrió la aplicación desde cerrada, una sola vez. */
export async function takeLaunchResponse(): Promise<unknown> {
  const response = await Notifications.getLastNotificationResponseAsync();
  if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return null;
  await Notifications.clearLastNotificationResponseAsync();
  return response.notification.request.content.data;
}
