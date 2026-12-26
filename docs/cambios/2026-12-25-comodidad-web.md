# Comodidad en la web: filtros plegados, menú más corto y asignar en dos toques

- **Estado:** aplicado (PR #117)

## Por qué

Tras probar fogarr con datos reales, tres cosas estorban en la web: en el móvil los filtros
tapan los gastos, el menú lateral enseña a la vez los apartados de todos los módulos y
asignar algo de una lista obliga a abrir su edición. Además, la réplica de Listas deja de
ser condición para apagar killbill.

## RF afectados

- `RF-GAS-07`: cambia cómo presenta la web los filtros (CA5, nuevo).
- `RF-NUC-62`: cambia; en el menú lateral, los apartados de un módulo solo salen con ese módulo abierto.
- `RF-LIS-15`: se implementa su CA4 en la web.
- `RF-NUC-161` y `RF-LIS-17`: siguen pendientes, pero ya no condicionan el corte con killbill.

## Alcance

- **Gastos**: la búsqueda y un botón «Filtros» con el número de filtros activos; el resto se
  despliega. Cada filtro activo se ve sin abrirlo y se quita con un toque.
- **Menú lateral**: los módulos y las entradas del núcleo, y solo los apartados del módulo
  abierto. Una única entrada con `aria-current`, también en «Más».
- **Hoja «Más»**: sigue enseñándolo todo, con los apartados agrupados bajo su módulo.
- **Listas**: un botón por fila abre la hoja «¿Quién se encarga?»; elegir a alguien asigna y cierra.
- **Documentos**: condiciones para apagar killbill y nota del ensayo con datos reales.

## Fuera de alcance

- La API, la base de datos y la aplicación móvil.
- El modo compra, que no cambia.
- Cualquier otra condición para apagar killbill.

## Decisiones (confirmadas el 2026-12-26; la 3, con cambios)

1. En el ordenador, categoría, pagador y periodo quedan siempre a la vista; etiqueta, origen,
   fechas y «con ticket», tras «Más filtros».
2. Los filtros empiezan plegados cada vez que se entra, también con alguno activo.
3. «Más» enseña siempre los apartados de todos los módulos: desde «Inicio», «Más» → «Saldos». Se
   había propuesto que siguiera el criterio del menú lateral.
4. El botón de asignar no sale en lo ya marcado, ni en listas en las que solo cabe una persona,
   ni en el modo compra.

## Tareas

- [x] Especificación: `RF-GAS-07`, `RF-NUC-62` y `RF-LIS-15`.
- [x] Filtros de Gastos, con su e2e a 390x844.
- [x] Navegación por módulo abierto y `aria-current` único.
- [x] Asignar desde la fila, con su e2e.
- [x] Condiciones del corte y nota del ensayo.
- [x] Revisión independiente (accesibilidad, anchuras, permisos y módulos desactivados).

## Verificación

`pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e` en los dos proyectos (escritorio y móvil).
