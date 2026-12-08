/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Versión de la web (la fija `vite.config.ts` a partir de `package.json`). */
  readonly VITE_FOGARR_VERSION: string;
}
