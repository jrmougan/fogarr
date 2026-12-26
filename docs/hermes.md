# Avisos de fogarr en Telegram con Hermes

Con [Hermes Agent](https://github.com/NousResearch/hermes-agent) en tu propia red, fogarr puede
avisar a cada persona en su chat de Telegram. Es opcional. Si Hermes se cae, los avisos siguen en la
bandeja de la web y, si lo tienes configurado, en el correo.

> Escrito a partir del código de Hermes v1.0.0. Todavía no se ha probado con un Hermes real.

## Antes de empezar

- Hermes ya habla con cada persona por **su propio perfil y su propio bot**.
- fogarr llega a Hermes por una **red privada** (la de casa o una VPN como Tailscale). No abras los
  webhooks de Hermes a internet.
- Los avisos dicen de qué son («Pastilla de Luna»). Ese texto pasa por Telegram y, con
  `mirror_to_session`, también por el proveedor del modelo.

## 1. Hermes

Genera un secreto con `openssl rand -hex 32`. Después, en el `config.yaml` del Hermes que atiende los
mensajes, activa los webhooks y añade **una ruta por persona**. El nombre de la ruta es siempre
`fogarr-` y el del perfil:

```yaml
platforms:
  webhook:
    enabled: true
    extra:
      host: "0.0.0.0"
      port: 8644
      routes:
        fogarr-default:
          profile: "default"
          secret: "EL_SECRETO"
          signature: "generic"
          prompt: "{text}"
          deliver: "telegram"
          deliver_extra:
            chat_id: "EL_CHAT_DE_ESA_PERSONA"
          deliver_only: true
          mirror_to_session: true
        fogarr-otra:
          profile: "otra"
          secret: "EL_SECRETO"
          signature: "generic"
          prompt: "{text}"
          deliver: "telegram"
          deliver_extra:
            chat_id: "EL_CHAT_DE_ESA_PERSONA"
          deliver_only: true
          mirror_to_session: true
```

- `deliver_only` entrega el texto tal cual, sin gastar modelo. Sin él, cada aviso despertaría al
  agente y fogarr lo daría por fallido.
- `mirror_to_session` deja el aviso en la conversación: así Hermes entiende un «hecho» como respuesta.
- En el cortafuegos, deja entrar al puerto 8644 **solo** desde el servidor de fogarr.

Reinicia Hermes para que lea los cambios.

## 2. fogarr

En el `.env`:

```bash
FOGARR_HERMES_URL=http://LA_DIRECCION_DE_HERMES:8644
FOGARR_HERMES_SECRET=EL_SECRETO
```

La dirección va sin ruta. Vuelve a arrancar fogarr.

## 3. Cada persona

1. En «Administración → Usuarios», abre la cuenta y escribe su perfil en «Avisos por Telegram».
2. Pulsa **Enviar aviso de prueba**. Si no llega, el mensaje dice qué revisar.
3. Cada persona elige qué le avisa en «Cuenta → Notificaciones», en la columna «Telegram».

## Si el aviso de prueba no llega

| Mensaje | Qué revisar |
|---|---|
| No puede conectar | La dirección, el puerto y el cortafuegos |
| No reconoce el envío | El nombre del perfil y de su ruta, y que el secreto sea el mismo en los dos sitios. También que los dos relojes estén en hora |
| No lo entrega tal cual | Falta `deliver_only: true` en la ruta |
| No ha podido enviarlo a Telegram | El `chat_id` y el bot de ese perfil |
