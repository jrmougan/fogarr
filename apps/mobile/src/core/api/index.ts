// API pública de `@/core/api`: clientes tipados de la aplicación sobre el contrato.
import { Platform } from "react-native";
import * as Application from "expo-application";
import { mobileClientHeader, type ClientIdentity } from "./client";

export {
  createDeviceApi,
  createDeviceApiClient,
  createPublicApiClient,
  mobileClientHeader,
  NetworkError,
  networkFetch,
  type AuthenticatedFetch,
  type ClientIdentity,
  type MobileClientOptions,
} from "./client";

/** Versión, compilación y plataforma de ESTA instalación. */
export function clientIdentity(): ClientIdentity {
  const build = Application.nativeBuildVersion ?? undefined;
  return { version: Application.nativeApplicationVersion ?? "0.0.0", os: Platform.OS, ...(build ? { build } : {}) };
}

/** Cabeceras que identifican a la aplicación: `X-Fogarr-Client: mobile/<versión> (<so>; build <n>; api <rev>)`. */
export function clientHeaders(): Record<string, string> {
  return { "X-Fogarr-Client": mobileClientHeader(clientIdentity()) };
}
