import { Platform } from "react-native";
import * as Application from "expo-application";
import { clientHeader, createApiClient, createApiQueryUtils, type ApiQueryUtils } from "@fogarr/api/client";

/** Cabeceras que identifican a la aplicación: `X-Fogarr-Client: mobile/<versión> (<so>; build <n>; api <rev>)`. */
export function clientHeaders(): Record<string, string> {
  const version = Application.nativeApplicationVersion ?? "0.0.0";
  const build = Application.nativeBuildVersion ?? undefined;
  return {
    "X-Fogarr-Client": clientHeader("mobile", version, { os: Platform.OS, ...(build ? { build } : {}) }),
  };
}

/**
 * Cliente tipado de la API para un servidor: el mismo contrato y los mismos hooks que la web.
 *
 * TODO(mobile/auth): cabecera `Authorization: Bearer fgd_a_…` con la credencial de
 * dispositivo, renovación serializada ante 401 y borrado local ante `DEVICE_REVOKED`.
 */
export function createMobileApi(serverUrl: string): ApiQueryUtils {
  return createApiQueryUtils(createApiClient({ baseUrl: `${serverUrl}/api/v1`, headers: clientHeaders }));
}
