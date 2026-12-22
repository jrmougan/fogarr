# Módulo Mascotas: seguros, dieta, suministros y borrado (segunda parte)

- **Estado:** aplicado (PR #95)

## Por qué

Completa el módulo (`docs/cambios/2026-12-20-modulo-mascotas.md`): lo que se compra y se paga cada mes por un
animal, lo que caduca una vez al año y los papeles que se enseñan a otra persona.

## RF afectados

`RF-MAS-09`, `23`, `24`, `35`, `70` a `72`, `90` a `93`, `111`, `112`, `114` y `122`. Amplía `RF-MAS-113` y `120`.

## Alcance

- **Esquema**: `pets/0004_insurance_supplies_services` (seis tablas). Ninguna migración del núcleo.
- **Contrato** (revisión 43): pólizas, dietas, suministros y compras, servicios, resumen de gasto, borrado
  definitivo, imprimibles, copia de pautas y carga de vacunas.
- **Servidor**: avisos de renovación y de reposición, propuestas a listas con el servicio del núcleo, trabajo
  `pets.supply.forecast` y la herramienta MCP `pets_record_supply_purchase`.
- **Web**: `/pets/supplies`, `/pets/insurance`, los imprimibles, la carga de historial y sus secciones en la ficha.

## Fuera de alcance

Lo marcado «futuro» en la especificación, la búsqueda global (el núcleo no la tiene) y la aplicación.

## Decisiones conservadoras (confirmadas el 2026-12-22, con la 15 cambiada)

1. **Borrar una mascota conserva sus gastos** en Gastos, salvo que se marque «Borrar también sus gastos»; los ya
   liquidados no se borran nunca. Sus registros se borran con ella; una póliza que cubre a otras se conserva.
2. **La propuesta de compra sale del repaso de las 04:00** del día del aviso, o al completar el aviso: el núcleo
   no emite un evento cuando un recordatorio vence.
3. **Renovar una póliza** la mueve un año. Si no se renueva sola, al pasar su fecha queda vencida; si se renueva
   sola, sigue vigente y avisando hasta que alguien pulsa «Renovada».
4. **La prima apuntada es informativa**: el gasto nace solo al registrar el pago.
5. **Un suministro de todas las mascotas y una póliza de varias** no se reparten entre ellas: van a «Compartidos».
6. **Una dieta nueva** cierra la vigente el día antes. No puede empezar antes que la vigente.
7. **Al fallecer o cederse la mascota**, sus suministros se desactivan y se retira el aviso de las pólizas que ya
   no cubren a ninguna de casa. La póliza no se cancela sola.
8. **El historial cargado en bloque** no avisa de fechas ya pasadas.
9. **Los imprimibles** no llevan costes. Se guardan en PDF desde el navegador.
10. **Un envase que dura menos que el margen de aviso** (7 días) se propone otra vez en el repaso siguiente,
    aunque se acabe de comprar: es la fórmula de la especificación.
11. **Cambiar el envase, el consumo o el modo** solo vale para la última compra; las anteriores conservan los
    días que cubrían. Un suministro con compras no pasa a otra mascota: se crea otro.
12. **Un suministro de todas** calla cuando no queda ninguna mascota en casa y vuelve con la siguiente.
13. **Una compra no se edita**: se borra y se repite. Borrar una propone borrar también su gasto; borrar el
    suministro entero, no.
14. **Borrar una póliza** borra sus pagos compartidos y conserva sus gastos; los pagos de una sola mascota
    siguen en su ficha.
15. **Un servicio reservado** se apunta al reservar, con su fecha futura, y su gasto lleva la fecha del pago.
16. **El gasto** lleva el tipo de servicio o «Suministros» y la mascota, no el producto ni el título.
17. **Omitir el aviso** de reponer no propone la compra en ese momento (la propone el repaso), y el de una
    póliza no la renueva.
18. **Cancelar «Añadir a la lista»** tras un fallo retira la propuesta, que no vuelve hasta la compra siguiente.

## Cambios pedidos el 2026-12-22

Toma sin confirmar a su hora prevista (RF-MAS-46 f, RF-NUC-169 j), «Hecho» que abre el registro (RF-NUC-175,
mecanismo del núcleo), servicios reservados (RF-MAS-112) y altas de compra y servicio repetibles. Al hacerlos
se ha decidido, **por confirmar**:

19. **Un cliente que solo sabe completar** recibe 409 `REMINDER_NEEDS_RECORD`, con un texto que dice qué hacer, y
    el recordatorio sigue pendiente.
20. **Señal y resto**: el servicio lleva un solo pago, la señal; el resto se apunta en Gastos y se imputa a la mascota.
21. **Cancelar una reserva** conserva el gasto salvo que se marque «Me han devuelto lo pagado». Se puede hasta el
    día en que empieza, y no se deshace: se apunta otra.
22. **Una reserva** sale en la agenda, pero no manda aviso. Todos los servicios reservables salen, no solo la residencia.
23. **Solo las pautas** piden registro; una cita o una revisión se siguen marcando como hasta ahora.

## Tareas

- [x] Contrato, dominio y migración.
- [x] Servidor, MCP y exportación con pruebas.
- [x] Web, prueba de extremo a extremo y revisión independiente.
- [x] `docs/spec` en el mismo cambio.

## Verificación

`pnpm check`, `pnpm build`, `test:int` y Playwright en verde.
