# 0015: Telegram con Hermes para el día a día y aplicación congelada

- **Estado:** decidido por el mantenedor.
- **Fecha:** 2026-12-26
- **Ámbito:** clientes, canales de aviso y corte con killbill. Cambios: [`hermes-para-el-dia-a-dia`](../cambios/2026-12-26-hermes-para-el-dia-a-dia.md) y [`avisos-por-hermes`](../cambios/2026-12-26-avisos-por-hermes.md).
- **Modifica:** [`0014`](./0014-nucleo-amplio-y-hoja-de-ruta.md), puntos sobre la aplicación y el corte con killbill, y la decisión «ningún canal externo» de `01-nucleo.md` §11.8.

## 1. Por qué

Lo que más se echa de menos son los avisos en el móvil y tenerlo todo en un sitio. La aplicación
nativa era el camino, pero le faltan casi todas las pantallas de tres módulos, las tiendas y las
pruebas en móviles. Hermes Agent ya habla por Telegram, usa el servidor MCP que existe y recibe
avisos firmados. Se valoraron también seguir en killbill, aplicaciones ya hechas y una base de
datos genérica: ninguna cubre todo sin rehacer los repartos, los permisos o los avisos.

## 2. Decisiones

1. **fogarr sigue siendo el servidor único.** Calcula, valida, guarda y decide permisos. Hermes solo
   traduce lo que dice una persona a herramientas MCP.
2. **Telegram, a través de Hermes, es un canal de aviso** (RF-NUC-178). Es la única excepción a
   «ningún canal externo», y solo porque Hermes lo aloja la misma persona que fogarr.
3. **El aviso lleva su título** («Pastilla de Luna»): sin él no sirve. A cambio, pasa por Telegram y,
   si queda en la conversación, por el proveedor del modelo. Los de seguridad de la cuenta no dicen
   de qué son.
4. **La web es el panel y el respaldo.** Conserva todas las pantallas de edición.
5. **La aplicación nativa se congela**, sin borrarla. Desde el 2026-12-31 tampoco se comprueba en
   cada cambio: solo si se toca, o a mano (`pnpm check:mobile`). Descongelarla empieza por ahí.
6. **killbill se apaga** cuando los tickets de prueba cuadren, la segunda persona del hogar lleve dos
   semanas manejándose en Telegram sin ayuda y las dos den el visto bueno. Sustituye a «fase 4
   terminada» y a las pruebas con Maestro; lo demás de `0014` sigue igual.

## 3. Qué se acepta

- Más dependencia de un programa que cambia deprisa: se fija su versión. Si Hermes cae, quedan la
  bandeja y el correo.
- Quien administra Hermes puede leer las conversaciones de todos. Hay que decirlo antes de empezar.
