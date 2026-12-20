# Aplicación: conexión, emparejamiento, credenciales y carcasa (primer corte de la fase 3)

- **Estado:** aplicado (PR #34)

## Por qué

El servidor y la web de dispositivos existen (`2026-12-09-dispositivos-y-emparejamiento.md`),
pero la aplicación solo guardaba una dirección y enseñaba un hogar de muestra. Sin conexión,
emparejamiento y credencial, ninguna pantalla de la fase 4 (Listas y Gastos) puede leer datos.

## RF afectados

- RF-NUC-152: se implementa (sin «Probar con el servidor de demostración»: no hay instancia).
- RF-NUC-153 y RF-NUC-154: se implementa la parte de la aplicación. Cambia un criterio de
  RF-NUC-154: el nombre del usuario no se conoce antes del canje; la confirmación enseña la
  instancia y la dirección, y el nombre se ve después («Conectado como Ana»).
- RF-NUC-155: se implementa la parte de la aplicación (almacén seguro, renovación serializada).
- RF-NUC-156: «Desvincular este dispositivo» desde la aplicación.
- RF-NUC-157: parcial; se borran credenciales, servidor, caché de consultas y la base local
  (que aún no abre nadie). No hay cola de escrituras ni imágenes pendientes que borrar.
- RF-NUC-158: se implementa en la aplicación, sin enlaces a la tienda ni a la guía.
- RF-NUC-159: se implementa (módulos sin pantallas nativas, rutas desconocidas, hogar entero).
- Ninguna prioridad cambia.

## Decisiones conservadoras, confirmadas el 2026-12-20

- `MIN_SERVER_REVISION` sube de 1 a **7** (la revisión del emparejamiento): con un servidor
  anterior la aplicación no puede ni vincularse. Ningún servidor anterior se publicó.
- El flujo A en curso vive solo en memoria y caduca a los **10 minutos**; si el sistema mata la
  aplicación mientras el usuario está en el navegador, la vuelta se ignora y hay que repetir.
- Tras una respuesta perdida al renovar, se reintenta con el mismo *token* de refresco a 1, 3 y
  8 segundos, sin pasar de 40 segundos desde el primer intento (la gracia es de 60).
- Un *token* de refresco que el servidor ya no reconoce (401) se trata como revocación.
- «Abrir en la web» abre el navegador del sistema de verdad (`expo-linking`), no una vista
  dentro de la aplicación, para aprovechar la sesión web que ya exista.
- Un QR `fogarr://pair?server=…` abierto por otra aplicación se acepta solo sin emparejar y
  siempre con confirmación; con la aplicación emparejada se ignora.
- Desvincular sin red borra igualmente lo local y avisa de que hay que revocar en la web.

## Alcance

- **Dependencias** (todas en el catálogo y en `01-stack.md`): `expo-camera`, `expo-crypto`,
  `expo-device` y `expo-web-browser`. Cámara sin micrófono.
- **Aplicación, puro y probado**: validación de la dirección y de las rutas de la web, PKCE S256
  y `state` (generador del sistema, comparación en tiempo constante), análisis estricto de
  `fogarr://pair` y del QR con los esquemas zod compartidos, flujo de emparejamiento de un solo
  uso, credencial con renovación serializada y revocación, cliente tipado con
  `X-Fogarr-Client`.
- **Aplicación, nativo**: credenciales en `expo-secure-store`
  (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, una clave por servidor); `+native-intent` entrega los
  enlaces de emparejamiento sin que el código entre en la navegación; pantallas `server`,
  `scan`, `pair`, `incompatible`, `households`, panel, pestañas de los módulos activos con
  permiso, `account` y «Abrir en la web». Desaparece el hogar de muestra.
- **CI**: «La aplicación contra el servidor real» en el trabajo de extremo a extremo.
- **Documentación**: `docs/spec/01-nucleo.md`, `05-clientes-y-api.md`, `02-arquitectura-modular.md`,
  `AGENTS.md`, `CHANGELOG.md` y el `README.md` de la aplicación.

## Fuera de alcance

- Notificaciones y push, subida de adjuntos, cola de escrituras, lectura sin conexión y base
  SQLite local (fase 3, cambios siguientes); pantallas de Gastos y Listas (fase 4).
- EAS Build, TestFlight y Play Console: el mantenedor ha decidido empezar sin cuentas.
- Idioma elegido por el usuario en la aplicación (sigue el del sistema).

## Tareas

- [x] Reglas puras con pruebas: dirección, PKCE, `state`, enlaces, emparejamiento, credencial.
- [x] Almacén seguro, cliente tipado con credencial y proveedor de conexión.
- [x] Pantallas de conexión, QR, confirmación, bloqueo, hogares, panel, pestañas y cuenta.
- [x] Integración contra el servidor compilado (flujos A y B, renovación, revocación).
- [x] `MIN_SERVER_REVISION`, CI, especificación, arquitectura, `AGENTS.md` y `CHANGELOG.md`.

## Verificación

- Unitarias (`jest-expo`) que citan RF-NUC-152 a RF-NUC-159: vector de la RFC 7636, `state`,
  enlaces, vuelta duplicada, N peticiones con 401 y una renovación, respuesta perdida,
  `DEVICE_REVOKED`, 426, `X-Fogarr-Client`, almacén seguro simulado.
- `pnpm --filter @fogarr/mobile test:int`: la aplicación empareja con el servidor real por los
  dos flujos, renueva (también tras perder la respuesta), es revocada y se desvincula.
- `pnpm check`, `pnpm build`, `expo export --platform android` y `expo prebuild`.
- Sin prueba manual en simulador ni emulador: en esta máquina no hay ninguno utilizable.
