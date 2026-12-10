import type { ConfigContext, ExpoConfig } from "expo/config";

// Configuración de la aplicación (Android e iOS). Sin `android/` ni `ios/` versionados:
// se generan con `expo prebuild` (flujo CNG) y los cambios nativos van por config plugins.
const IS_DEV = process.env["APP_VARIANT"] === "development";
// Proyecto de EAS (público, no es un secreto): sin él la aplicación no puede obtener un
// *token* push de Expo y «Avisos en este dispositivo» dice que no están disponibles. Se fija
// al compilar con `EAS_PROJECT_ID` cuando exista el proyecto (pendiente: cuentas de Apple y
// Google, FCM y APNs; docs/cambios/2026-12-10-app-notificaciones-y-push.md).
const EAS_PROJECT_ID = process.env["EAS_PROJECT_ID"]?.trim() || null;

// Un solo texto para la cámara: la piden `expo-camera` (QR de emparejamiento) y
// `expo-image-picker` (fotos de adjuntos) y los dos escriben `NSCameraUsageDescription`.
const CAMERA_PERMISSION = "fogarr usa la cámara para escanear el código QR con el que se vincula a tu servidor y para fotografiar tickets y documentos.";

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
      // La cámara y las fotos las declaran los plugins de `expo-camera` y `expo-image-picker`
      // (más abajo), con el MISMO texto de cámara en los dos.
    },
  },
  android: {
    package: IS_DEV ? "app.fogarr.mobile.dev" : "app.fogarr.mobile",
    adaptiveIcon: { foregroundImage: "./assets/adaptive-icon.png", backgroundColor: "#b45309" },
    // `expo-file-system` pide por defecto el almacenamiento externo, que la aplicación no usa:
    // los ficheros pendientes viven en su propio directorio y la galería es el selector del
    // sistema, sin permiso (pendiente de confirmar en un Android antiguo real).
    blockedPermissions: ["android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE"],
  },
  plugins: [
    "expo-router",
    "expo-dev-client",
    "expo-localization",
    "expo-secure-store",
    "expo-web-browser",
    // Cámara para el QR de emparejamiento (y, más adelante, la pantalla propia de tickets).
    // Sin micrófono: la aplicación no graba vídeo ni audio.
    [
      "expo-camera",
      {
        cameraPermission: CAMERA_PERMISSION,
        microphonePermission: false,
        recordAudioAndroid: false,
        barcodeScannerEnabled: true,
      },
    ],
    // Fotos de adjuntos (RF-NUC-73): cámara del sistema o galería. Sin micrófono.
    [
      "expo-image-picker",
      {
        // Sin permiso de fotos: la galería es el selector del sistema, que no lo necesita.
        photosPermission: false,
        cameraPermission: CAMERA_PERMISSION,
        microphonePermission: false,
      },
    ],
    "expo-sqlite",
    // Avisos push (RF-NUC-91). Canal de Android `default` (el que pide el servidor); en iOS,
    // sin notificaciones en segundo plano ni acciones remotas.
    ["expo-notifications", { defaultChannel: "default", enableBackgroundRemoteNotifications: false }],
    ["expo-splash-screen", { image: "./assets/splash-icon.png", imageWidth: 160, backgroundColor: "#fafaf9" }],
    // Tráfico sin cifrar SOLO hacia redes locales (05-clientes-y-api.md, apartado 7).
    ["expo-build-properties", { android: { usesCleartextTraffic: true } }],
    "./plugins/with-local-network-security.js",
  ],
  experiments: { typedRoutes: false },
  extra: {
    demoServerUrl: null,
    ...(EAS_PROJECT_ID ? { eas: { projectId: EAS_PROJECT_ID } } : {}),
  },
});
