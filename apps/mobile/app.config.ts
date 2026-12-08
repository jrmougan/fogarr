import type { ConfigContext, ExpoConfig } from "expo/config";

// Configuración de la aplicación (Android e iOS). Sin `android/` ni `ios/` versionados:
// se generan con `expo prebuild` (flujo CNG) y los cambios nativos van por config plugins.
const IS_DEV = process.env["APP_VARIANT"] === "development";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: IS_DEV ? "fogarr (dev)" : "fogarr",
  slug: "fogarr",
  version: "0.1.0",
  // Enlaces `fogarr://pair?...` del emparejamiento.
  scheme: "fogarr",
  orientation: "portrait",
  // Tema claro u oscuro según el sistema (necesita `expo-system-ui`, instalado).
  userInterfaceStyle: "automatic",
  icon: "./assets/icon.png",
  ios: {
    bundleIdentifier: IS_DEV ? "app.fogarr.mobile.dev" : "app.fogarr.mobile",
    supportsTablet: true,
    infoPlist: {
      // Solo TLS estándar del sistema.
      ITSAppUsesNonExemptEncryption: false,
      NSLocalNetworkUsageDescription: "fogarr se conecta al servidor que tienes instalado en casa.",
      // Los permisos de cámara y de fotos NO se declaran todavía: se añadirán con los
      // plugins de `expo-camera` y `expo-image-picker` cuando esos módulos se instalen
      // (fase 3). Declarar un permiso que la aplicación no usa es motivo de rechazo en
      // la revisión de las tiendas.
    },
  },
  android: {
    package: IS_DEV ? "app.fogarr.mobile.dev" : "app.fogarr.mobile",
    adaptiveIcon: { foregroundImage: "./assets/adaptive-icon.png", backgroundColor: "#b45309" },
  },
  plugins: [
    "expo-router",
    "expo-dev-client",
    "expo-localization",
    "expo-secure-store",
    "expo-sqlite",
    ["expo-splash-screen", { image: "./assets/splash-icon.png", imageWidth: 160, backgroundColor: "#fafaf9" }],
    // Tráfico sin cifrar SOLO hacia redes locales (05-clientes-y-api.md, apartado 7).
    ["expo-build-properties", { android: { usesCleartextTraffic: true } }],
    "./plugins/with-local-network-security.js",
  ],
  experiments: { typedRoutes: false },
  extra: {
    // TODO(mobile): `eas.projectId` al crear el proyecto en EAS (necesario para el token push).
    demoServerUrl: null,
  },
});
