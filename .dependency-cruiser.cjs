// Fronteras entre capas y módulos (docs/arquitectura/02-arquitectura-modular.md, apartado 4).
// Se ejecuta con `pnpm lint:boundaries`: una pasada por aplicación (cada una con su alias
// `@/*`) y otra por los paquetes compartidos.
const MODULES = ["expenses", "lists", "pets", "vehicles", "maintenance"];
const TEST = "\\.test\\.tsx?$";
// Ficheros de herramientas dentro de los paquetes (no son código compartido).
const PACKAGE_TOOLING = ["(^|/)vitest\\.config\\.ts$", TEST, "^packages/[^/]+/src/testing/", "^packages/api/snapshots/"];
const EXTERNAL = "node_modules/";
/** Regex de «cualquier paquete externo salvo estos» (admite subrutas y ámbitos). */
const externalExcept = (allowed) => `node_modules/(?!(${allowed.join("|")})/)`;

// Bibliotecas externas permitidas por capa (02-arquitectura-modular.md, apartado 4.1).
const LIBS_PURE = ["zod", "date-fns", "@date-fns/tz", "@paralleldrive/cuid2"];
const LIBS_CONTRACT = [...LIBS_PURE, "@orpc/contract"];
const LIBS_CLIENT = [
  ...LIBS_CONTRACT,
  "react",
  "@types/react",
  "@tanstack/react-query",
  "@orpc/client",
  "@orpc/openapi-client",
  "@orpc/tanstack-query",
  "react-hook-form",
  "@hookform/resolvers",
  "use-intl",
];

/** Reglas «el módulo X no importa el módulo Y», para una raíz de carpetas de módulo. */
function noCrossModule(name, root, comment) {
  return MODULES.map((id) => ({
    name: `${name}-${id}`,
    severity: "error",
    comment,
    from: { path: `^${root}/${id}/` },
    to: { path: `^${root}/(${MODULES.filter((other) => other !== id).join("|")})/` },
  }));
}

