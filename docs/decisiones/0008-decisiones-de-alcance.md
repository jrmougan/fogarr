# 0008 — Decisiones de alcance: RLS, Hono, corte del MVP, hogares efímeros, momento de apagar killbill, push y proyecto abierto

- **Estado:** decidido por el mantenedor.
- **Fecha:** 2026-12-08
- **Ámbito:** ocho respuestas a preguntas que estaban abiertas en [`docs/spec/99-preguntas-abiertas.md`](../spec/99-preguntas-abiertas.md). Cambian prioridades de requisitos, la hoja de ruta y dos ficheros de comunidad. No cambian el contenido de ningún requisito, el contrato de la API ni el código.
- **Origen:** las preguntas AR-5, AR-1, G-1, V-2, V-3, M-2 (en parte), G-2, M-1, V-9, V-4 y FT-2.
- **Cierra:** la decisión abierta del apartado 6 de [`0005`](./0005-capa-de-datos-kysely.md) (RLS) y la confirmación de rama que [`0003`](./0003-servidor-hono-y-web-vite.md) dejaba pendiente (Hono).

> **Modificado en parte por [`0014`](./0014-nucleo-amplio-y-hoja-de-ruta.md) (2026-12-20).** Ya no valen tal como están escritos tres puntos: el **servidor MCP** (1.3) sigue siendo v1, pero se construye en la fase 6a, antes de los módulos nuevos; el **momento de apagar killbill** (1.6) deja de ser el final de la fase 4 y pasa a ser un hito propio, sin fecha; y el **orden de las tiendas** (3.1): la fase 5 va después de la 6. El texto de abajo se conserva como se decidió el 2026-12-08.

Este registro recoge lo decidido y lo que se sigue de ello. Solo se anota un motivo cuando consta en la documentación; donde no consta, figura la decisión sin más.

## 1. Decisiones

### 1.1 RLS de PostgreSQL: políticas escritas, sin exigirlas (AR-5)

Las políticas de seguridad a nivel de fila se escriben en las migraciones desde ya. El servidor sigue con **un único rol de base de datos** y no las activa como barrera: quien instala no nota nada. Activarlas más adelante debe ser un cambio pequeño.

- Cada migración que cree una tabla de hogar incluye su política. Criterio en [`03-tenancy-y-seguridad.md`](../arquitectura/03-tenancy-y-seguridad.md), apartado 4, y regla en [`04-convenciones.md`](../arquitectura/04-convenciones.md), apartado 5.
- Hoy **no existe ninguna política** en las migraciones. Las de las tablas ya creadas y la forma exacta (nombres, variable de sesión, cómo quedan inactivas con un solo rol, comprobación automática) llegan con el cambio de autenticación web ([`docs/cambios/2026-12-08-autenticacion-web.md`](../cambios/2026-12-08-autenticacion-web.md)), cuya pregunta bloqueante queda respondida.
- RLS sigue **sin ser una capa con la que se cuente**: el aislamiento lo dan el cliente acotado, las claves foráneas compuestas y las pruebas. Activar las políticas (segundo rol, exigirlas) será otra decisión, con su registro.

### 1.2 Hono: se queda la 5.0.0 (AR-1)

Coincide con lo que arquitectura había aplicado en el esqueleto (`01-stack.md`, apartado 2.2). El repliegue a `hono` 4.13.24 sigue documentado como salida ante un defecto de la 5.0.x, no como alternativa abierta. La excepción de antigüedad mínima de publicación de `pnpm-workspace.yaml` sigue venciendo con el resto del bloque (`01-stack.md`, apartado 7.1).

### 1.3 Corte del MVP de Gastos (G-1, V-2)

Bajan del MVP a **v1**:

- el **servidor MCP para agentes** y sus herramientas;
- **«pasar a compartido»** y **«cerrar para liquidar»**.

Se quedan en el MVP la importación CSV del banco, la exportación y la analítica.

