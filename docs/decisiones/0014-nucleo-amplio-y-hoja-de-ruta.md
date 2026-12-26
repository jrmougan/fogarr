# 0014: Núcleo amplio, hoja de ruta y momento de apagar killbill

- **Estado:** decidido por el mantenedor.
- **Fecha:** 2026-12-20
- **Ámbito:** `docs/spec` (`00` a `07`), `docs/arquitectura/02`, `03` y `05`. Cambio: [`docs/cambios/2026-12-20-revision-de-la-especificacion.md`](../cambios/2026-12-20-revision-de-la-especificacion.md).
- **Modifica:** [`0008`](./0008-decisiones-de-alcance.md) en tres puntos: cuándo llega el servidor MCP (1.3), cuándo se apaga killbill (1.6) y, con ellos, el orden de las fases.

## 1. Criterio

El mantenedor revisó toda la especificación y confirmó 191 decisiones. Las preside un
criterio: fogarr es **«Odoo para hogares»**, sin la complejidad de instalar y mantener Odoo.

- **Núcleo amplio, módulos finos.** Contactos, documentos, recordatorios, turnos y costes
  existen una sola vez, en el núcleo. Un módulo guarda lo que le es propio (una vacuna, un
  repostaje, una garantía) y consume lo demás.
- **Proyecto abierto ya**: guía de instalación, administración sin consola, valores seguros
  por defecto y compatibilidad entre versiones. Todavía no se aceptan contribuciones.
- **Los módulos nuevos nacen con paridad** entre web y aplicación y con sus herramientas MCP.

## 2. Decisiones

1. **Agenda de contactos en el núcleo** (N-17; RF-NUC-165 y RF-NUC-166). Desaparecen
   `pets_contact` y `maintenance_provider`.
2. **Archivador de documentos en el núcleo** (N-16; RF-NUC-76 y RF-NUC-167). Un documento
   puede ser del hogar o de una entidad de un módulo.
3. **Turnos en el núcleo** (RF-NUC-168). Mascotas y Mantenimiento dejan de tener cada uno su
   rotación. Las rutinas de Mascotas usan los recordatorios del núcleo (MS-5; RF-NUC-169),
   ocultas del calendario salvo que se pida lo contrario.
4. **Los módulos proponen elementos a Listas** por un puerto del núcleo, `listTarget` (L-8;
   RF-NUC-170 y RF-NUC-171). Nada entra en una lista sin que alguien lo confirme.
5. **Antes de los módulos nuevos** (fase 6a): recordatorios, costes, 2FA, SSO, servidor MCP
   con las herramientas de Gastos y Listas, y los puntos 1 a 4.
6. **Las tiendas (fase 5) van después de los módulos (fase 6).** La numeración no cambia;
   cambia el orden: 0, 1, 2, 3, 4, 6a, 6b a 6d, 5 y 7.
7. **killbill no se apaga hasta que haya una versión final que satisfaga al mantenedor, sin
   fecha.** Deja de ser el final de la fase 4 y pasa a ser un hito propio. Como mínimo exige
   la fase 4 terminada, la réplica de Listas (RF-NUC-161), la exportación por hogar
   (RF-NUC-134), pruebas con Maestro de las pantallas de Listas y Gastos, la migración
   definitiva verificada y su visto bueno.

   > **Nota del 2026-12-25.** El mantenedor retira una de esas condiciones: la réplica de Listas
   > con `/sync` (RF-NUC-161, RF-LIS-17) ya no hace falta para apagar killbill. Sigue
   > pendiente, sin bloquear. Las demás condiciones no cambian.

## 3. Formas concretas, confirmadas el 2026-12-20

Se propusieron al escribir los requisitos y el mantenedor las confirmó, la tercera con un
cambio: las tomas de medicación. Ninguna está construida.

1. **`core_document` sustituye también a `pets_document` y `vehicles_document`.** La respuesta
   hablaba del archivador, no de esas tablas; se aplicó el criterio de no duplicar
   documentos. Pólizas, garantías, contratos, ITV y vacunas siguen en sus módulos.
2. **Mantenimiento sigue gobernando la periodicidad de sus tareas** y solo cede la rotación:
   cerrar una ocurrencia crea una intervención, que es asunto suyo.
3. **Una rutina que no se marca (un paseo, una comida) se omite sola** al llegar la siguiente,
   para no acumular vencidas. **Una toma de medicación, no**: queda «sin confirmar», visible,
   hasta que alguien la marca como dada o como omitida. Cada toma se conserva por separado y
   da un único aviso al quedar así (RF-NUC-169 y RF-MAS-46).
4. **Cualquiera con acceso al hogar ve la agenda de contactos**, salvo los invitados. Los
   trabajos y documentos asociados a un contacto sí respetan el acceso por módulo.
5. **El aviso de credencial reutilizada** (RF-NUC-172) llega a la bandeja del hogar personal,
   porque las notificaciones siempre son de un hogar.

## 4. Consecuencias

- Los módulos nuevos tardan más en empezar, porque esperan a la fase 6a, y cada uno es más
  pequeño.
- `pets_contact`, `maintenance_provider`, `pets_document` y `vehicles_document` no llegaron a
  crearse en ninguna migración (solo las nombra algún comentario): no hay nada que eliminar.
- El corte deja de depender de una fase. Mientras no llegue, fogarr se prueba con
  migraciones de ensayo.
