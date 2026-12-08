// Metro para el monorepo: los paquetes compartidos (`packages/*`) se consumen como código
// fuente TypeScript. Desde el SDK 52, `expo/metro-config` detecta el workspace de pnpm y
// configura `watchFolders` y `nodeModulesPaths`; aquí solo se activan los `exports` de
// los package.json (subrutas `@fogarr/core/kernel`, `@fogarr/module-x/descriptor`…).
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
config.resolver.unstable_enablePackageExports = true;

module.exports = config;
