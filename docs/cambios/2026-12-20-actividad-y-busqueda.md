# Actividad visible y búsqueda en el hogar

- **Estado:** aplicado (PR #98)

## Por qué

La actividad se registra desde el MVP, pero solo se ve en un widget de cinco líneas y crece sin
límite. Y para encontrar algo hay que saber en qué módulo está. Este cambio enseña la primera y
añade la segunda, sin que ninguna diga nada de lo que esa persona no puede abrir.

## RF afectados

- `RF-NUC-111`, `RF-NUC-112`, `RF-NUC-114`: se implementan (la aplicación, no).
- `RF-NUC-120` a `RF-NUC-122`: se implementan en servidor y web.
- `RF-GAS-62`, `RF-LIS-30` (búsqueda), `RF-MAN-51`, `RF-MAS-123` y Vehículos §8.5: su proveedor.
- `RF-NUC-145`: nace `core_search`.
- `RF-GAS-07`: el texto de la lista de gastos busca igual que el buscador (también en las líneas
  del ticket).
- `RF-NUC-169` (m): la pausa por archivado deja de leerse de la actividad.

## Alcance

- **Contrato** (revisión 46): `search.query`, permiso `core.search.use` y `details` en las
  entradas de `activity.list` (campo, antes y después ya traducidos).
- **Búsqueda** (`@/core/search`): fuentes de cuatro en cuatro en todo el proceso, cada una en una
  transacción de solo lectura con 800 ms de plazo. Sin extensiones ni índice: `normalize(…, NFD)` de
  PostgreSQL quita las tildes. Todo resultado pasa por el `readPermission` de su entidad y por
  su resolutor, diga lo que diga el proveedor; `hasMore` se cuenta después de filtrar.
- **Retención**: `core.activity.prune`, por hogares y por lotes.
- **Esquema**: `core/0023`, última pausa por archivado en `core_household`. Antes se deducía de
  la actividad: al purgarla, reabrir un hogar tras años archivado habría creado de golpe las
  tomas de medicación de todo ese tiempo.
- **Web**: `/h/{id}/activity`, `<ActivityTimeline>` en las fichas y buscador en la cabecera
  (`Ctrl/⌘+K`).

## Fuera de alcance

- La aplicación (los *hooks* existen), buscar en varios hogares (RF-NUC-123) y la corrección de
  erratas.

## Decisiones (por confirmar)

1. Los recordatorios de salud (un medicamento, una vacuna) y los de suministros de mascotas no
   salen en la búsqueda.
2. De un contacto se busca el nombre y la persona de contacto, no el teléfono ni el correo.
3. Se busca lo vivo: ni lo archivado (listas, contactos, documentos, vehículos), ni los elementos
   ya marcados, ni las mascotas que ya no están, ni lo retirado, terminado o cerrado de Mantenimiento.
4. Se buscan palabras completas o a medias, todas ellas y en cualquier orden.
5. De un cambio en un texto largo o en algo sin nombre propio (una categoría, un contacto) el
   historial dice que cambió, sin el antes y el después.
6. La actividad de los documentos de un módulo desactivado no se ve hasta reactivarlo; la del
   resto del módulo, sí.
7. Se puede buscar en un hogar archivado; en él no salen los recordatorios, que están en pausa.
8. La lupa va en la cabecera también en el móvil: en pantallas estrechas, el nombre del hogar y los
   botones pasan a una segunda línea, bajo la marca, también con nombres cortos.

## Tareas

- [x] Contrato, puerto y servicio de búsqueda.
- [x] Proveedores de los cinco módulos.
- [x] Retención, pausas y detalle de los cambios.
- [x] Web: página, cronologías y buscador.
- [x] Revisión independiente de privacidad.
- [x] `docs/spec` y `AGENTS.md` al día.

## Verificación

- Una prueba recorre los descriptores: una entidad sin decisión de búsqueda, sin caso de
  privacidad o visible en la actividad sin su permiso la hace fallar.
- Integración con proveedores lentos, rotos y que devuelven de más; medición con 10 000 gastos (p95 de 43 ms).
- e2e de la página, una cronología y el buscador con teclado.
