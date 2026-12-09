// API pública de `@/core/devices`: emparejamiento y credenciales de la aplicación móvil
// (docs/arquitectura/03-tenancy-y-seguridad.md, apartado 5.2).
// TODO(core/devices): *token* push (`…/current/push-token`), revocación por el administrador
// de la instancia y pantalla del historial de seguridad.
export {
  cleanupDevices,
  clientInfoOf,
  createPairing,
  exchangeToken,
  listDevices,
  removeCurrentDevice,
  removeDevice,
  resolveDeviceAccess,
  revokeUserDevices,
  type ClientInfo,
  type CreatePairingOptions,
  type DeviceAccess,
  type DeviceCleanupResult,
  type TokenOptions,
} from "./devices.service";
