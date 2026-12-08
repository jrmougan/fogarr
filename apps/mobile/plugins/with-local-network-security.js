// Config plugin propio: seguridad de red (docs/arquitectura/05-clientes-y-api.md, apartado 7).
//
// iOS: App Transport Security bloquea todo el tráfico sin cifrar salvo el de red local
// (`NSAllowsLocalNetworking`). Nunca se activa `NSAllowsArbitraryLoads`.
//
// Android: el sistema solo permite activar o no el tráfico sin cifrar para toda la
// aplicación (`usesCleartextTraffic`, vía expo-build-properties); la restricción a redes
// locales la aplica la propia aplicación al validar la dirección del servidor
// (`src/core/auth/server-url.ts`).
const { withInfoPlist } = require("expo/config-plugins");

module.exports = function withLocalNetworkSecurity(config) {
  return withInfoPlist(config, (result) => {
    result.modResults.NSAppTransportSecurity = {
      NSAllowsArbitraryLoads: false,
      NSAllowsLocalNetworking: true,
    };
    return result;
  });
};
