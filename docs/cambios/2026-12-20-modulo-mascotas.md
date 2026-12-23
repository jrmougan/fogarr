# Módulo Mascotas: ficha, cartilla, medicación, visitas y rutinas (primera parte)

- **Estado:** aplicado (PR #93)

## Por qué

Es el tercer módulo sobre el núcleo amplio (`0014`, fase 6d). En el hogar del usuario hay un perro
(pregunta 11 de la especificación): su flujo (paseos, comidas, cartilla, pastillas) manda en el orden de
las pantallas y de los formularios, sin quitar nada a las demás especies. Sigue el patrón de
Mantenimiento y Vehículos.

## RF afectados

- MVP: `RF-MAS-01` a `08`, `20` a `22`, `30` a `34`, `40` a `43`, `46`, `50` a `52`, `60` a `62`, `80`
  a `82`, `100` a `103`, `110`, `113`, `115`, `120` y `121`.
- De v1, lo que salía casi solo: `RF-MAS-11`, `44`, `104`, `105`, `116` y, de lo anterior, `124` y `125`.

## Alcance

- **Esquema**: `pets/0003_health_medication_care` (diez tablas). Ninguna migración del núcleo.
- **Contrato** (revisión 41): mascotas, pesos, pautas, vacunas, desparasitaciones, medicación y tomas,
  visitas, rutinas y sus marcas, «Hoy», próximos cuidados, costes y ajustes.
- **Servidor**: recordatorios, turnos, costes, contactos, documentos, agenda, exportación, avisos y
  actividad, todos del núcleo; trabajo `pets.medication.sweep`; herramientas MCP.
- **Web**: las pantallas del apartado 6 de lo anterior.

## Fuera de alcance

- **Segunda parte (otro PR)**: seguros, dieta, suministros y compras con propuesta a listas, servicios,
  resumen de gasto, borrado definitivo, cartilla y ficha para cuidadores imprimibles, carga de historial y
  copiar pautas.
- Búsqueda global (`RF-MAS-123`) y tiempo real: el núcleo no los tiene; «Hoy» sondea.
- La aplicación: la hace el mantenedor; los *hooks* ya existen.

## Cómo se marca una toma o una rutina

Marcar es una operación de intención. En una transacción se bloquea la mascota (o la rutina), se inserta la
fila con su clave única (`medicationId + scheduledAt`; `careTaskId + forDate + slot`) y se cierra su
recordatorio. Quien llega segundo recibe la fila del primero, con su autor, y no cambia nada. Marcar desde
el núcleo llega por evento (`origin = "USER"`) y crea la misma fila una sola vez.

## Decisiones conservadoras (confirmadas el 2026-12-22, con la 3 y la 13 cambiadas en el PR #95)

1. **Una mascota perdida sigue siendo de casa**: conserva avisos y admite registros. «Fallecida» y «cedida»
   lo detienen todo.
2. **Borrar el registro que cumplió una pauta** la devuelve a la vez anterior. Una fecha puesta a mano manda
   hasta el siguiente registro.
3. **Marcar una pauta desde los recordatorios** abre el formulario del registro; hasta guardarlo sigue
   pendiente (RF-NUC-175).
4. **Una toma sin confirmar** avisa como mucho a la semana, aunque la siguiente esté más lejos.
5. **Dos horas de una medicación** se separan al menos 5 minutos.
6. **«Cada N horas»**, con N divisor de 24, va a horas fijas; con otro N cuenta horas transcurridas.
7. **Cambiar el horario o pausar** no toca lo marcado ni lo pendiente de confirmar; lo de la pausa no se
   recupera. Si una hora nueva de hoy va a pedir otra toma, el formulario lo avisa.
8. **Sin `pets.health.read`** los datos de salud no salen en recordatorios, agenda, avisos ni actividad. La
   actividad nunca lleva el diagnóstico, el producto ni el medicamento (`privateReminderTitles`, opción nueva
   del núcleo).
9. **Sin plantillas de pautas**: no se propone ninguna vacuna ni periodicidad.
10. **Una toma se marca** como mucho 24 horas antes, y no si queda otra anterior por llegar. Deshacerla antes de
    su hora la deja pendiente y avisa a su hora; después, sin confirmar.
11. **Un tratamiento terminado** solo admite cambios de texto.
12. **Deshacer es un botón aparte**: tocar otra vez una casilla marcada no la desmarca.
13. **«Dada» en una toma sin confirmar** pregunta la hora y propone la prevista.
14. **Dar por hecha antes de su día una cita** la guarda con la fecha de hoy.
15. **La revisión («volver el…»)** sale de «Próximos cuidados» al cerrar su aviso, no al programar otra visita.
16. **El peso de una visita** se cambia y se borra desde ella.

## Límites

- Sin tiempo real, lo que marca otra persona tarda hasta 30 segundos en verse.
- El tipo de documento «Póliza» del núcleo lo ve cualquiera con acceso al módulo.
- `LIMITED` no ve la factura en la visita, pero la ruta de adjuntos del núcleo se la da si la pide (como en
  Vehículos).
- De dos pausas seguidas sin que corra el trabajo solo se reconoce la última.

## Tareas

- [x] Contrato, dominio y migración.
- [x] Servidor, MCP y exportación con pruebas.
- [x] Web, prueba de extremo a extremo y revisión independiente.
- [x] `docs/spec` en el mismo cambio.

## Verificación

`pnpm check`, `pnpm build`, `test:int` y Playwright en verde.
