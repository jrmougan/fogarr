# Módulo Mascotas: ficha, cartilla, medicación, visitas y rutinas (primera parte)

- **Estado:** propuesto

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

## Decisiones conservadoras (por confirmar)

1. **Una mascota perdida sigue siendo de casa**: conserva sus avisos y admite registros. Solo «fallecida» y
   «cedida» la pasan a «Anteriores» y lo detienen todo.
2. **Borrar el registro que cumplió una pauta** devuelve la pauta a la vez anterior. Una próxima fecha puesta
   a mano manda hasta el siguiente registro.
3. **Marcar una pauta como hecha desde los recordatorios** no crea una vacuna ni mueve la pauta: sigue
   vencida en la ficha hasta que se registra, sin más avisos.
4. **Una toma sin confirmar espera como mucho una semana** para avisar, aunque la siguiente esté más lejos
   (es el margen máximo del núcleo).
5. **Dos horas de una medicación** se separan al menos 5 minutos.
6. **«Cada N horas»** con N divisor de 24 (de 2 en adelante) va a horas fijas del reloj; con otro N cuenta
   horas transcurridas, también cuando cambia la hora.
7. **Cambiar el horario o pausar** no toca lo marcado ni lo que falta por confirmar; reanudar empieza en la
   siguiente toma prevista, sin recuperar las de la pausa.
8. **Los datos de salud exigen permiso**: sin `pets.health.read` no salen en recordatorios, agenda, avisos ni
   actividad. La actividad nunca lleva el diagnóstico, el producto ni el nombre del medicamento.
9. **Sin plantillas de pautas**: la pantalla no propone ninguna vacuna ni periodicidad.

10. **Marcar por adelantado**: una toma, como mucho 24 horas antes y no mientras quede otra anterior por
    llegar en la misma serie. Deshacer una toma adelantada la deja «sin confirmar» aunque no sea su hora.
11. **Un tratamiento terminado** solo admite cambios de texto; su última toma aún puede quedar sin confirmar.
12. **Deshacer es un botón aparte**: tocar otra vez una casilla marcada no la desmarca.
13. **«Dada» en una toma sin confirmar** apunta la hora actual; si se dio antes, «Dada a otra hora».
14. **Borrar el único registro de una pauta** le devuelve la próxima fecha que tenía, como puesta a mano.
15. **Dar por hecha antes de su día una cita futura** la guarda con la fecha de hoy.
16. **La revisión («volver el…») sale de «Próximos cuidados»** al cerrar su aviso, no al programar otra visita.
17. **El peso apuntado en una visita** se cambia y se borra desde ella.
18. **Al completar un recordatorio de una toma, una pauta, una visita o una rutina**, la actividad dice solo de
    qué tipo era: `privateReminderTitles`, opción nueva del descriptor que aplica el núcleo.

## Límites

- «Hoy» sondea: sin tiempo real, lo que marca otra persona tarda hasta 30 segundos en verse.
- El archivador ofrece también el tipo «Póliza» del núcleo, que ve cualquiera con acceso al módulo; el de
  Mascotas exige `pets.insurance.read`.
- No se ha probado el cron real de la cola, solo el manejador.

## Tareas

- [ ] Contrato, dominio y migración.
- [ ] Servidor, MCP y exportación con pruebas.
- [ ] Web, prueba de extremo a extremo y revisión independiente.
- [ ] `docs/spec` en el mismo cambio.

## Verificación

`pnpm check`, `pnpm build`, `test:int` y Playwright en verde.
