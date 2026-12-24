# Borrar un hogar con 7 días para arrepentirse

- **Estado:** aplicado (PR #107)
- **Fecha:** 2026-12-23
- **Clientes:** web. La aplicación, sin cambios.
- **API:** revisión 50, solo cambios aditivos. **Migración:** `core/0031`.

## Por qué

Borrar un hogar era inmediato y sin vuelta atrás. Además, ceder la propiedad pide la contraseña, pero
desde «Miembros» se llegaba a lo mismo sin ella: hacer propietaria a otra persona y dejar de serlo.

## RF afectados

- RF-NUC-28 (borrar un hogar), RF-NUC-17 (borrar la cuenta) y RF-NUC-35 (propiedad): cambian.
- RF-NUC-133 (restaurar) e importador de killbill: tienen en cuenta el plazo.

## Alcance

**Al confirmar, el hogar se cierra para todos.** Nadie lo ve ni entra, con ninguna credencial. Sus
invitaciones dejan de valer. Los demás reciben un aviso con la fecha, en su hogar personal.

**Durante 7 días** solo sus propietarios lo ven, en «Tus hogares», como «Se borrará el…» y con
«Recuperar». Vuelve como estaba, y los demás reciben otro aviso. Lo que venció entretanto se trata como
al reabrir un hogar archivado.

**Después** lo borra un trabajo que pasa cada hora, por el mismo camino que antes.

**En «Miembros»**, dar el rol de propietario, quitárselo a otra persona o expulsarla pide la contraseña.

## Diseño

- No hay un `status` nuevo: la aplicación publicada no lo conocería y se perdería el anterior.
  `core_household` gana `removalRequestedAt`, `removalDueAt` y `removalRequestedByUserId`.
- El cierre se aplica en los puntos únicos: `loadHouseholdContext` (API, claves, dispositivos, MCP y
  búsqueda), `HouseholdTx.lock` (escrituras en vuelo), `forEachHousehold` y `forEachCoreHousehold`
  (trabajos y recordatorios), `resolveInvite`, la entrega de eventos, de push y de correo, y la generación de
  exportaciones. `households.list`, `me.get` y las preferencias de avisos lo omiten.
- Los dos avisos (se va a borrar, se ha recuperado) son `core.account.…` en el hogar personal: salen por push y por
  correo aunque el hogar esté silenciado. Lo que el hogar cerrado tenía por enviar espera, y si se recupera sale
  mientras tenga menos de 24 horas.
- `householdRemovals.list` y `.restore` van aparte, solo con sesión web: así un cliente antiguo no
  confunde un hogar cerrado con uno normal.
- Los eventos pendientes esperan en su tabla y se entregan si se recupera.
- `core.household.removeDue` (cada hora, minuto 7) vuelve a mirar con el hogar bloqueado: si lo han
  recuperado, no lo borra.

## Casos resueltos

| Caso | Qué pasa |
|---|---|
| Borrar la cuenta con un hogar propio a la espera | No lo impide. El hogar conserva su fecha; si no queda otra persona propietaria, nadie puede recuperarlo, y la página lo avisa |
| Restaurar una copia hecha durante el plazo | Vuelve a tener 7 días enteros. Si no, se borraría nada más arrancar |
| Restaurar una copia anterior | El hogar vuelve abierto, como en la copia |
| Exportación | No se puede pedir ni descargar. Una a medias espera, y sigue si se recupera |
| Importador de killbill | `B-HOUSEHOLD-REMOVAL`: no escribe nada. Hay que recuperar el hogar, esperar o dejarlo fuera |
| Servidor parado al vencer | Se borra en la siguiente pasada. Hasta entonces se puede recuperar |

## Decisiones confirmadas (2026-12-24)

1. Las invitaciones no reviven al recuperar el hogar: hay que crear otras.
2. Recupera cualquiera de los propietarios, no solo quien lo pidió, y sin contraseña.
3. Al borrarse de verdad no hay un tercer aviso.
4. Borrar la cuenta no adelanta el borrado del hogar ni lo impide.
5. Durante el plazo no se puede descargar la exportación: hay que recuperar el hogar antes.
6. Del coordinador: la contraseña al dar la propiedad desde «Miembros», quitársela a otra persona o
   expulsarla. Dejar de ser propietario uno mismo no la pide. Una clave de API ya no puede hacerlo.

## Límites conocidos

- Un hogar guarda solo su última pausa. Si se reabre tras estar archivado y, antes del repaso nocturno de
  Mascotas, se cierra y se recupera, las tomas de la primera pausa pueden volver como pendientes. Ya pasaba al
  archivar y reabrir dos veces seguidas.
- `/admin/households` sigue enseñando a la administración el nombre del hogar cerrado, con su fecha: ocupa disco
  y es suyo gestionarlo.

## Fuera de alcance

- La aplicación: no enseña los hogares a la espera ni los recupera. Al recibir 404 borra su copia local
  y descarta los cambios de ese hogar que tuviera en cola; si se recupera, vuelve a aparecer.
- Anotar el cierre y la recuperación en la actividad del hogar: quedan en el historial de seguridad.

## Tareas

- [x] Migración, contrato y servidor.
- [x] Web y textos.
- [x] Pruebas de integración, unitarias y e2e.
- [x] Revisión de seguridad independiente.

## Verificación

- `household-removal-delay.int.test.ts` recorre el plazo; `household-removal-tables.int.test.ts` sigue
  comprobando que al borrar no queda nada en ninguna tabla.
