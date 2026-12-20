# Revisión de la especificación: núcleo amplio y hoja de ruta nueva

- **Estado:** aplicado (PR #71)

## Por qué

El mantenedor revisó toda la especificación y confirmó 191 decisiones, 45 de las cuales
cambian algo. Sin aplicarlas, los módulos de la fase 6 nacerían con contactos, documentos y
turnos duplicados, y la hoja de ruta contradiría lo decidido.

## RF afectados

- `RF-NUC-165` y `RF-NUC-166`: nuevos. Agenda de contactos.
- `RF-NUC-167`: nuevo. Documentos de las entidades de los módulos.
- `RF-NUC-168` y `RF-NUC-169`: nuevos. Turnos y recordatorios de rutina.
- `RF-NUC-170` y `RF-NUC-171`: nuevos. Propuestas a Listas.
- `RF-NUC-172` y `RF-NUC-173`: nuevos. Aviso de credencial reutilizada; PDF en la aplicación.
- `RF-NUC-75` y `RF-NUC-76`: se completan. `RF-NUC-60`: Mascotas, también en otros hogares.
- `RF-NUC-134` y `RF-NUC-161`: pasan a ser condición del corte con killbill.
- `RF-GAS-21`, `RF-GAS-51` y `RF-GAS-60`: cámara propia y aviso de serie fallida.
- `RF-LIS-06` y `RF-LIS-36`: lista al crear el hogar; propuestas de otros módulos, en v1.
- `RF-MAS-60` a `RF-MAS-63`, `RF-MAS-93`, `RF-MAS-100` a `RF-MAS-105`: consumen el núcleo.
- `RF-VEH-04`, `RF-VEH-05`, `RF-VEH-16`, `RF-VEH-21`, `RF-VEH-23`, `RF-VEH-30`, `RF-VEH-34` y
  `RF-VEH-43`: contactos y documentos del núcleo.
- `RF-VEH-07`, `RF-VEH-08`, `RF-VEH-09` y `RF-VEH-18`: altas sin conexión.
- `RF-MAN-17`, `RF-MAN-30`, `RF-MAN-43`, `RF-MAN-44` y `RF-MAN-59`: consumen el núcleo.
- `RF-MAS-41` a `RF-MAS-44` y `RF-MAS-46` (nuevo): una toma sin marcar queda sin confirmar.
- `RF-NUC-64`, `RF-NUC-81`, `RF-NUC-83`, `RF-NUC-84`, `RF-NUC-86` y `RF-NUC-87`: textos del
  servicio de recordatorios, tal como se ha construido (PR #72).
- `RF-NUC-10`, `RF-NUC-13`, `RF-NUC-15` y `RF-NUC-16`: segundo factor y SSO (PR #74).
- `RF-NUC-140`, `RF-NUC-144`, `RF-NUC-145`, `RF-NUC-148` y `RF-GAS-58`: servidor MCP (PR #73).
- `RF-NUC-134`, `RF-GAS-61` y `RF-LIS-34`: exportación de un hogar (PR #76).
- `RF-NUC-126` a `RF-NUC-129` y `RF-GAS-57`: costes y gasto asociado (PR #75).
- `RF-NUC-57`, `RF-NUC-60`, `RF-NUC-110`, `RF-NUC-111`, `RF-LIS-02`, `RF-LIS-06`, `RF-GAS-51` y
  `RF-GAS-60`: arreglos (PR #77). `RF-NUC-15`: aviso de códigos fallidos, por construir.
- `RF-NUC-80`, `RF-NUC-82`, `RF-NUC-85`, `RF-NUC-143`, `RF-NUC-147` y `RF-LIS-31`: solo cambia
  su fase.

## Alcance

- `docs/spec` `00` a `07` y `99`; `docs/arquitectura`; `docs/decisiones` (con `0014`) y
  `AGENTS.md`.
- Incoherencias confirmadas y avisos válidos del análisis que solo exigían editar texto.

## Fuera de alcance

- Código, migraciones y contrato: ninguno de los requisitos nuevos está construido.
- Las preguntas que el mantenedor ha dejado abiertas (`99`).
- Las sugerencias de requisitos y los recortes por módulo del análisis, que no ha aceptado.

## Tareas

- [x] Fijar identificadores, tablas y servicios compartidos (`0014`).
- [x] Núcleo y arquitectura modular.
- [x] Gastos, Listas, Mascotas, Vehículos y Mantenimiento.
- [x] Visión, hoja de ruta, migración y clientes.
- [x] Preguntas abiertas, marcas de confirmación y `AGENTS.md`.
- [x] Revisión independiente de coherencia cruzada.
- [x] Revisión del mantenedor (2026-12-20), con un cambio: las tomas sin confirmar.

## Verificación

- `pnpm spec:check` y `pnpm check` en verde.
- Búsqueda de restos: ninguna tabla ni permiso retirado sigue citado como vigente.
- `00` §8 y `05-clientes-y-api.md` §8.1 dicen lo mismo sobre fases y corte.
