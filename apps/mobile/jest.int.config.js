// Pruebas de integración de la aplicación (`pnpm --filter @fogarr/mobile test:int`): el código
// de conexión, emparejamiento y credenciales de la aplicación (sin React Native) contra el
// SERVIDOR REAL compilado, arrancado como proceso aparte. Necesitan `pnpm build` y un
// PostgreSQL en `DATABASE_URL` (se migra al empezar). Sin `DATABASE_URL` se saltan, salvo en CI.
const base = require("./jest.config.js");

module.exports = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/src/**/*.int.test.ts"],
  moduleNameMapper: base.moduleNameMapper,
  transform: { "\\.[cm]?[jt]sx?$": "babel-jest" },
  transformIgnorePatterns: base.transformIgnorePatterns,
  testTimeout: 60_000,
};