### 1.4 Hogares efímeros con invitados: aplazados (V-3, M-2 en parte)

Quedan fuera del MVP. Los espacios efímeros que existan en killbill se migran como hogares normales archivados.

### 1.5 Liquidaciones de 0 € y «Archivar historial»: se descartan (G-2)

No se migran ni existen en fogarr; el importador las lista en su informe. Era ya el comportamiento especificado por defecto (no mueven ningún saldo, así que la paridad contable no cambia); la decisión lo confirma.

### 1.6 Momento de apagar killbill: cuando exista la aplicación móvil con Listas y Gastos (M-1)

No al terminar la web. killbill sigue en producción hasta el final de la fase «Aplicación: Listas y Gastos» (fase 4), y la migración de datos definitiva se hace entonces. Antes puede haber migraciones de ensayo.

### 1.7 Avisos push: activos con contenido genérico por defecto (V-9)

Era el valor por defecto de `05-clientes-y-api.md`, apartado 5.4, elegido allí para que el texto de los avisos no pase por Expo, Google y Apple; la decisión lo confirma. `FOGARR_PUSH=off` y `FOGARR_PUSH_CONTENT=full` siguen siendo ajustes de cada instancia.

### 1.8 Proyecto de código abierto (FT-2, V-4)

- Se **retira la exigencia de DCO** (`Signed-off-by`) de `CONTRIBUTING.md` hasta que haya colaboradores externos.
- Se **confirma la licencia AGPL-3.0-or-later con el permiso adicional para tiendas**. La revisión legal del permiso queda como tarea antes de aceptar contribuciones externas.

## 2. Cambios de prioridad en `docs/spec`

Ningún requisito se renumera, se borra ni cambia de texto: solo cambia su prioridad, anotada donde se define con la referencia a este registro.

| Requisito | Antes | Ahora | Decisión |
|---|---|---|---|
| RF-NUC-143 Servidor MCP | MVP | v1 | 1.3 |
| RF-NUC-144 Herramientas por módulo y por hogar | MVP | v1 | 1.3 |
| RF-NUC-145 Herramientas del núcleo | MVP | v1 | 1.3 |
| RF-NUC-147 Pruebas de extremo a extremo de cada herramienta | MVP | v1 | 1.3 |
| RF-GAS-58 Herramientas MCP | MVP (paridad) / v1 (resto) | v1 | 1.3 |
| RF-LIS-31 Herramientas MCP | MVP | v1 | 1.3 |
| RF-GAS-08 Pasar un gasto personal a un hogar compartido | MVP | v1 | 1.3 |
| RF-GAS-42 Cerrar para liquidar | MVP | v1 | 1.3 |
| RF-NUC-27 Caducidad de efímeros | v1 | futuro | 1.4 |
| RF-NUC-50 Entrada de invitados | v1 | futuro | 1.4 |
| RF-NUC-51 Regenerar el enlace de recuperación | v1 | futuro | 1.4 |
| RF-NUC-52 Convertir invitado en cuenta | v1 | futuro | 1.4 |
| RF-NUC-53 Confinamiento del invitado | v1 | futuro | 1.4 |

Recuento de `pnpm spec:check` (requisitos funcionales, 439 en total):

| | MVP | v1 | futuro |
|---|---|---|---|
| Antes | 230 | 153 | 56 |
| Después | 222 | 156 | 61 |

Por módulo: núcleo, de 63 / 66 / 7 a 59 / 65 / 12; Gastos, de 54 / 9 / 8 a 51 / 12 / 8; Listas, de 19 / 15 / 8 a 18 / 16 / 8. Las cifras de `0007`, apartado 4, son las de antes de este registro.

No cambian de prioridad, aunque les afecte: RF-NUC-21 (el tipo `EPHEMERAL` deja de ser creable; el resto del requisito sigue en el MVP), RF-NUC-29 y RF-LIS-37 (ya eran «futuro»), y RF-NUC-140 (las claves de API siguen en el MVP porque autentican también la API REST).

