// Piezas nativas del emparejamiento: aleatoriedad y sha256 (`expo-crypto`), datos del
// dispositivo (`expo-device`, `expo-application`) y navegador del sistema (`expo-web-browser`).
import { Platform } from "react-native";
import * as Application from "expo-application";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import { openURL } from "expo-linking";
import { getLocales } from "expo-localization";
import * as WebBrowser from "expo-web-browser";
import { API_REVISION } from "@fogarr/api/revision";
import { DEVICE_NAME_MAX_LENGTH, PAIR_RETURN_TARGET, type DevicePlatform } from "@fogarr/core/kernel";
import type { DeviceInfo } from "@fogarr/core/contract";
import type { RandomBytes, Sha256 } from "./pkce";

/** Generador criptográfico del sistema (SecRandomCopyBytes / SecureRandom). */
export const secureRandom: RandomBytes = (count) => Crypto.getRandomBytes(count);

export const sha256: Sha256 = async (ascii) => {
  const bytes = new Uint8Array(ascii.length);
  for (let index = 0; index < ascii.length; index += 1) bytes[index] = ascii.charCodeAt(index) & 0x7f;
  return new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes));
};

/** Identificador local aleatorio (para particionar el almacenamiento por servidor). */
export function randomLocalId(): string {
  return Crypto.randomUUID().replace(/-/g, "");
}

export function devicePlatform(): DevicePlatform {
  return Platform.OS === "ios" ? "IOS" : "ANDROID";
}

/** Nombre que verá el usuario en `/pair` y en `/account/devices` («Pixel 9»). */
export function deviceName(): string {
  const name = (Device.deviceName ?? Device.modelName ?? "fogarr").replace(/\s+/g, " ").trim();
  return (name.length > 0 ? name : "fogarr").slice(0, DEVICE_NAME_MAX_LENGTH);
}

/** Lo que la aplicación dice de sí misma al canjear (RF-NUC-154). */
export function deviceInfo(): DeviceInfo & { name: string; platform: DevicePlatform } {
  const clip = (value: string | null | undefined) => (value ? value.trim().slice(0, 40) || undefined : undefined);
  const appVersion = clip(Application.nativeApplicationVersion);
  const appBuild = clip(Application.nativeBuildVersion);
  const osVersion = clip(Device.osVersion);
  const locale = getLocales()[0]?.languageTag;
  return {
    name: deviceName(),
    platform: devicePlatform(),
    apiRevision: API_REVISION,
    ...(appVersion ? { appVersion } : {}),
    ...(appBuild ? { appBuild } : {}),
    ...(osVersion ? { osVersion } : {}),
    ...(locale && locale.length >= 2 && locale.length <= 35 ? { locale } : {}),
  };
}

/**
 * Abre `/pair` en el navegador del sistema (ASWebAuthenticationSession en iOS, Custom Tabs
 * en Android; nunca un WebView incrustado) y espera la vuelta a `fogarr://pair`. Devuelve la
 * URL de vuelta o `null` si el usuario cerró el navegador.
 */
export async function openPairSession(pairUrl: string): Promise<string | null> {
  const result = await WebBrowser.openAuthSessionAsync(pairUrl, PAIR_RETURN_TARGET);
  return result.type === "success" ? result.url : null;
}

/**
 * «Abrir en la web»: el navegador del sistema (el de verdad, con la sesión web que el
 * usuario ya tenga), sin credencial del dispositivo en la URL.
 */
export async function openInBrowser(url: string): Promise<void> {
  await openURL(url);
}