module.exports = {
  forbidden: [
    // ---------------------------------------------------------------- Paquetes compartidos
    {
      name: "packages-no-apps",
      severity: "error",
      comment: "Los paquetes compartidos no importan código de las aplicaciones.",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "packages-no-platform",
      severity: "error",
      comment:
        "packages/** es común a servidor, web y aplicación: sin Hono, oRPC de servidor, Vite, enrutador web, React DOM, React Native, Expo, Kysely, pg ni Better Auth.",
      from: { path: "^packages/" },
      to: {
        path: "node_modules/(hono|@hono|@orpc/server|@orpc/openapi|vite|@tanstack/react-router|react-dom|react-native|expo|expo-[^/]+|kysely|pg|better-auth)/",
      },
    },
    {
      name: "core-package-no-modules",
      severity: "error",
      comment: "@fogarr/core no conoce ni los módulos ni @fogarr/api (que los compone).",
      from: { path: "^packages/core/" },
      to: { path: "^packages/(modules|api)/" },
    },
    {
      name: "module-packages-no-api",
      severity: "error",
      comment: "Un paquete de módulo no importa @fogarr/api.",
      from: { path: "^packages/modules/" },
      to: { path: "^packages/api/" },
    },
    ...noCrossModule("module-package-isolation", "packages/modules", "Un paquete de módulo no importa otro módulo."),
    {
      name: "domain-is-pure",
      severity: "error",
      comment: "domain/ es puro: sin React, sin cliente de la API y sin contrato de rutas.",
      from: { path: "^packages/modules/[^/]+/src/domain/" },
      to: { path: ["node_modules/(react|@tanstack|@orpc/client|@orpc/tanstack-query)/", "^packages/modules/[^/]+/src/client/"] },
    },

    {
      name: "packages-no-node-builtins",
      severity: "error",
      comment: "packages/** no usa módulos `node:` (se ejecuta también en la aplicación móvil).",
      from: { path: "^packages/", pathNot: PACKAGE_TOOLING },
      to: { dependencyTypes: ["core"] },
    },
    // Matriz fina del apartado 4.1: qué puede importar cada capa de los paquetes.
    {
      name: "core-kernel-lib-pure",
      severity: "error",
      comment: "core/kernel y core/lib: solo zod, date-fns, @date-fns/tz y cuid2; de @fogarr/core, solo kernel y lib.",
      from: { path: "^packages/core/src/(kernel|lib)/", pathNot: PACKAGE_TOOLING },
      to: { path: [externalExcept(LIBS_PURE), "^packages/core/src/(?!(kernel|lib)/)"] },
    },
    {
      name: "core-contract-deps",
      severity: "error",
      comment: "core/contract: bibliotecas puras + @orpc/contract; de @fogarr/core, solo kernel, lib y contract.",
      from: { path: "^packages/core/src/contract/", pathNot: PACKAGE_TOOLING },
      to: { path: [externalExcept(LIBS_CONTRACT), "^packages/core/src/(?!(kernel|lib|contract)/)"] },
    },
    {
      name: "core-client-deps",
      severity: "error",
      comment: "core/client: solo las bibliotecas de cliente permitidas.",
      from: { path: "^packages/core/src/client/", pathNot: PACKAGE_TOOLING },
      to: { path: externalExcept(LIBS_CLIENT) },
    },
    {
      name: "core-tokens-i18n-no-deps",
      severity: "error",
      comment: "core/tokens y core/i18n no dependen de nada: ni bibliotecas ni el resto de @fogarr/core.",
      from: { path: "^packages/core/src/(tokens|i18n)/", pathNot: PACKAGE_TOOLING },
      to: { path: [EXTERNAL, "^packages/core/src/(?!(tokens|i18n)/)"] },
    },
    {
      name: "module-domain-deps",
      severity: "error",
      comment: "modules/X/domain: solo zod; de @fogarr/core, kernel y lib; de su paquete, solo domain.",
      from: { path: "^packages/modules/([^/]+)/src/domain/", pathNot: PACKAGE_TOOLING },
      to: {
        path: [
          externalExcept(["zod"]),
          "^packages/core/src/(?!(kernel|lib)/)",
          "^packages/modules/[^/]+/src/(?!domain/)",
        ],
      },
    },
    {
      name: "module-descriptor-deps",
      severity: "error",
      comment: "modules/X/descriptor.ts: solo zod; de @fogarr/core, kernel; de su paquete, domain.",
      from: { path: "^packages/modules/[^/]+/src/descriptor\\.ts$" },
      to: {
        path: [
          externalExcept(["zod"]),
          "^packages/core/src/(?!kernel/)",
          "^packages/modules/[^/]+/src/(?!domain/)",
        ],
      },
    },
    {
      name: "module-contract-deps",
      severity: "error",
      comment: "modules/X/contract: zod y @orpc/contract; de @fogarr/core, kernel, lib y contract; de su paquete, domain y contract.",
      from: { path: "^packages/modules/[^/]+/src/contract/", pathNot: PACKAGE_TOOLING },
      to: {
        path: [
          externalExcept(["zod", "@orpc/contract"]),
          "^packages/core/src/(?!(kernel|lib|contract)/)",
          "^packages/modules/[^/]+/src/(?!(domain|contract)/)",
        ],
      },
    },
    {
      name: "module-client-deps",
      severity: "error",
      comment: "modules/X/client: solo las bibliotecas de cliente permitidas; de su paquete, domain, contract y client.",
      from: { path: "^packages/modules/[^/]+/src/client/", pathNot: PACKAGE_TOOLING },
      to: { path: [externalExcept(LIBS_CLIENT), "^packages/modules/[^/]+/src/(?!(domain|contract|client)/)"] },
    },
    {
      name: "api-package-deps",
      severity: "error",
      comment: "@fogarr/api: solo @orpc/*; de @fogarr/core, kernel y contract; de cada módulo, descriptor y contract.",
      from: { path: "^packages/api/src/", pathNot: PACKAGE_TOOLING },
      to: {
        path: [
          "node_modules/(?!@orpc/)",
          "^packages/core/src/(?!(kernel|contract)/)",
          "^packages/modules/[^/]+/src/(?!(descriptor\\.ts$|contract/))",
        ],
      },
    },

    // ---------------------------------------------------------------- Entre aplicaciones
    {
      name: "server-no-other-apps",
      severity: "error",
      comment: "Las aplicaciones solo comparten código a través de packages/: el servidor no importa la web ni la aplicación.",
      from: { path: "^apps/server/" },
      to: { path: "^apps/(web|mobile)/" },
    },
    {
      name: "web-no-other-apps",
      severity: "error",
      comment: "La web no importa nada del servidor ni de la aplicación: lo único que las une es el contrato.",
      from: { path: "^apps/web/" },
      to: { path: "^apps/(server|mobile)/" },
    },
    {
      name: "mobile-no-other-apps",
      severity: "error",
      comment: "La aplicación no importa nada del servidor ni de la web.",
      from: { path: "^apps/mobile/" },
      to: { path: "^apps/(server|web)/" },
    },
    {
      name: "server-no-ui",
      severity: "error",
      comment:
        "El servidor no contiene interfaz: ni React, ni TanStack, ni Vite, ni React Native/Expo (salvo expo-server-sdk), ni las subrutas /client y /tokens de los paquetes. Sustituye a `server-only`.",
      from: { path: "^apps/server/" },
      to: {
        path: [
          "node_modules/(react|react-dom|@types/react|@tanstack/[^/]+|vite|react-native|expo|expo-(?!server-sdk)[^/]+)/",
          "^packages/(core|modules/[^/]+)/src/(client|tokens)/",
        ],
      },
    },
    {
      name: "server-no-tsx",
      severity: "error",
      comment: "El servidor no tiene ficheros .tsx (scripts/check-boundary-rules.ts lo comprueba además sobre el disco).",
      from: { path: "^apps/server/.+\\.tsx$" },
      to: {},
    },
    {
      name: "web-no-server-libs",
      severity: "error",
      comment: "Prohibido en apps/web: Hono, oRPC de servidor, Kysely, pg, pg-boss, React Native, Expo y Better Auth de servidor.",
      from: { path: "^apps/web/" },
      to: {
        path: "node_modules/(hono|@hono|@orpc/server|@orpc/openapi|kysely|pg|pg-boss|react-native|expo|expo-[^/]+|better-auth)/",
        pathNot: "node_modules/better-auth/(dist/)?(react|client)",
      },
    },
    {
      name: "web-no-node-builtins",
      severity: "error",
      comment: "La web se ejecuta en el navegador: sin módulos `node:` (salvo configuración y pruebas).",
      from: { path: "^apps/web/src/", pathNot: [TEST, "^apps/web/src/testing/"] },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "mobile-no-server-libs",
      severity: "error",
      comment: "Prohibido en apps/mobile: hono, react-dom, vite, @tanstack/react-router, kysely, pg y better-auth.",
      from: { path: "^apps/mobile/" },
      to: { path: "node_modules/(hono|@hono|react-dom|vite|@tanstack/react-router|kysely|pg|better-auth)/" },
    },

    // ---------------------------------------------------------------- Servidor
    {
      name: "server-hono-only-at-the-edge",
      severity: "error",
      comment: "hono solo se importa desde src/main.ts, src/app.ts y core/http: el resto del servidor no conoce el marco HTTP.",
      from: { path: "^apps/server/", pathNot: ["^apps/server/src/(main|app)\\.ts$", "^apps/server/src/core/http/"] },
      to: { path: "node_modules/(hono|@hono)/" },
    },
    {
      name: "server-orpc-only-in-http",
      severity: "error",
      comment:
        "@orpc/server y @orpc/openapi solo se importan desde core/http; los módulos usan el objeto `api`. (Se admite `import type`: el núcleo nombra el tipo del router en el manifiesto.)",
      from: { path: "^apps/server/src/", pathNot: ["^apps/server/src/core/http/", TEST] },
      to: { path: "node_modules/@orpc/(server|openapi)/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "server-core-no-modules",
      severity: "error",
      comment: "El núcleo del servidor no importa módulos ni sus registros: los recibe en el arranque (src/bootstrap.ts).",
      from: { path: "^apps/server/src/core/", pathNot: TEST },
      to: { path: ["^apps/server/src/modules/", "^packages/modules/"] },
    },
    {
      name: "server-core-services-public-api",
      severity: "error",
      comment:
        "Un servicio del núcleo usa a otro solo por su index.ts público (salvo core/db/root.ts, que no se exporta a propósito).",
      from: { path: "^apps/server/src/core/([^/]+)/" },
      to: {
        path: "^apps/server/src/core/[^/]+/.+",
        pathNot: [
          "^apps/server/src/core/$1/",
          "^apps/server/src/core/[^/]+/index\\.ts$",
          "^apps/server/src/core/db/root\\.ts$",
          "^apps/server/src/core/testing/",
        ],
      },
    },
    {
      name: "server-entry-only-registry",
      severity: "error",
      comment: "main.ts, app.ts y bootstrap.ts solo conocen los registros (modules/*.ts), no el interior de los módulos.",
      from: { path: "^apps/server/src/(main|app|bootstrap)\\.ts$" },
      to: { path: ["^apps/server/src/modules/[^/]+/", "^packages/modules/"] },
    },
    ...noCrossModule("server-module-isolation", "apps/server/src/modules", "Un módulo no importa otro módulo: se comunican por eventos y servicios del núcleo."),
    {
      name: "server-modules-no-foreign-package",
      severity: "error",
      comment: "Un módulo del servidor solo importa SU paquete compartido, y no @fogarr/api.",
      from: { path: "^apps/server/src/modules/([^/]+)/" },
      to: { path: ["^packages/modules/", "^packages/api/"], pathNot: "^packages/modules/$1/" },
    },
    {
      name: "server-modules-no-registry",
      severity: "error",
      comment: "Los módulos no importan los registros.",
      from: { path: "^apps/server/src/modules/[^/]+/" },
      to: { path: "^apps/server/src/modules/[^/]+\\.ts$" },
    },
    {
      name: "server-modules-core-public-api",
      severity: "error",
      comment: "Un módulo usa los servicios del núcleo solo por su index.ts público.",
      from: { path: "^apps/server/src/modules/" },
      to: { path: "^apps/server/src/core/[^/]+/.+", pathNot: "^apps/server/src/core/[^/]+/index\\.ts$" },
    },
    {
      name: "root-db-only-in-core",
      severity: "error",
      comment: "El Kysely sin acotar solo se importa desde core/**, src/bootstrap.ts y scripts/**.",
      from: { pathNot: "^apps/server/(src/core|src/bootstrap\\.ts$|scripts)/?" },
      to: { path: "^apps/server/src/core/db/root\\.ts$" },
    },
    {
      name: "server-pg-only-in-db",
      severity: "error",
      comment:
        "El controlador `pg` solo se importa desde core/db y scripts/** (migraciones, arranque): nadie más abre conexiones propias, que se saltarían el cliente acotado por hogar.",
      from: { path: "^apps/server/", pathNot: ["^apps/server/src/core/db/", "^apps/server/scripts/"] },
      to: { path: "node_modules/(pg|pg-pool)/" },
    },

    // ---------------------------------------------------------------- Web
    {
      name: "web-core-no-modules",
      severity: "error",
      comment: "El núcleo de la web no importa módulos ni su registro: lo recibe de main.tsx y router.ts (contexto del enrutador).",
      from: { path: "^apps/web/src/(core|ui)/", pathNot: TEST },
      to: { path: ["^apps/web/src/modules/", "^packages/modules/"] },
    },
    {
      name: "web-ui-is-leaf",
      severity: "error",
      comment: "ui/** (sistema de diseño) solo usa kernel, lib y tokens de @fogarr/core y core/i18n.",
      from: { path: "^apps/web/src/ui/" },
      to: {
        path: [
          "^apps/web/src/(core|modules|routes)/",
          "^packages/api/",
          "^packages/modules/",
          "^packages/core/src/(contract|client)/",
        ],
        pathNot: "^apps/web/src/core/i18n/index\\.ts$",
      },
    },
    {
      name: "web-core-services-public-api",
      severity: "error",
      comment: "Un servicio del núcleo de la web usa a otro solo por su index.ts público.",
      from: { path: "^apps/web/src/core/([^/]+)/" },
      to: {
        path: "^apps/web/src/core/[^/]+/.+",
        pathNot: ["^apps/web/src/core/$1/", "^apps/web/src/core/[^/]+/index\\.ts$"],
      },
    },
    {
      name: "web-modules-core-public-api",
      severity: "error",
      comment: "Un módulo de la web (y las rutas) usa los servicios del núcleo solo por su index.ts público.",
      from: { path: "^apps/web/src/(modules|routes)/" },
      to: { path: "^apps/web/src/core/[^/]+/.+", pathNot: "^apps/web/src/core/[^/]+/index\\.ts$" },
    },
    ...noCrossModule("web-module-isolation", "apps/web/src/modules", "Un módulo no importa otro módulo."),
    {
      name: "web-modules-no-foreign-package",
      severity: "error",
      comment: "Un módulo de la web solo importa SU paquete compartido, y no @fogarr/api.",
      from: { path: "^apps/web/src/modules/([^/]+)/" },
      to: { path: ["^packages/modules/", "^packages/api/"], pathNot: "^packages/modules/$1/" },
    },
    {
      name: "web-registry-only-from-entry",
      severity: "error",
      comment: "El registro de módulos solo lo importan main.tsx y router.ts; el resto lo recibe por el contexto del enrutador.",
      from: { path: "^apps/web/src/", pathNot: ["^apps/web/src/(main\\.tsx|router\\.ts)$", TEST, "^apps/web/src/testing/"] },
      to: { path: "^apps/web/src/modules/[^/]+\\.ts$" },
    },
    {
      name: "web-routes-only-pages",
      severity: "error",
      comment: "routes/** son ficheros finos: de un módulo solo importan `pages` (y esquemas de `domain` para validateSearch); no importan @fogarr/api.",
      from: { path: "^apps/web/src/routes/" },
      to: {
        path: ["^apps/web/src/modules/[^/]+/(?!pages/)", "^packages/modules/[^/]+/src/(?!domain/)", "^packages/api/"],
      },
    },

    // ---------------------------------------------------------------- Aplicación
    {
      name: "mobile-core-no-modules",
      severity: "error",
      comment: "El núcleo de la aplicación no importa módulos ni su registro: lo recibe del _layout raíz.",
      from: { path: "^apps/mobile/src/(core|ui)/", pathNot: TEST },
      to: { path: ["^apps/mobile/src/modules/", "^packages/modules/"] },
    },
    {
      name: "mobile-ui-is-leaf",
      severity: "error",
      comment: "ui/** solo usa kernel, lib y tokens de @fogarr/core y core/i18n.",
      from: { path: "^apps/mobile/src/ui/" },
      to: {
        path: ["^apps/mobile/src/core/", "^packages/api/", "^packages/core/src/(contract|client)/"],
        pathNot: "^apps/mobile/src/core/i18n/",
      },
    },
    {
      name: "mobile-core-services-public-api",
      severity: "error",
      comment: "Un servicio del núcleo de la aplicación usa a otro solo por su index.ts público.",
      from: { path: "^apps/mobile/src/core/([^/]+)/" },
      to: {
        path: "^apps/mobile/src/core/[^/]+/.+",
        pathNot: ["^apps/mobile/src/core/$1/", "^apps/mobile/src/core/[^/]+/index\\.ts$"],
      },
    },
    {
      name: "mobile-modules-core-public-api",
      severity: "error",
      comment: "Un módulo de la aplicación usa los servicios del núcleo solo por su index.ts público.",
      from: { path: "^apps/mobile/src/modules/" },
      to: { path: "^apps/mobile/src/core/[^/]+/.+", pathNot: "^apps/mobile/src/core/[^/]+/index\\.ts$" },
    },
    ...noCrossModule("mobile-module-isolation", "apps/mobile/src/modules", "Un módulo no importa otro módulo."),
    {
      name: "mobile-modules-no-foreign-package",
      severity: "error",
      comment: "Un módulo de la aplicación solo importa SU paquete compartido, y no @fogarr/api.",
      from: { path: "^apps/mobile/src/modules/([^/]+)/" },
      to: { path: ["^packages/modules/", "^packages/api/"], pathNot: "^packages/modules/$1/" },
    },
    {
      name: "mobile-modules-no-registry",
      severity: "error",
      comment: "Los módulos no importan los registros.",
      from: { path: "^apps/mobile/src/modules/[^/]+/" },
      to: { path: "^apps/mobile/src/modules/[^/]+\\.ts$" },
    },
    {
      name: "mobile-app-only-screens",
      severity: "error",
      comment: "app/** solo importa las pantallas de los módulos.",
      from: { path: "^apps/mobile/src/app/" },
      to: { path: "^apps/mobile/src/modules/[^/]+/(?!screens/)" },
    },

    // ---------------------------------------------------------------- General
    {
      name: "not-to-unresolvable",
      severity: "error",
      comment: "Toda importación debe resolverse (un paquete sin instalar o una ruta que no existe).",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "no-non-package-json",
      severity: "error",
      comment:
        "Un paquete solo importa dependencias declaradas en su package.json (regla 4.4.5). Con `nodeLinker: hoisted` " +
        "Node las resolvería igualmente; esta regla lo impide.",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      name: "no-circular",
      severity: "error",
      comment: "Sin dependencias circulares.",
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } },
    },
  ],
  options: {
    doNotFollow: { path: ["node_modules"] },
    // OJO: solo los `dist` PROPIOS. Un patrón genérico `dist/` excluiría también los paquetes
    // externos que publican en `dist/` (hono, @orpc/*…) y dejaría sin efecto sus reglas.
    exclude: { path: ["\\.expo/", "^apps/[^/]+/dist/", "^scripts/boundary-fixtures/", "^scripts/spec-fixtures/"] },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"],
    },
  },
};
