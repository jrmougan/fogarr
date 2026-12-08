import packageJson from "../../../package.json";

/** Versión SemVer del servidor (etiquetas de git `v*`). */
export const SERVER_VERSION: string = packageJson.version;
