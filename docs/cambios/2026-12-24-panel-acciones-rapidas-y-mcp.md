# Panel a gusto de cada miembro, botón «+», ajustes de módulo y plantillas de MCP

- **Estado:** aplicado (PR #112)

## Por qué

Es lo que queda de la v1 del núcleo. Hoy el panel y la barra inferior son iguales para todos, apuntar un gasto desde
otra pantalla cuesta tres toques y un asistente conectado por MCP tiene herramientas, pero no guías.

## RF afectados

- `RF-NUC-65`: se implementa en el servidor y la web.
- `RF-NUC-66`: se implementa en la web; el descriptor ya vale para la aplicación.
- `RF-NUC-59`: cambia. Cada módulo tiene su página de ajustes; el núcleo no añade otra.
- `RF-NUC-62`: la barra inferior lleva los módulos que elija el miembro.
- `RF-NUC-146`: se implementa.
- `RF-MAN-27`: se completa; la prioridad y la duración ya existían.

## Alcance

- **Contrato (revisión 54):** `members.setPreferences` y `preferences` en `households.get`. Sin migración: se
  guarda en `core_member.preferences`.
- **Descriptor:** `quickActions`; `settings` gana `href` y `permission`.
- **Web:** `/customize`, botón «+», `/lists/add`, `/vehicles/refuel` y enlaces a los ajustes desde «Módulos».
- **MCP:** `providers.mcpResources` y `providers.mcpPrompts`; `fogarr://households`, el resumen de presupuestos y las
  tres plantillas de killbill.

## Decisiones (confirmadas por el mantenedor el 2026-12-24)

1. **El botón «+» va en la barra inferior, no flotando.** Ejemplo: en el móvil está junto a «Más»; no tapa el último gasto
   ni el botón «Guardar». En el ordenador encabeza la barra lateral.
2. **Un widget nuevo aparece aunque hayas personalizado el panel.** Ejemplo: activáis Mascotas y «Hoy» sale en tu panel,
   en su sitio habitual; si no lo quieres, lo ocultas.
3. **Si eliges un módulo para la barra y se desactiva, su hueco lo ocupa otro.** Ejemplo: tenías Vehículos en la barra; al
   desactivarlo sale Gastos, y al reactivarlo vuelve Vehículos.
4. **«Escanear ticket» solo sale si el servidor sabe leer tickets.** Ejemplo: sin esa función configurada, el «+» ofrece
   «Nuevo gasto», donde se puede adjuntar la foto.
5. **Los ajustes de cada módulo se quedan donde están.** Ejemplo: los de Vehículos siguen en Vehículos; en «Módulos» hay un
   enlace que lleva a ellos.
6. **Se reordena con botones, sin arrastrar.** Ejemplo: «Subir» y «Bajar» funcionan igual con el dedo, el ratón y el teclado.
7. **Lo que no se puede añadir a una lista se queda en pantalla.** Ejemplo: apuntas «leche» y luego «tomates»; si «leche»
   falla, sale un aviso con «Reintentar» y «Quitar» mientras sigues escribiendo.
8. **Salir de personalizar con cambios sin guardar pregunta antes** (pedido por el mantenedor al confirmar). Ejemplo: ocultas
   un bloque y pulsas «Inicio»: «¿Salir sin guardar?». Al cerrar o recargar la pestaña pregunta el navegador, con su texto.
9. **Repetir una acción del «+» en su propia pantalla hace algo.** Ejemplo: estás en «Añadir a la lista» y la eliges otra vez:
   el cursor vuelve al campo. Con «Escanear ticket» se abre la cámara o el selector de foto.

## Fuera de alcance

- La aplicación: leer `preferences`, el botón «+» y sus pantallas.
- OAuth para MCP (`RF-NUC-150`).
- Anotar `/lists/add` en `03-listas.md` y `?scan=1` en `02-gastos.md`: los editan a la vez otros cambios en curso.

## Tareas

- [x] Reglas puras, contrato y descriptores.
- [x] Servidor: preferencias, recursos y plantillas de MCP.
- [x] Web: personalizar, botón «+», destinos y ajustes.
- [x] Mantenimiento: lo urgente vencido, primero y destacado.
- [x] Especificación, `AGENTS.md` y registros de cambios.

## Verificación

- Pruebas que citan cada requisito; `mcp-prompts.int.test.ts` falla si queda una plantilla o un recurso sin ejecutar.
- `pnpm check`, `pnpm build`, `pnpm test:int` y los e2e del panel, a 360 px y en escritorio.
