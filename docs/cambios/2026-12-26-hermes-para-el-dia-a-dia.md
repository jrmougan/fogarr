# fogarr desde Telegram con Hermes, la web como panel y la aplicación congelada

- **Estado:** propuesto

## Por qué

El hogar quiere todo en un sitio (gastos de casa y personales, mantenimiento, mascotas) con
avisos en el móvil. La aplicación nativa era el camino, pero le faltan casi todas las pantallas
de tres módulos, las tiendas y las pruebas en móviles. Hermes Agent, con un bot de Telegram por
persona, usa el servidor MCP que ya existe y recibe avisos. fogarr sigue siendo el servidor
único: calcula, valida, guarda y decide permisos.

El 2026-12-26 el mantenedor decidió seguir con fogarr, congelar la aplicación y admitir Telegram
como canal externo. Se descartaron las alternativas genéricas y seguir en killbill, que no
tiene avisos ni otros módulos.

## RF afectados

- `RF-NUC-06`: los clientes son la web y los agentes MCP; la aplicación queda congelada.
- `RF-NUC-91`: el push nativo queda congelado con ella.
- `RF-GAS-75`, `RF-LIS-17` y `RF-NUC-161`: el uso sin conexión queda aplazado; `/sync` se conserva.
- `RF-NUC-150`: no cambia. Hermes usa una clave de API en la cabecera, sin OAuth.

## Preguntas bloqueantes

- [x] ¿Qué sustituye a «fase 4 terminada» y a Maestro como condición para apagar killbill
      (`0014`, punto 2.7)? Los criterios de «Verificación» y el visto bueno de las dos personas
      (2026-12-26, `docs/decisiones/0015-telegram-con-hermes.md`).

## Alcance

- **Decisión** nueva en `docs/decisiones`, que modifica `0008` y `0014`: clientes, orden de
  fases, corte de killbill, fin de la paridad entre web y aplicación, y excepción de Telegram a
  «ningún canal externo».
- **Aplicación**: etiqueta en el último commit y fuera del CI y de `pnpm check`. No se borra.
- **Web**: el panel de cada hogar es la entrada principal. Conserva todas las pantallas de
  edición, porque son el respaldo si Hermes falla. Se oculta «Añadir dispositivo».
- **Guía de Hermes** en `docs/`: versión fijada; un perfil, un bot y una clave por persona, con
  los perfiles aislados entre sí para que uno no lea la clave del otro; confirmación antes de
  escribir dinero; herramientas de borrado excluidas.
- **Clave**: sin limitar a un hogar, para que alcance también el hogar «Personal» de su dueño.
- **Instrucciones para tickets**: el modelo de visión lee la foto y llama a
  `expenses_create_expense` sin `attachmentId` ni `scanId`. Antes compara la suma de las líneas
  con el total y avisa si difieren: fogarr reparte la diferencia sin dar error (`RF-GAS-27`).

## Fuera de alcance

- Avisos: `2026-12-26-avisos-por-hermes.md`.
- Acciones que faltan en MCP: `2026-12-26-mcp-acciones-del-dia-a-dia.md`.
- Datos del comercio: `2026-12-26-gastos-datos-del-comercio.md`.
- Guardar la foto del ticket desde el chat, uso sin cobertura y web instalable.
- Rediseñar el panel: se decide con lo que se eche en falta durante la prueba.
- Borrar `apps/mobile`, tablas de dispositivos o módulos.

## Tareas

- [ ] Decisión nueva y documentos al día (`docs/spec`, `docs/arquitectura`, `AGENTS.md`).
- [ ] Etiqueta, CI y `pnpm check` sin la aplicación.
- [ ] Web sin «Añadir dispositivo».
- [ ] Guía de Hermes e instrucciones para tickets.
- [ ] Instancia de ensayo, con dos perfiles y dos claves. Los gastos reales siguen en killbill:
      la importación se detiene si hay gastos nuevos en fogarr.

## Verificación

- Cada anotación figura a nombre de quien la dictó, y ninguna persona ve lo personal de la otra.
- Entre 10 y 15 tickets reales (largos, arrugados, con descuentos) coinciden en total y líneas
  tras confirmarlos; cortar la red durante un alta no la duplica.
- La segunda persona hace su día a día en Telegram durante dos semanas sin ayuda.
- `pnpm check` y `pnpm build` en verde sin la aplicación, y la etiqueta permite recuperarla.
