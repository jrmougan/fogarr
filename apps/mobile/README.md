# Aplicación móvil de fogarr (`@fogarr/mobile`)

Aplicación nativa para Android e iOS (Expo SDK 58, React Native, expo-router). Un solo
código. Se conecta al servidor de cada usuario; no hay servidor central.

- Arquitectura: [`docs/arquitectura/05-clientes-y-api.md`](../../docs/arquitectura/05-clientes-y-api.md)
- Estructura y límites: [`docs/arquitectura/02-arquitectura-modular.md`](../../docs/arquitectura/02-arquitectura-modular.md)

## Qué hay hoy

- Pantalla de conexión (`(connect)/server`): valida la dirección (HTTPS obligatorio salvo
  redes locales), llama a `GET /api/v1/meta` con el cliente tipado compartido y la guarda.
- Pantalla de inicio (`(app)/households`): muestra el servidor con el hook compartido
  `useServerMeta` (el mismo que usa la web).
- Carcasa del hogar (`(app)/h/[householdId]`): pestañas generadas desde el registro de
  módulos (`src/modules/registry.ts`) y una pantalla provisional por módulo.
- Ruta no encontrada = «Abrir en la web».

## Qué falta (TODO)

Emparejamiento del dispositivo y credenciales, selector real de hogares, cola de
escrituras, sincronización y réplicas, notificaciones push, adjuntos, ajustes, iconos
definitivos (`assets/`) y la publicación en tiendas.

## Órdenes

```bash
pnpm --filter @fogarr/mobile typecheck
pnpm --filter @fogarr/mobile test        # jest-expo
pnpm --filter @fogarr/mobile doctor      # expo-doctor
pnpm mobile:android                      # build de desarrollo (requiere Android Studio)
pnpm mobile:ios                          # build de desarrollo (requiere macOS y Xcode)
pnpm dev:mobile                          # Metro
```

No se versionan `android/` ni `ios/`: se generan con `expo prebuild`. Los cambios nativos
van en `app.config.ts` y en `plugins/`.
