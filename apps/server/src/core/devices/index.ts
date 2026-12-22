// API pública de `@/core/devices`: emparejamiento y credenciales de la aplicación móvil
// (docs/arquitectura/03-tenancy-y-seguridad.md, apartado 5.2).
// TODO(core/devices): pantalla del historial de seguridad.
export {
  cleanupDevices,
  clearPushToken,
  clientInfoOf,
  createPairing,
  deletePendingPairings,
  exchangeToken,
  hasDevices,
  listDevices,
  removeCurrentDevice,
  removeDevice,
  resolveDeviceAccess,
  revokeUserDevice,
  revokeUserDevices,
  setPushToken,
  type ClientInfo,
  type CreatePairingOptions,
  type DeviceAccess,
  type DeviceCleanupResult,
  type PushTokenOptions,
  type TokenOptions,
} from "./devices.service";
