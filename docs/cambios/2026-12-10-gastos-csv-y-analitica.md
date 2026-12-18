# Gastos: importación y exportación CSV, analítica y «Resumen del mes»

- **Estado:** aplicado (PR #31)

## Por qué

Es la última porción de Gastos en la web: sin importar el extracto del banco hay que teclear cada movimiento, sin exportar los datos no salen de fogarr y sin analítica no se ve en qué se va el dinero. Las tres cosas existían en killbill y son MVP.

## RF afectados

- `RF-GAS-53`, `RF-GAS-54` y `RF-GAS-55`: se implementan en el servidor y en la web (de `RF-GAS-55`, la parte MVP; el selector de rango y la vista por miembro de CA2 quedan en la API, sin interfaz).
- `RF-GAS-56`: se completa con «Resumen del mes» en la web.
- `RF-GAS-07`: se añade el filtro `originModule`.
- Se editan en `docs/spec/02-gastos.md` los textos de `RF-GAS-53` a `RF-GAS-56` y el apartado 5.5 con lo que el comportamiento real precisa (analizador propio, límites, formato del fichero, periodos).

## Alcance

- **Dominio**: `bank-csv.ts` (descodificación, analizador RFC 4180, autodetección del mapeo, normalización a céntimos enteros, huellas), `csv-export.ts` (celdas, fórmulas neutralizadas) y `analytics.ts` (plegado por meses, medias, saldo acumulado, productos).
- **Contrato** (API revisión 16, aditivo): `imports.create`, `exports.csv` (salida de fichero, como el contenido de un adjunto), `analytics.summary`, `analytics.topProducts`; `originModule` en el listado.
- **Esquema**: `expenses/0007_import_tombstone.sql` (`expenses_import_tombstone`, con su política RLS).
- **Servidor**: importación todo o nada en una transacción (reparto predeterminado, asientos en bloque, huella única por hogar), exportación acotada, analítica con `sumInt` agrupada por fecha.
- **Web**: `/expenses/import` (fichero, columnas, vista previa con casillas y categoría por fila), `/expenses/export`, `/expenses/analytics` (SVG a mano, cada gráfico con su tabla) y el widget.

## Fuera de alcance

- `RF-GAS-59` (migración desde killbill) y, con ella, comprobar `RF-GAS-53` CA4 contra datos reales de killbill.
- `RF-GAS-08` («pasar a compartido», v1): la tabla de lápidas existe y la importación la consulta, pero nadie la escribe todavía.
- La aplicación: las tres pantallas son «solo web»; su widget «Resumen del mes» sigue provisional.
- Deshacer una importación (`RF-GAS-78`) y autocategorizar (`RF-GAS-74`).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. **Analizador propio en `domain/`, sin `papaparse`** (la especificación lo nombraba): la entrada no es fiable y así los límites, las codificaciones y las pruebas son nuestros. `recharts` tampoco se usa: inyecta estilos en línea y los gráficos van sin `style`.
2. **Límites del fichero**: 2 MiB, 10 000 filas, 50 columnas, 2000 caracteres por celda; 2000 filas por importación (este, de la especificación). Codificaciones: UTF-8 con o sin BOM, UTF-16 con BOM y Windows-1252.
3. **Importación**: fechas a más de un día en el futuro se rechazan, como en `RF-GAS-02`; el concepto se recorta a 200 caracteres; 20 importaciones por usuario cada 10 minutos; una sola entrada de actividad por importación (con el número de gastos, sin conceptos ni importes) y ninguna si no crea nada; los gastos importados no emiten `expense.created`.
4. **Exportación**: separador `,`, decimales con punto, CRLF, de más reciente a más antiguo; columnas `parte_<miembro>` solo de quien tiene parte en lo exportado; liquidaciones, solo las `CONFIRMED`, al final y con una columna `tipo`; tope de 50 000 gastos (422 `EXPORT_TOO_LARGE`); nombre `fogarr-gastos-<hoy>.csv`.
5. **Permiso de exportar**: `expenses.export.run` (`MEMBER`), exigido en el servicio también con el hogar archivado; la ruta declara `expenses.expense.read` para que la cadena de guardas no la corte por archivado.
6. **Analítica**: desglose por categoría y top 5 sobre el rango entero; las tarjetas del mes, sobre el último mes del rango; productos: el mes en curso y los dos anteriores, sin líneas de descuento.
7. **Widget «Resumen del mes»**: pasa a exigir `expenses.analytics.read` (antes `expenses.expense.read`; el mismo rol mínimo).

## Tareas

- [x] Dominio con pruebas (CSV malicioso y gigante, fórmulas, agregaciones).
- [x] Contrato, `API_REVISION` 16, `openapi.json` y `packages/api/CHANGES.md`.
- [x] Migración `0007`, `db:types`, registro de la tabla.
- [x] Servicios y pruebas de integración; rutas nuevas en la batería de aislamiento.
- [x] Hooks, páginas, widget, textos y prueba de extremo a extremo (escritorio y móvil).
- [x] `docs/spec`, `AGENTS.md`, `CHANGELOG.md` y `README.md` del módulo.

## Verificación

- Pruebas de dominio e integración que citan `RF-GAS-53`, `-54`, `-55`, `-56` y `-07`: reimportar no duplica, libro mayor y saldos cuadran, permisos por rol, hogar archivado, aislamiento, el CSV exportado se vuelve a analizar, analítica igual a la suma del listado (también con 5000 gastos) y nada del CSV en los registros.
- `pnpm check`, `pnpm build`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm db:types:check`, `pnpm test:int` y `pnpm test:e2e`.
