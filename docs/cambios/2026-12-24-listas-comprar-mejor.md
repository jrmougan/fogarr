# Listas: comprar mejor

- **Estado:** aplicado (PR #113)

## Por qué

Las listas del MVP sirven para apuntar. Falta lo que las hace cómodas en el supermercado: una pantalla para usar con una mano, que recuerden lo que se compra siempre y los pasillos en el orden de la tienda.

## RF afectados

- RF-LIS-19 (modo compra), RF-LIS-20 (frecuentes y sugerencias), RF-LIS-24 (secciones), RF-LIS-25 (deseos), RF-LIS-27 (pasillos del hogar) y RF-LIS-28 (foto): se implementan en servidor y web.
- RF-NUC-71 y RF-NUC-167: los adjuntos de una entidad que no ve todo el hogar los decide su módulo, una a una, y esa entidad no admite documentos.
- RF-NUC-161: Listas replica tres tipos más (`listSection`, `listAisle`, `itemHistory`).

## Alcance

- Migración `lists/0004`: `lists_section`, `lists_aisle`, `lists_item_history` y, en `lists_item`, `sectionId` y `photoAttachmentId`.
- API revisión 53, solo con cambios aditivos.
- `EntityDef.memberScoped` en el descriptor. Sin él, la foto de una lista privada la vería quien accediera a Listas.
- Web: `/lists/{id}/shop`, `/lists/settings/aisles`, sugerencias, secciones, foto, enlace y precio.
- Trabajo `lists.history.prune` (04:45): 1000 artículos por tipo de lista.

## Fuera de alcance

- La aplicación (los *hooks* y el contrato existen) y el tiempo real.
- Plantillas, recurrencia, fechas, lista restringida y avisos: propuesta siguiente.

## Decisiones conservadoras (confirmadas el 2026-12-24)

1. **Hacer privada una lista olvida lo que solo se aprendió en ella.** Si «Regalos» era del hogar y pasa a privada, «Anillo» deja de sugerirse a todos; «Leche», usada también en «Compra», se queda, sin su última cantidad.
2. «No sugerir más» vale para todo el hogar. Al confirmarla se pidió poder deshacerlo: `2026-12-24-listas-organizar.md`.
3. Borrar un pasillo propio no toca sus artículos: se ven en «Sin pasillo».
4. La suma estimada cuenta cada deseo una vez, sin multiplicar por la cantidad.
5. Lo añadido al aceptar una propuesta de otro módulo no cuenta como frecuente.
6. Si alguien borra una sección mientras otra persona añade en ella, lo añadido entra sin sección.
7. Una palabra clave puesta por el hogar gana siempre a las de sistema.
8. Nadie puede borrar una foto de una lista que no ve, tampoco quien administra ni quien la subió: recibe 404.
9. Una foto que deja de usar su último elemento se da por borrada en ese momento.

## Tareas

- [x] Migración, dominio, contrato y servicios
- [x] Visibilidad de adjuntos por entidad
- [x] Réplica, exportación, MCP y purga
- [x] Web
- [x] Pruebas de integración y e2e a 360 px
- [x] `docs/spec/03-listas.md`, `01-nucleo.md` y `AGENTS.md`

## Verificación

`pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e`. La privacidad se prueba con dos miembros en cada vía: índice, sugerencias, adjuntos, réplica, exportación y MCP.
