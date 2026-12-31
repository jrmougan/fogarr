# Datos del comercio y del ticket en un gasto

- **Estado:** aplicado (PR #133)

## Por qué

Los tickets se leerán en el chat con un modelo de visión y la foto no se guardará. Para
reconocer un gasto meses después hacen falta los datos que lo identifican: comercio, dirección,
NIF, número de ticket y hora. Hoy un gasto no tiene dónde guardarlos: el nombre de la tienda
solo sirve de descripción y el resto tendría que ir en las notas, que el filtro de texto no mira.

## RF afectados

- `RF-GAS-01` y `RF-GAS-04`: el alta y la edición admiten los datos del comercio, opcionales.
- `RF-GAS-06`: el detalle los muestra.
- `RF-GAS-07`: el filtro de texto encuentra también por comercio, dirección y número de ticket.
- `RF-GAS-24`: «Usar estos datos» guarda la tienda como comercio, además de la descripción.
- `RF-GAS-54`: la exportación añade sus columnas al final.
- `RF-GAS-58`: las herramientas de alta y edición los aceptan.
- `RF-GAS-62`: la búsqueda del hogar encuentra lo mismo que el filtro.

## Alcance

Un grupo opcional `purchase`; cada campo puede faltar:

| Campo | Ejemplo |
|---|---|
| `merchantName` | Supermercado Ejemplo |
| `merchantAddress` | Calle Mayor 1, Vigo |
| `merchantTaxId` | NIF tal como aparece |
| `receiptNumber` | 0042-017-123456 |
| `purchaseTime` | `18:42`, hora local impresa |

- **Contrato**: campos aditivos y subida de `API_REVISION`.
- **Esquema**: una migración de Gastos con columnas anulables y sus CHECK de longitud.
- **Servidor**: guardar, editar, buscar y exportar. Son textos no fiables: se limpian, y no van
  a los avisos ni al registro.
- **Posible duplicado**: si coinciden NIF, número de ticket, fecha e importe con otro gasto del
  hogar, la respuesta lo avisa con su `id`. No lo bloquea.
- **MCP**: descripciones que piden no inventar: lo que no se lee, no se envía. Tampoco se envían
  números de tarjeta.
- **Web**: bloque plegado «Datos de la compra» en el formulario y en el detalle.

## Fuera de alcance

- Crear o enlazar contactos del núcleo a partir del comercio: llenaría la agenda de tiendas.
- Estadísticas por comercio, mapa y geolocalización.
- Que el OCR de fogarr lea dirección, NIF o número: la lectura se hace en el chat.
- La aplicación, congelada en `2026-12-26-hermes-para-el-dia-a-dia.md`.

## Tareas

- [x] Requisitos al día en `docs/spec/02-gastos.md`.
- [x] Dominio: normalización y regla de posible duplicado, con pruebas.
- [x] Contrato, `API_REVISION` y `openapi.json`.
- [x] Migración y tipos de la base de datos.
- [x] Servicios: alta, edición, búsqueda, exportación y «pasar a compartido» (`RF-GAS-08`).
- [x] Herramientas MCP.
- [x] Web: formulario, detalle y textos.

## Verificación

- Pruebas que citan cada RF: alta con todos los datos, con algunos y sin ninguno; edición que
  borra un dato; búsqueda por comercio y por número de ticket.
- Un segundo gasto con el mismo ticket avisa y se guarda; sin número de ticket no avisa.
- Integración MCP: alta con líneas y datos del comercio, sin foto ni lectura.
- `pnpm check`, `pnpm build` y `pnpm test:int` en verde.
