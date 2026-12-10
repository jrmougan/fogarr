# Aplicación móvil de fogarr (`@fogarr/mobile`)

Aplicación nativa para Android e iOS (Expo SDK 58, React Native, expo-router). Un solo
código. Se conecta al servidor de cada usuario; no hay servidor central.

- Arquitectura: [`docs/arquitectura/05-clientes-y-api.md`](../../docs/arquitectura/05-clientes-y-api.md)
- Estructura y límites: [`docs/arquitectura/02-arquitectura-modular.md`](../../docs/arquitectura/02-arquitectura-modular.md)

## Qué hay hoy

- Conexión (`(connect)/server`): valida la dirección (HTTPS; `http://` solo en la red local y
  tras un aviso), comprueba `GET /api/v1/meta` y la compatibilidad de versiones; si no lo es,
  pantalla bloqueante (`(connect)/incompatible`).
- Emparejamiento: por el navegador (`/pair` con PKCE S256 y `state`; vuelve por
  `fogarr://pair`, que recoge `+native-intent.tsx` sin pasar por la navegación), escaneando
  el QR de `/account/devices` (`(connect)/scan` → confirmación en `(connect)/pair`) o
  tecleando el código `ABCD-2345`.
- Credencial (`src/core/auth`): en `expo-secure-store`, renovación serializada, reintento con
  el mismo *token* si se pierde la respuesta, `DEVICE_REVOKED` borra todo lo local.
- Hogares (`(app)/households`), panel y pestañas de los módulos activos del hogar
  (`(app)/h/[householdId]/(tabs)`; la bandeja, `(app)/h/[householdId]/notifications`, es una
  pantalla de la pila de encima, no una pestaña: expo-router 58 devuelve a «Inicio» una
  pestaña oculta que recibe el foco), cuenta (`(app)/account`, con «Desvincular este dispositivo») y
  «Abrir en la web» para lo que no tiene pantalla nativa (navegador del sistema, sin
  credencial).

## Qué falta (TODO)

Probarla en un emulador de Android y en un móvil real (en el simulador de iOS se han
probado la conexión, el emparejamiento, la revocación y «Abrir en la web»); cola de escrituras, sincronización y
réplicas (la base SQLite local no la abre nadie), notificaciones push, adjuntos, las
pantallas de los módulos, el idioma elegido por el usuario, iconos definitivos (`assets/`) y
la publicación en tiendas.

## Órdenes

```bash
pnpm --filter @fogarr/mobile typecheck
pnpm --filter @fogarr/mobile test        # jest-expo
pnpm --filter @fogarr/mobile test:int    # contra el servidor compilado (pnpm build y DATABASE_URL)
pnpm --filter @fogarr/mobile doctor      # expo-doctor
pnpm mobile:android                      # build de desarrollo (requiere Android Studio)
pnpm mobile:ios                          # build de desarrollo (requiere macOS y Xcode)
pnpm dev:mobile                          # Metro
```

No se versionan `android/` ni `ios/`: se generan con `expo prebuild`. Los cambios nativos
van en `app.config.ts` y en `plugins/`.

## Probar con el simulador de iOS

- El servidor de desarrollo con `FOGARR_URL=http://localhost:3000` (o `:5173`) necesita
  `FOGARR_INSECURE_COOKIES=true`: el emparejamiento por el navegador abre Safari, y Safari
  descarta en `localhost` la cookie de sesión con `Secure` (Chrome y Firefox la aceptan). Sin
  ello, la web responde bien al iniciar sesión pero no queda dentro (el servidor lo avisa al
  arrancar y la web lo explica).
- Hermes, el motor JavaScript, no trae `Intl.PluralRules`: lo pone
  `@formatjs/intl-pluralrules` (`src/core/i18n/intl-polyfills.ts`, con los datos de `es`,
  `gl` y `en`). Tampoco trae `Intl.Locale`, `Intl.RelativeTimeFormat`, `Intl.ListFormat` ni
  `Intl.DisplayNames`: no se usan; quien los use añade ahí su polyfill.
