# Avisos de fogarr en Telegram, a través de Hermes

- **Estado:** propuesto

## Por qué

Los avisos son lo que más se echa de menos en killbill. fogarr ya decide a quién avisar, de qué
y cuándo, pero sin la aplicación solo salen por la bandeja de la web y por correo. Hermes recibe
webhooks firmados, los entrega en Telegram sin pasar por el modelo y puede añadirlos a la
conversación, de modo que responder «hecho» tenga sentido.

## RF afectados

- `RF-NUC-178` (nuevo): canal `CHAT`.
- `RF-NUC-94`: la matriz de preferencias añade la columna «Telegram», activa por defecto.
- `RF-NUC-92`: sin cambios; el correo sigue saliendo si el aviso no se ha leído a los 15 minutos.
- `RF-NUC-96`: sin cambios; un aviso repetido no se vuelve a crear ni a enviar.
- `RF-NUC-83`: sin cambios; responder «hecho» usa la herramienta que ya existe.

## Preguntas bloqueantes

- [x] ¿Puede el aviso llevar el título («Pastilla de Luna», «Pago de 42,00 €»)? Sí (2026-12-26),
      aunque pase por Telegram y, al quedar en la conversación, por el modelo.

## Alcance

- **Configuración** de la instancia: dirección de Hermes y secreto (`Secret`), en variables de
  entorno. Sin ellas, el canal no existe. La dirección es fija: ningún usuario escribe una URL,
  así que no abre la puerta a la red interna.
- **Destino por persona**: el perfil de Hermes de cada cuenta lo asigna el administrador en la
  web, con un botón de aviso de prueba.
- **Esquema**: valor `CHAT` en el canal, estado y reintentos propios en `core_notification` y el
  perfil de destino de cada cuenta.
- **Entrega**: un trabajo hermano del de push. Antes de enviar vuelve a comprobar el acceso, las
  preferencias y que el aviso siga vigente. Respeta el 429 y reintenta los fallos hasta 24 horas.
- **Firma**: HMAC V2 de Hermes con marca de tiempo. El `id` del aviso va en `X-Request-ID`, con
  el que Hermes descarta repetidos durante una hora. Como lo apunta antes de entregar, tras un
  fallo confirmado se cambia; tras un corte, no.
- **Contenido**: título, texto breve y enlace a la web. Nunca notas, líneas de ticket ni
  secretos. Los de seguridad de la cuenta dicen solo «Revisa tu cuenta en fogarr».
- **Guía** (`docs/hermes.md`): ruta de Hermes por perfil con `deliver_only`, `mirror_to_session` y firma fijada, en
  red privada.

## Fuera de alcance

- Hablar con Telegram sin Hermes, u otros canales. Si Hermes cae, quedan la bandeja y el correo.
- Botones en el mensaje: se responde escribiendo.
- Horas de silencio (`RF-NUC-95`) y resumen semanal (`RF-NUC-93`).
- Recordatorios personales y pasajeros («en 20 minutos»): los lleva el cron de Hermes.

## Riesgos

- Lo añadido a la conversación entra como si lo hubiera escrito la persona. Los títulos se
  acotan y se limpian, y Hermes pide confirmación antes de escribir dinero.
- Un corte justo después de entregar puede repetir un aviso. Se acepta.
- El comportamiento de Hermes sale de leer su código (v0.23.6 y v1.0.0): falta probarlo de verdad.

## Tareas

- [ ] Comprobar con Hermes real una entrega firmada, su repetición y una respuesta «hecho».
- [x] Requisito nuevo, `RF-NUC-94` y `03-tenancy-y-seguridad.md` al día.
- [x] Migración y tipos de la base de datos.
- [x] Selección del canal, firma, trabajo de entrega y reintentos, con un servidor HTTP falso.
- [x] Contrato, `API_REVISION` y `openapi.json`.
- [x] Web: columna de preferencias, perfil de destino y aviso de prueba.
- [x] Guía de configuración.

## Verificación

- Pruebas: sale a quien toca y no a quien perdió el acceso, silenció el hogar o apagó el canal;
  un recordatorio ya hecho no se envía; 502 y 429 se reintentan; el secreto no se registra.
- En la instancia de ensayo: confirmar un pago y completar un recordatorio respondiendo al aviso.
- `pnpm check`, `pnpm build` y `pnpm test:int` en verde.
