// Pruebas de la aplicación con jest-expo. No necesitan servidor ni emulador.
// Las de integración (`*.int.test.ts`, contra un servidor real) van aparte: `jest.int.config.js`.
module.exports = {
  preset: "jest-expo",
  testMatch: ["<rootDir>/src/**/*.test.ts", "<rootDir>/src/**/*.test.tsx"],
  testPathIgnorePatterns: ["/node_modules/", "\\.int\\.test\\.tsx?$"],
  moduleNameMapper: { "^@/(.*)$": "<rootDir>/src/$1" },
  // oRPC se publica como ESM (`.mjs`): se transforma con Babel igual que el resto.
  transform: { "\\.mjs$": "babel-jest" },
  // Los paquetes del monorepo se publican como TypeScript: hay que transformarlos.
  transformIgnorePatterns: [
    "node_modules/(?!((jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|expo-.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|standard-navigation|react-native-svg|lucide-react-native|use-intl|intl-messageformat|@formatjs/.*|icu-minify|@orpc/.*|@standard-schema/.*|@tanstack/.*|@fogarr/.*|@paralleldrive/.*|@noble/.*))",
  ],
};
