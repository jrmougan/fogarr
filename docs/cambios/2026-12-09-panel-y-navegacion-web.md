# Navegación, panel de inicio y tema de la web (cierre del MVP del núcleo en la web)

- **Estado:** aplicado (PR #26)

## Por qué

Último cambio de la fase 1. La web pintaba la misma fila de enlaces en móvil y escritorio,
el panel caía entero si fallaba un widget y el tema solo seguía al sistema. Cinco
requisitos MVP del núcleo seguían sin ninguna prueba que los citara.

## RF afectados

- RF-NUC-62: se implementa en la web; su criterio precisa qué lleva «Más» hoy y cuándo se
  pinta una entrada `secondary`.
- RF-NUC-64: se implementan (b), (c), (d) y (e) en la web y, de (a), solo «Actividad
  reciente»; el requisito precisa cuándo llegan los otros dos widgets.
- RF-NUC-69: se implementa el tema en la web (el idioma ya estaba).
- RF-NUC-01: no cambia; se añaden las pruebas que lo citan.
- RF-NUC-06: solo (a), la web. Se retira el manifiesto de instalación para cumplirlo.
- RF-NUC-164: lo usa por primera vez una pantalla (el widget de actividad).
- RF-NUC-36 (v1), RF-NUC-04 (v1), RF-NUC-65 y RF-NUC-66 (v1): no entran.

## Decisiones conservadoras, confirmadas el 2026-12-20

Se continuó sin revisión previa:

- [x] **Se retira `manifest.webmanifest`**. RF-NUC-06 (a) y `00-vision-y-alcance.md` dicen
  que la web no lleva manifiesto de instalación; `01-stack.md`, `04-convenciones.md` y
  `05-clientes-y-api.md` decían que era instalable. Manda la especificación; se corrigen
  los tres documentos. Reponerlo es deshacer un fichero y una línea.
- [x] **El tema se guarda en el navegador** (`fogarr_theme`), no en la cuenta: no hay
  columna para él y añadirla tocaría esquema y contrato.
- [x] **El tema lo aplica `public/theme.js`, un script externo y bloqueante** en el
  `<head>`: la CSP prohíbe los scripts en línea. Cuesta una petición pequeña y revalidada
  antes del primer pintado; a cambio no hay parpadeo.
- [x] **Las entradas `secondary` no se pintan hasta que exista su pantalla**
  (`SECONDARY_ROUTES`, hoy vacío): un enlace a «no encontrado» es peor que no tenerlo.
- [x] **«Más» no lleva «Calendario» ni «Actividad»**: no hay pantallas. La actividad se ve
  solo en el widget.
- [x] **«Actividad reciente» va detrás de los widgets de los módulos** (`order` 900) y
  exige `core.activity.read`.
- [x] **Sin módulos activos, el panel sigue pintando los widgets del núcleo** bajo el
  estado vacío, y el enlace a «Módulos» solo lo ve quien puede gestionarlos.
- [x] **El corte entre móvil y escritorio lo hace la hoja de estilos** (1024 px): las dos
  navegaciones están en el DOM y una está oculta.

## Alcance

- **Contrato y esquema**: no se tocan.
- **Paquete compartido**: textos `core.nav.*`, `core.theme.*`, `core.widget.*` y
  `core.dashboard.*` (`es`, `gl` y `en`).
- **Servidor**: solo pruebas (RF-NUC-01; un fichero de la raíz de la web se sirve sin caché
  inmutable).
- **Web**: `@/core/household` (`moduleNavigation`, `navigationLayout`, `dashboardWidgets`);
  carcasa con barra lateral, barra inferior y hoja «Más» (`<dialog>` nativo); panel con un
  límite de error y un estado de carga por widget (`WidgetBoundary`, `WidgetError`,
  `WidgetLoading`), estado vacío y widget «Actividad reciente» con `useActivity` y
  `useResolvedEntities`; `@/core/theme`, `ThemeSelect` en `/login` y `/account`, y
  `public/theme.js`.
- **Lint**: `no-alert` en `oxlint` (RF-NUC-69: sin `alert()` ni `confirm()` nativos).
- **Documentación**: `docs/spec/01-nucleo.md`, arquitectura (`01`, `02`, `04`, `05`),
  `AGENTS.md` y `CHANGELOG.md`.

## Fuera de alcance

- La aplicación (`apps/mobile`): sus pestañas, su panel y su tema no se tocan.
- Funcionalidad de los módulos: sus widgets siguen siendo marcadores.
- Widgets «Próximamente» (sin recordatorios) y «Primeros pasos» (RF-NUC-04, v1).
- Acceso por módulo (RF-NUC-36, v1): hoy un módulo solo se oculta por los permisos del rol,
  y ningún rol existente carece de los de lectura. La prueba e2e lo simula alterando la
  respuesta de `households.get`.
- Pantalla de actividad, búsqueda en la cabecera, personalizar el panel y acciones rápidas.
- Precargar las consultas de los widgets en el `loader` (el requisito no lo exige).
- El contenedor de RF-NUC-01: se prueba el proceso compilado, no la imagen.

## Tareas

- [x] Navegación y selección de widgets (funciones puras), con pruebas.
- [x] Carcasa, hoja «Más», panel con límites de error y widget de actividad.
- [x] Tema: hoja de estilos, `@/core/theme`, `theme.js` y conmutador.
- [x] Retirar el manifiesto de instalación.
- [x] Pruebas de RF-NUC-01 (entorno y proceso compilado).
- [x] Pruebas e2e en escritorio y móvil; adaptar las existentes a las dos navegaciones.
- [x] Documentación.

## Verificación

- Unitarias de la web: `navigation.test.ts` (RF-NUC-62), `dashboard.test.ts` y
  `dashboard-page.test.tsx` (RF-NUC-64, RF-NUC-164), `theme.test.ts` (RF-NUC-69) y
  `web-shell.test.ts` (RF-NUC-06).
- Servidor: `env.test.ts` (RF-NUC-01).
- e2e, proyectos `chromium` y `mobile`: `dashboard.spec.ts`, `theme.spec.ts` y
  `startup.spec.ts`.
- `pnpm check`, `pnpm build`, `pnpm db:migrate`, `pnpm db:types:check`, `pnpm test:int` y
  `pnpm test:e2e`.