## 3. Consecuencias

### 3.1 Hoja de ruta (decisión 1.6)

La numeración de fases no cambia; cambia qué significa cerrar dos de ellas (`00-vision-y-alcance.md`, apartados 7.1, 8 y 9; `05-clientes-y-api.md`, apartado 8.1; `07-migracion-desde-killbill.md`, apartados 9 y 12).

- **La web de fogarr deja de ser el hito en que se sustituye a killbill.** El MVP (fases 0 a 2) pasa a ser «la web con paridad funcional», no «la versión con la que se apaga killbill».
- **Fase 2**: se cierra con CE-03 a CE-06 y CE-08, y con CE-01 y CE-02 cumplidos en una **migración de ensayo** sobre una copia de producción. killbill sigue en producción.
- **Fase 4**: además de CE-18 y CE-19, incluye la **migración definitiva** (CE-01 y CE-02 otra vez, ahora sobre los datos reales) y el apagado de killbill.
- **CE-07** (30 días usando solo fogarr) empieza a contar en el corte, al final de la fase 4, y no bloquea la fase 5.
- **CE-03** (paridad funcional) deja fuera de su lista los flujos aplazados o descartados por este registro.
- El corte **no espera a las tiendas** (fase 5): la aplicación se instala por TestFlight, por la prueba interna de Google Play o con el APK.
- Entre la fase 2 y el final de la 4 hay dos sistemas: killbill, que es la fuente de verdad, y fogarr, que se prueba con migraciones de ensayo repetibles. No hay periodo de «solo la web de fogarr en el móvil», así que quedan sin objeto la pregunta L-3 y el riesgo R-20 tal como estaba escrito.

Efectos que conviene tener presentes:

- **Las cuentas de desarrollador de Apple y Google pasan a estar en el camino para apagar killbill.** Sin ellas no hay TestFlight ni prueba interna. La pregunta V-8 (personales o de organización) **sigue abierta**.
- **El primer hito con valor real para el usuario se retrasa** de la fase 2 al final de la fase 4.
- **killbill debe seguir manteniéndose** mientras duran las fases 3 y 4, y cualquier cambio en su esquema obliga a repetir los ensayos (riesgo R-13 de `07`).
- **En el corte no existirá nada de lo que ha bajado a v1** salvo que se adelante: ni agentes MCP, ni «pasar a compartido», ni «cerrar para liquidar». `02-gastos.md`, apartado 10.3, entrega los requisitos v1 de Gastos en la fase 6 y siguientes, es decir, después del corte; el servidor MCP del núcleo no tiene fase asignada en la hoja de ruta.

### 3.2 Publicación del repositorio

Ningún documento del repositorio fija cuándo se hace público: la pregunta FT-3 sigue abierta. Al tomar estas decisiones se indicó que la publicación estaba condicionada a apagar killbill; esa condición no está escrita en ningún otro documento. De mantenerse, **ya no se cumple al final de la fase 2, sino al final de la fase 4**, y la publicación se retrasa en la misma medida; publicar antes exige decidirlo aparte.

Publicar el repositorio y aceptar contribuciones son cosas distintas. Antes de **aceptar la primera contribución externa** hay que tener hechas dos cosas que este registro deja pendientes: la revisión legal del permiso adicional para tiendas y la forma de acreditar el origen de las contribuciones (volver al DCO, con comprobación en el CI, u otra fórmula).

### 3.3 Dentro del MVP (decisión 1.3)

