import type { RuntimeEnv } from "@/core/config";

/**
 * Política de cabeceras de seguridad (03-tenancy-y-seguridad.md, apartado 5.1). La aplica
 * `secureHeaders` de `hono/secure-headers` a TODAS las respuestas: API y estáticos.
 * El middleware añade además `X-Content-Type-Options: nosniff` y retira `X-Powered-By`.
 *
 * Ninguna función de la web depende de un contexto seguro ni de aislamiento entre orígenes:
 * debe funcionar también por `http://` en una red local.
 */
export const securityHeaders = (env: Pick<RuntimeEnv, "isHttps">) => ({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"], // Vite no genera scripts en línea; index.html tampoco los lleva
    styleSrc: ["'self'"],
    styleSrcAttr: ["'unsafe-inline'"], // colores dinámicos y gráficas usan el atributo `style`
    imgSrc: ["'self'", "blob:", "data:"],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  },
  permissionsPolicy: { camera: ["self"] },
  xFrameOptions: "DENY",
  referrerPolicy: "same-origin",
  // HSTS solo si FOGARR_URL es https.
  strictTransportSecurity: env.isHttps ? "max-age=31536000" : false,
});