- **«Cerrar para liquidar» en v1.** El núcleo sigue pudiendo pasar un hogar a `SETTLING` en el MVP (RF-NUC-25) y Gastos sigue bloqueando las escrituras (RF-GAS-09), pero las liquidaciones del plan no se crean solas hasta v1: se declaran a mano (RF-GAS-37).
- **«Pasar a compartido» en v1.** Un gasto personal no se puede mover a un hogar compartido en el MVP. La tabla `expenses_import_tombstone` existe igualmente desde el MVP, porque la migración la rellena y la importación de CSV la consulta.
- **MCP en v1.** `/api/mcp` responde 404 hasta entonces. Los criterios de RF-NUC-140, RF-NUC-57 y RF-NUC-58 que nombran MCP se entregan con el servidor MCP. En el corte los agentes de killbill dejan de funcionar sin sustituto (riesgo R-16 de `07`, aceptado). La pregunta N-9 (qué cliente MCP se usa y si hace falta OAuth) sigue abierta, ya sin urgencia.

### 3.4 Hogares efímeros (decisión 1.4)

- En las especificaciones, «aplazados» se ha concretado como prioridad **«futuro»** (sin fecha), que es la alternativa que planteaban las preguntas V-3 y la número 4 de `01-nucleo.md`.
- «Hogares normales archivados» se ha concretado como hogares **`GROUP` en estado `ARCHIVED`**: `GROUP` es el tipo sin vida doméstica común, con los mismos módulos y el mismo tope de miembros que tenía el espacio efímero. Sus invitados pasan a `LIMITED` (la regla que `07` ya aplicaba a un invitado fuera de un hogar efímero), `expiresAt` no se conserva y cada hogar convertido se lista con el aviso nuevo `A-EPHEMERAL-ARCHIVED`. Un `OWNER` puede reabrirlo como `GROUP`.
- Un espacio efímero que estuviera activo y con deudas en killbill queda de solo lectura tras migrar; sus saldos se conservan y entran en la verificación.
- El tipo `EPHEMERAL`, el rol `GUEST`, las columnas `expiresAt`, `isGuest` y `guestTokenHash`, la clase de invitación `GUEST` y la variable `FOGARR_EPHEMERAL_ENABLED` **siguen en el esquema, en el kernel y en el contrato como reservados**. Este registro no toca código: el esqueleto todavía lee esa variable y la anuncia en `meta.features.ephemeral`. Dejarla sin efecto es trabajo del cambio que implemente los hogares.
- Quedan sin objeto, mientras dure el aplazamiento, las preguntas N-5, G-17 y L-9 (qué pueden hacer los invitados).

### 3.5 Lo que sigue abierto

Este registro no cierra: las cuentas de desarrollador (V-8), el resto de M-2 (si se migran los espacios archivados no efímeros), N-9, FT-3, ni ninguna otra pregunta de `99-preguntas-abiertas.md` que no figure en su grupo 12.

## 4. Documentos actualizados

- `docs/spec`: `00` (alcance, hoja de ruta, criterios de éxito, dudas), `01` (prioridades y corte), `02` (prioridades, corte, matriz de paridad, orden de entrega), `03` (prioridad de RF-LIS-31), `04` y `06` (pregunta sobre el push), `07` (momento del corte, espacios efímeros, plan y riesgos) y `99` (preguntas cerradas, tabla de las diez y grupo «Resueltas»).
- `docs/arquitectura`: `01-stack` (Hono), `02` (MCP), `03` (RLS, efímeros, licencia, DCO), `04` (regla de las migraciones) y `05` (MCP, push, orden de construcción, decisiones abiertas).
- `docs/cambios/2026-12-08-autenticacion-web.md`: pregunta bloqueante respondida; alcance con las políticas RLS y sin invitados ni efímeros.
- `CONTRIBUTING.md`, `LICENSE-APP-STORE.md`, `README.md`, `AGENTS.md` y los `README.md` de los módulos de Gastos y Listas.

Sin tocar, por ser registros cerrados: `0001` a `0007` (el apartado 6 de `0005` y los recuentos de `0007` reflejan el estado anterior a este registro) y `docs/killbill/`.

No se ha escrito una propuesta en `docs/cambios` para este cambio, aunque modifica prioridades de `docs/spec`: es solo documentación y este registro hace de constancia del porqué.
