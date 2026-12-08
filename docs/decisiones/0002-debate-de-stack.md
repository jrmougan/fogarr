# 0002 — Debate de pila: ¿es TypeScript con Next.js + Expo la mejor opción para fogarr?

- **Estado:** síntesis de un debate, pendiente de decisión del mantenedor. Este documento no decide nada.
- **Fecha:** 2026-12-08
- **Ámbito:** lenguaje y marcos de servidor, web y apps móviles. Revisa la decisión de `docs/arquitectura/01-stack.md` y `05-clientes-y-api.md`.
- **Cómo se hizo:** seis defensores (uno por opción) presentaron un alegato y después una réplica tras leer a los demás; un informe neutral reunió evidencias; tres jueces puntuaron desde tres ópticas (mantenimiento por una persona con agentes, producto móvil, auto-alojamiento). Las cifras y versiones proceden de ese material; lo que nadie comprobó se marca como tal en la sección 5.

## 1. Resumen

1. **Sale mejor parada la familia TypeScript de extremo a extremo, pero no la pila exactamente como está.** Los seis defensores terminaron recomendando TypeScript; los de Laravel, Flutter, Kotlin Multiplatform y Go retiraron su propia opción.
2. **Los tres jueces dan como ganadora a `typescript-alternativo` en su forma final** (servidor Node sin Next.js, Prisma 7 fijado, interfaz única rebajada a hipótesis): 7,5, 8 y 8. La decisión actual tal como se defendió obtiene 6,5, 7,5 y 5,5.
3. **El margen es pequeño en dos ópticas (1 punto en mantenimiento, 0,5 en producto móvil) y amplio en auto-alojamiento (2,5 puntos)**, donde la decisión actual queda por detrás incluso de Go y de Laravel.
4. **Lo que sí tiene consenso casi unánime es sacar Next.js del servidor ahora**, mientras el esqueleto es pequeño (35 ficheros `.tsx` en `apps/server`). El defensor de la decisión actual lo concedió y dejó de recomendar su opción tal como la presentó.
5. **Queda abierta la decisión de mayor coste recurrente: una sola interfaz (Expo universal) o dos (web React DOM + app React Native).** Nadie tiene datos propios; todos proponen un prototipo acotado de una semana antes de escribir módulos.
6. **La alternativa seria fuera de TypeScript es Laravel + Filament.** Ganaría con claridad si el usuario rebajase el móvil a cliente fino o carcasa WebView/PWA (sin réplica sin conexión ni vista previa del reparto en el dispositivo) y aceptase una web de tipo panel.
7. **Go + SQLite gana solo el criterio de auto-alojamiento** (segundo para ese juez); sería la elección si el objetivo pasara a ser hardware de 512 MB o menos, distribución sin Docker, o un mantenedor que domine Go.
8. **La razón que sobrevive para TypeScript no es portar killbill** (la lógica pura ronda las 900-1.200 líneas y se traduce en días), sino que la especificación exige ejecutar las mismas reglas de reparto y de Listas en servidor y en clientes sin conexión.
9. **Cambios propuestos aunque se mantenga la pila:** rehacer el Dockerfile (hoy 1,16 GB), fijar Prisma 7 contra `@latest`, política de subidas, declarar el push de Expo como dependencia de un tercero sin SLA, capa SQL tipada para la réplica, vectores JSON de las reglas, y corregir dos premisas falsas o no verificadas de `05-clientes-y-api.md` §1.2.
10. **Ninguna afirmación sobre qué lenguaje generan mejor los agentes está medida**; los tres jueces piden que no pese en la decisión.

## 2. Tablas

### 2.1 Opciones por criterio

Valoraciones tomadas de los alegatos, las réplicas y los veredictos. «TS actual» es la decisión documentada con las cuatro enmiendas de su defensor; «TS alternativo» es su forma final tras la réplica (servidor Node sin Next.js, Prisma 7, interfaz única como hipótesis).

| Criterio | TS actual (Next.js + Expo) | TS alternativo (Node sin Next + Expo universal) | Laravel + Filament + Expo | Flutter + servidor TS | Kotlin Multiplatform | Go + SQLite + clientes TS |
|---|---|---|---|---|---|---|
| 1. Mantenimiento por una persona con agentes | Un lenguaje y un `tsc` sobre todo; lastre de Next.js en un papel ajeno, React fijado por Expo y doble vista | Un proceso, un árbol, sin RSC; la interfaz única ahorra pantallas pero no está probada | Menos piezas que ensamblar; dos lenguajes, dos cadenas y dos vías de escritura | Segundo lenguaje desconocido, generación de código y relé push propio | El ecosistema más ajeno; iteración más lenta; autenticación a mano | Segundo lenguaje desconocido, frontera de código generado, autenticación a mano |
| 2. Apps móviles | Expo nativo: cámara, push por el servicio de Expo, `expo-sqlite`; riesgo de que la app quede por detrás de la web | Mismo Expo nativo; una sola capa evita el retraso de la app | Mismo Expo; reglas duplicadas en PHP y TypeScript | Muy buena en móvil (Drift, compilación local); push exige relé propio; iOS menos nativo | Android e iOS estables; bibliotecas clave con pocos mantenedores; relé propio | Mismo Expo; previsualización de reparto duplicada |
| 3. Web de gestión | React DOM + Tailwind + Radix, sin equivalente a Filament: CRUD a mano | react-native-web sin tablas ni primitivas de escritorio; escape por `.web.tsx` | La mejor en CRUD web; aspecto de panel y viaje al servidor por interacción | Canvas, sin HTML real, accesibilidad opcional; ninguna referencia la usa para web | Web en Beta sobre canvas | SPA React + Radix; `sqlc` más verboso por pantalla |
| 4. Auto-alojamiento | 2 contenedores; imagen de 1,16 GB hoy; 115-336 MiB medidos; superficie RSC | 2 contenedores; un árbol; unos 101 MB frente a 175 MB (una ejecución); imagen sin medir | 2 contenedores; base FrankenPHP 200-210 MB comprimida; supervisor; memoria sin medir | Mismo servidor Node sin Next; relé push central que operar | JVM sin ventaja; sin medir | 1 contenedor, unos 30 MB de imagen, 11-17 MiB (medido en Beszel, no en fogarr) |
| 5. Modularidad sin duplicar reglas | Reglas una vez; cada pantalla dos veces | Reglas una vez; pantallas una vez salvo las `.web.tsx` | Rompe «reglas una vez»; plugins de Filament solo en web | Rompe «reglas una vez» (copia en Dart) | Reglas compartidas en Kotlin común; variante B las duplica | Rompe «reglas una vez» (Go y TypeScript) |
| 6. Portar killbill y migrar datos | Lógica y pruebas en el mismo lenguaje; la interfaz se reescribe igualmente | Igual que la actual; interfaz reescrita una vez | Lógica a PHP en días; interfaz no se reaprovecha | Lógica se queda en TS; 600-1.000 líneas duplicadas en Dart | Todo se reescribe; el coste más alto | Dominio en 2-4 días; unas 400 líneas duplicadas |
| 7. Madurez, riesgo a 5 años, colaboradores | Prisma 8 en rc como `latest`, oRPC con un mantenedor, ritmo de Expo; mayor cantera web | Añade el riesgo de react-native-web; quita RSC; Hono 5 recién salida | Calendario de soporte publicado; Scramble y Wayfinder en 0.x | Cadencia estable; riesgo de patrocinio de Google; dos lenguajes por módulo | JetBrains y Google detrás; MCP en 0.16; web en Beta | Promesa de compatibilidad de Go; encaje con el público auto-alojado |
| 8. Experiencia del usuario | Conocida en servidor y web; nueva en móvil | Metro y Expo en el camino crítico de la web desde el primer día | La pila que mejor conoce en servidor y web; móvil nuevo | Dart y Flutter desde cero | Kotlin, Gradle, Compose y Xcode desde cero | Go desde cero (`go` no está instalado) |

### 2.2 Puntuaciones de los jueces (sobre 10)

| Opción | Mantenimiento | Producto móvil | Auto-alojamiento | Media |
|---|---|---|---|---|
| typescript-alternativo (forma final) | 7,5 | 8 | 8 | 7,8 |
| typescript-actual | 6,5 | 7,5 | 5,5 | 6,5 |
| binario-unico (Go) | 4 | 6,5 | 7,5 | 6,0 |
| laravel | 5 | 6,5 | 6 | 5,8 |
| flutter | 3,5 | 6 | 5 | 4,8 |
| kotlin-multiplatform | 2 | 4,5 | 3,5 | 3,3 |

- Ganadora para los tres jueces: `typescript-alternativo`.
- Segunda: `typescript-actual` para mantenimiento y producto móvil; `binario-unico` para auto-alojamiento.
- La media es aritmética simple, añadida aquí para ordenar la tabla; los jueces no la calcularon ni ponderaron sus ópticas.
- La nota de producto móvil de la ganadora supone que el prototipo de Expo universal sale bien; si falla, ese juez sitúa su repliegue (servidor Node + SPA React + Expo nativo) en torno a 7,5.
- El juez de mantenimiento indica que Laravel subiría a 8 o más si el móvil bajase a cliente fino o WebView.

## 3. Las opciones

### 3.1 typescript-actual — Next.js 16 + Expo, con cuatro enmiendas

**Pila.** TypeScript 6.0.3 en monorepo pnpm sobre Node 24; Next.js 16.5.1 (App Router, `standalone`) con React 19.3.0, Tailwind 4 y Radix; oRPC 1.17.3 contract-first con zod 4.6.7 y OpenAPI 3.1; Prisma 7.10.1 sobre PostgreSQL 18; pg-boss 12.41; Better Auth 1.7.30; Expo SDK 58.1.1 con React Native 0.88, `expo-router`, `expo-sqlite`, `expo-camera` y `expo-notifications`. Enmiendas del alegato: rehacer el Dockerfile, limitar el heap de Node, tratar Next.js como adaptador sustituible y fijar una política de subidas.

**Ventajas alegadas.**
- Reglas escritas una vez y ejecutadas en servidor, web y app sin conexión.
- Tipado de extremo a extremo sin generar código; un cambio de esquema rompe `tsc` en los tres sitios.
- Contrato REST versionado con OpenAPI, adecuado para una app de tienda contra servidores de versiones distintas.
- Módulos de primera parte de Expo para cámara, push, SQLite y almacenamiento seguro; el servicio push de Expo evita operar un relé.
- Experiencia previa del usuario en servidor y web; dos contenedores sin Redis.
- `packages/*` no depende de Next ni de Expo.

**Desventajas admitidas.**
- Imagen de 1,16 GB (707 MB de un `node_modules` duplicado, 88 MB de pnpm).
- Memoria: 115 MiB al arrancar, 336 MiB tras 600 peticiones sin límite de heap, 173 MiB en reposo.
- Next.js no está pensado como servidor de API con trabajador en el mismo proceso; RSC aporta poco porque todo pasa por la API.
- Cada pantalla `web + app` se escribe dos veces: «el mayor coste recurrente de la decisión».
- Ritmo de Expo (cuatro SDK en 2026), React fijado por Expo en toda la web, `nodeLinker: hoisted`.
- Prisma en transición (`latest` apunta a `8.0.0-rc.41`); oRPC depende de una persona (641 commits frente a 5).
- Sin equivalente a Filament para CRUD.
- El argumento de portar killbill está inflado en `01-stack.md`.

**Coste de adopción.** Nulo según el alegato (es el esqueleto existente); enmiendas en 2-3 días; paridad web con killbill en 1-2 semanas con agentes (sin medir). El juez de mantenimiento marca como dudoso «coste nulo»: cada pantalla sobre App Router encarece la salida.

**En qué escenario ganaría.** Si el prototipo sin Next.js revelase un coste oculto (por ejemplo, que Better Auth o el emparejamiento dependan de Next), o si una medición mostrase que la imagen adelgazada funciona sin doble árbol y la prioridad absoluta fuese sustituir killbill en semanas.

**Posición final de su defensor.** Ya no la recomienda tal cual: mantiene lenguaje, contrato, PostgreSQL, pg-boss, Better Auth, Prisma 7 y Expo; propone sustituir Next.js ya y decidir la interfaz con un prototipo.

### 3.2 typescript-alternativo — servidor Node sin Next.js + Expo universal

**Pila.** TypeScript 6.0.3 en monorepo pnpm con dos piezas. `apps/app`: una sola interfaz para web, Android e iOS con Expo SDK 58, `expo-router` y `react-native-web` ~0.21.4, web exportada como SPA estática, pantallas densas de escritorio como `.web.tsx` con React DOM. `apps/server`: un proceso Node 24 con Hono 4.13.24 (o Fastify 5.12.8), oRPC + zod + OpenAPI, Better Auth, pg-boss, PostgreSQL 18, MCP y SSE, sirviendo también los estáticos. Protocolo de sincronización propio. El alegato inicial proponía Drizzle 0.45.4 (o Kysely) y Uniwind; ambos se retiraron en la réplica: Prisma 7 fijado y `StyleSheet` + tokens.

**Ventajas alegadas.**
- Las pantallas `web + app` se escriben una vez.
- Un proceso Node sin capa de renderizado: un único árbol en la imagen, sin `instrumentation.ts` ni `--conditions=react-server`.
- Sin RSC como superficie de ataque (CVE-2025-55182) en servidores que terceros actualizan tarde.
- Desaparece el acoplamiento de la versión de React de la web con Expo.
- Playwright sobre la exportación web como bucle de verificación para agentes.

**Desventajas admitidas.**
- Metro, Expo y react-native-web en el camino crítico de la web desde el primer día; el hito «la web sustituye a killbill» llega más tarde.
- react-native-web sin tablas ni primitivas de escritorio; cada `.web.tsx` vuelve a ser una pantalla duplicada.
- Futuro incierto de react-native-web; capa de estilos universal volátil.
- Sin precedente auto-alojado: Karakeep y Linkwarden usan dos interfaces. Handoff (empresa con equipo) dice que «la web móvil es en la práctica una cuarta plataforma».
- Hono 5.0.0 salió el mismo día del debate.
- Gráficas (Recharts es solo DOM) y primera carga más pesada.

**Coste de adopción.** Bajo en código, medio en aprendizaje: 1-2 semanas con agentes para rehacer el esqueleto (estimación propia, no verificada); se conservan `packages/core`, `packages/modules/*` y `packages/api`.

**En qué escenario perdería.** Si la web de escritorio densa pasa a ser el uso principal, si la prioridad absoluta es sustituir killbill cuanto antes con tecnología conocida, o si el prototipo de Expo universal fracasa. Su repliegue es servidor Node + SPA React (Vite, Tailwind, Radix) + Expo solo para móvil.

**Posición final de su defensor.** Mantiene con firmeza la mitad de servidor; rebaja la interfaz única a hipótesis que hay que probar. «La propuesta completa tal como la formulé en la primera ronda ya no la recomiendo».

### 3.3 laravel — Laravel 13 + Filament 5 + app Expo

**Pila.** PHP 8.5, Laravel 13 (v13.45.0), Filament 5 (v5.12.5) sobre Livewire 4; PostgreSQL 18 con Eloquent; cola y planificador con el driver `database`; un contenedor FrankenPHP con supervisor más PostgreSQL; API REST con Sanctum, `spatie/laravel-data` y OpenAPI con `dedoc/scramble` 0.13; `laravel/mcp` 1.3; móvil con Expo SDK 58 en TypeScript y cliente generado desde OpenAPI. NativePHP Mobile 4.9 descartado para v1.

**Ventajas alegadas.**
- Un recurso de Filament da tabla, filtros, formulario, relaciones y exportación en un archivo.
- Multi-tenencia de panel y plugins por módulo.
- Autenticación, colas, planificador, notificaciones, i18n y pruebas en el framework.
- Calendario de soporte publicado; Laravel Boost y `laravel/mcp` oficiales.
- La pila que mejor conoce el usuario (tres proyectos).

**Desventajas admitidas.**
- Dos lenguajes sin eliminar ninguno: el móvil sigue siendo TypeScript.
- Reglas de reparto y de Listas duplicadas en PHP y TypeScript; incumple literalmente `02-gastos.md` (línea 928).
- Tipado más débil: DTO, OpenAPI inferido (Scramble 0.x) y cliente generado.
- Dos vías de escritura (Livewire y API) sostenidas por disciplina.
- Filament solo ahorra la mitad web de pantallas que en su mayoría son `web + app`.
- Sin ventaja en auto-alojamiento; sin medición de memoria.

**Coste de adopción.** Medio: se descarta servidor y paquetes compartidos del esqueleto, se conserva la app Expo; se reescriben los documentos de arquitectura 01, 02, 04 y 05; lógica de killbill a PHP en «días, no semanas» (estimación sin medir).

**En qué escenario ganaría.** Si la web de gestión fuera el cliente principal y el móvil un cliente fino o una carcasa WebView/PWA, o si la app móvil se aplazase indefinidamente. Los defensores de ambas opciones TypeScript y los tres jueces coinciden en que en ese caso sería la mejor opción.

**Posición final de su defensor.** Baja de «algo peor» a «claramente peor que TypeScript de extremo a extremo» con los requisitos escritos.

### 3.4 flutter — Flutter para Android, iOS y web + servidor TypeScript

**Pila.** Flutter 3.50.2 (Dart 3.14.2) con Riverpod, go_router, Drift 2.35.4 para réplica y cola, cliente Dart generado desde el OpenAPI de oRPC, `firebase_messaging` y `unifiedpush`; servidor Node 24 + Hono + oRPC + Prisma 7 + PostgreSQL 18 sin la capa web de Next.js; paquete Dart `fogarr_domain` con las reglas que ejecuta el cliente. Variante conservadora (modelo Immich): servidor y web actuales intactos y Flutter solo en móvil.

**Ventajas alegadas.**
- Una sola capa de pantallas para las tres plataformas.
- Drift: SQL tipado, migraciones versionadas y consultas reactivas.
- `flutter analyze` y `flutter test` como bucle rápido; plugin oficial para agentes.
- Sin el acoplamiento de React, `nodeLinker: hoisted`, Metro ni EAS; compilación local.
- Cadencia de cuatro estables al año.

**Desventajas admitidas.**
- Segundo lenguaje que el usuario no conoce.
- Rompe «reglas escritas una sola vez».
- Flutter Web: canvas, sin HTML real, accesibilidad opcional; Immich, Ente y AppFlowy hacen su web en Svelte, Next.js y React.
- Se pierde el relé gratuito de Expo: relé propio desde v1 o salir sin push remoto.
- Riesgo de patrocinio; aspecto iOS (Cupertino 61 % de satisfacción).

**Coste de adopción.** Bajo en lo construido, medio-alto en lo que viene: canal de generación del cliente Dart, relé push, 600-1.000 líneas de reglas en Dart, semanas de aprendizaje.

**En qué escenario ganaría.** Si la app móvil pasa a ser el producto y la web un panel secundario, si se asume operar un relé push, o si entra un colaborador estable con experiencia en Flutter.

**Posición final de su defensor.** Ya no la recomienda: «Expo universal ofrece mi única ventaja estructural sin mis tres costes».

### 3.5 kotlin-multiplatform — Compose Multiplatform + Ktor

**Pila.** Kotlin 2.4.20, Compose Multiplatform 1.13.0 para Android, iOS y web (Kotlin/Wasm, Beta); Ktor 3.6.2 sobre JVM 25; PostgreSQL 18 con Exposed y Flyway; db-scheduler; DTO `@Serializable` compartidos; SQLDelight para réplica; FCM/APNs con relé propio; SDK de MCP para Kotlin 0.16.0. Variante B: web aparte en React/TypeScript.

**Ventajas alegadas.**
- Una sola capa de pantallas y un solo lenguaje (variante A).
- Reglas, DTO, validación y cliente en Kotlin común, probados en la JVM.
- Compose para iOS estable desde mayo de 2025; acceso nativo directo, trabajo en segundo plano, variante F-Droid.
- Tipado más estricto que TypeScript (nulabilidad, `Long`, `when` exhaustivo).

**Desventajas admitidas.**
- Web en Beta sobre canvas; la accesibilidad oficial no documenta la web.
- Relé push propio desde el primer día.
- Ninguna experiencia del usuario; iteración más lenta; servidor de lenguaje fuera de IntelliJ en Alpha.
- Sin equivalente a Better Auth; MCP anterior a 1.0; OpenAPI de Ktor experimental.
- Bibliotecas móviles clave con pocos mantenedores.
- Sin ventaja de auto-alojamiento.

**Coste de adopción.** El más alto del debate: se descarta el esqueleto entero, se reescriben los cinco documentos de arquitectura; entre uno y dos meses más hasta el hito de sustituir killbill (estimación propia, no medida).

**En qué escenario ganaría.** Si la app móvil fuera el producto y la web un panel secundario, si el mantenedor viniera de Android, o si Compose para web saliera de Beta con accesibilidad documentada.

**Posición final de su defensor.** No la recomienda, «aún menos que en la primera ronda».

### 3.6 binario-unico — servidor Go + SQLite, clientes TypeScript

**Pila.** Go 1.27, binario estático con subcomandos; chi + Huma (OpenAPI 3.1 desde tipos Go); SQLite con `modernc.org/sqlite`, sqlc y goose (alternativa: PostgreSQL + pgx + River); sesiones propias, go-oidc y TOTP; SDK oficial de MCP para Go v1.9.1; SPA React + Vite incrustada con `go:embed`; Expo SDK 58 para móvil; cliente TypeScript generado.

**Ventajas alegadas.**
- Operación: un contenedor, un fichero de datos, copia de seguridad copiando `/data`, sin subidas de versión mayor de PostgreSQL.
- Imagen de 31 MB y 11-17 MiB en reposo (medido en Beszel 0.18.7, un servidor Go + SQLite comparable).
- Promesa de compatibilidad de Go; menos dependencias; encaje cultural con el auto-alojado.
- El móvil no empeora: se conserva Expo.

**Desventajas admitidas.**
- Dos lenguajes para una persona que no conoce Go: «la debilidad decisiva».
- Rompe «reglas escritas una sola vez» y el tipado sin generación.
- Autenticación a mano; sin SDK de Expo Push mantenido.
- WebP sin cgo: choca con RF-GAS-22 (adjuntos siempre en WebP).
- SQLite obliga a rediseñar piezas ya especificadas sobre PostgreSQL; si se conserva PostgreSQL, casi toda la ventaja desaparece.
- La ventaja de memoria no es decisiva en una Raspberry Pi 4.

**Coste de adopción.** Moderado: dominio en 2-4 días, se rehacen los 124 ficheros de `apps/server`; entre 3 y 6 semanas de retraso más un sobrecoste permanente de frontera (estimación no verificada).

**En qué escenario ganaría.** Hardware de 512 MB o menos, distribución sin Docker, un comantenedor que domine Go, o una medición en Raspberry Pi real que muestre que Node adelgazado + PostgreSQL no baja de unos 400 MB de RAM o unos 500 MB de imagen (umbral del juez de auto-alojamiento).

**Posición final de su defensor.** Retira la recomendación. Deja como aportación que «el punto débil de la decisión actual no es TypeScript»: es Next.js como servidor de API y una imagen veinte o treinta veces mayor de lo habitual.

## 4. Cambios de opinión, concesiones y desacuerdos abiertos

### 4.1 Cambios de opinión de los defensores

| Defensor | ¿Mantiene su opción? | Qué cambió |
|---|---|---|
| typescript-actual | No | Sustituir Next.js pasa de plan B a recomendación inmediata. Admite que infravaloró la doble vista y que heredó una premisa falsa sobre killbill. |
| typescript-alternativo | Sí, solo el núcleo | Retira el cambio de ORM, Uniwind y la réplica sin conexión en web como fortaleza. Rebaja la interfaz única a hipótesis. |
| laravel | No | De «algo peor» a «claramente peor» que TypeScript con los requisitos escritos. |
| flutter | No | La distancia con la decisión actual aumenta: Expo universal le quita su única ventaja estructural. |
| kotlin-multiplatform | No | La variante A «no se sostiene para un ERP». Corrige su afirmación sobre la coma flotante en killbill. |
| binario-unico | No | Admite que comparar 1,16 GB con 31 MB era injusto y que choca con el requisito de WebP. |

### 4.2 Concesiones relevantes

- **Next.js sobra como servidor.** Lo concede typescript-actual: «mi enmienda 3 era la conclusión equivocada». El diseño ya prohíbe Server Actions, saca los widgets de RSC y obliga a que toda mutación pase por `/api/v1`.
- **killbill no es una web densa de escritorio.** La premisa de `05-clientes-y-api.md` §1.2 es falsa: ninguna `<table>`, sin Radix, 33 `max-w-md`, barra inferior. El argumento «12.800 líneas de TSX se copian y adaptan» queda muy debilitado; la interfaz se reescribe en cualquier plan.
- **La doble vista es el coste dominante** y typescript-actual la infravaloró.
- **RSC es superficie de ataque heredada** en servidores que terceros actualizan tarde; typescript-actual no lo había valorado.
- **El acoplamiento de React con Expo lo causa tener Next y Expo juntos**; con un servidor sin React desaparece.
- **Prisma ya no es una ventaja de la opción actual**, aunque nadie propone cambiarlo ahora.
- **El push de Expo se presentó como fortaleza sin declarar el riesgo**: tercero sin contrato y dependencia del modo sin autenticación.
- **Los precedentes directos (Karakeep, Linkwarden) no tienen uso sin conexión serio**: no avalan la parte difícil de fogarr.
- **typescript-alternativo:** su recuento de pantallas era optimista; no hay precedente auto-alojado de la interfaz única; exageró lo que verifica Playwright (no cubre cámara, push, SQLite nativo ni gestos); la ventaja de memoria es modesta.
- **Filament ahorra menos de lo defendido** (solo la mitad web de cada pantalla compartida), pero sigue ganando con claridad en CRUD web y en experiencia previa, según concede typescript-actual.
- **Portar killbill no debe decidir la pila**: coinciden en ello todos los defensores.

### 4.3 Puntos rebatidos que quedan sin resolver entre defensores

- **Cuánto ahorra la interfaz única.** typescript-actual: «el ahorro es real pero menor del 50 % que sugiere la cifra», por los `.web.tsx` y la «cuarta plataforma». typescript-alternativo: 71 pantallas dobles con dos juegos de pruebas y dos sistemas de estilos siguen siendo el mayor coste recurrente para una persona.
- **Si la doble vista es barata con agentes.** typescript-actual citó a Shopify; typescript-alternativo responde que es una empresa con equipos por plataforma y que el texto no habla de equipos pequeños.
- **Estado de react-native-web.** «Solo mantenimiento» según fuentes secundarias; typescript-alternativo opone los canarios y la `0.22.0-rc.0` del 3 de diciembre.
- **Drift frente a `expo-sqlite`.** Flutter sostiene que Drift es mejor herramienta local; typescript-actual responde que no da el protocolo de sincronización y que Drizzle declara `expo-sqlite` como `peerDependency`.
- **SQLite en servidor.** binario-unico: el descarte de `01-stack.md` es exagerado a escala de hogar. typescript-actual: razonable pero no gratis, obliga a rediseñar piezas.
- **Alcance de la duplicación de reglas fuera de TypeScript.** Laravel: «unos cientos de líneas verificables con vectores JSON». binario-unico: la lógica de cliente crece con el tiempo por la réplica de Listas.

### 4.4 Desacuerdos abiertos entre los jueces

- **Segunda opción.** Mantenimiento y producto móvil: typescript-actual. Auto-alojamiento: Go + SQLite, con typescript-actual (5,5) por detrás también de Laravel (6).
- **Cuánto pierde la decisión actual.** Entre 0,5 y 2,5 puntos según la óptica.
- **Hono o Fastify.** Mantenimiento: fijar Hono 4.13.x y subir a la 5 cuando lleve unos meses; advierte de que Fastify ya tiene la 6 en alfa. Auto-alojamiento: prefiere Fastify 5 y considera dudoso que la rama 4 de Hono sea la opción conservadora (no hay garantía publicada de mantenimiento). Producto móvil: cualquiera de las dos.
- **Si la imagen de 1,16 GB es defecto del Dockerfile o de la pila.** El juez de auto-alojamiento lo ve «cierto solo a medias»: el doble árbol existe porque el `standalone` de Next no sirve para la CLI, las semillas ni las migraciones.
- **Recuento de pantallas «solo web».** 48 según mantenimiento y auto-alojamiento; 47 según producto móvil.
- **Puntos de ruptura en killbill.** typescript-alternativo dice 3 usos de `md:`/`lg:`; dos jueces cuentan 1; los tres jueces y typescript-actual coinciden en 32 usos de `sm:` a `xl:`. La conclusión no cambia.
- **La afirmación del informe neutral sobre el relé push.** «Inexacta» (mantenimiento), «falsa para Expo» (producto móvil), no contrastada (auto-alojamiento). Ninguno releyó la documentación de Expo.
- **Propuestas de un solo juez.** Producto móvil: adelantar la app en el calendario, recordatorios locales en v1, vaciado de la cola en segundo plano, reconsiderar OTA, pruebas en dispositivo. Mantenimiento: componentes CRUD genéricos dirigidos por descriptor. Auto-alojamiento: camino de subida de versión mayor de PostgreSQL, presupuesto de imagen en CI, no depender de COOP/COEP ni de HTTPS.
- **Qué decide el prototipo.** Para los tres, la salida de Next.js se mantiene pase lo que pase; el orden entre las dos variantes de interfaz depende del resultado.

## 5. Afirmaciones falsas, dudosas o no verificadas

No conviene apoyarse en ninguna de estas afirmaciones tal como se formularon.

### 5.1 Falsas o corregidas

| Afirmación | Quién | Corrección |
|---|---|---|
| killbill aporta una web densa de escritorio con tablas y Radix | `05-clientes-y-api.md` §1.2; primer alegato de typescript-actual | Falsa. 0 ficheros con `<table`, `radix` no está en `package.json`, 33 `max-w-md`, existen `bottom-nav.tsx` y `manifest.ts`, 54 de 86 `.tsx` son `use client`. Comprobado por los tres jueces. |
| «63 pantallas `web + app` frente a 25 `solo web`» | typescript-alternativo | Falsa en la cifra: 71 filas `web + app`, 47-48 `solo web`, 3 `solo app` en todo `docs/spec`. |
| «87 pantallas `web + app`» y 75 `solo web` | flutter, laravel | 87 y 75 son menciones de texto, no pantallas. |
| «En ambos casos fogarr necesita un relé central operado por el mantenedor, con cualquier framework» | Informe neutral, §4 | Inexacta o falsa para Expo según `05-clientes-y-api.md` §5.3 y cinco defensores: el servicio de Expo es el relé. Nadie releyó la documentación de Expo durante la fase de jueces. |
| «React Native Web 0.21.4 se publicó el 03-12-2026» | Informe neutral, §2 | Falsa según `npm view`: la 0.21.4 es del 8 de octubre; el 3 de diciembre se publicó la `0.22.0-rc.0`. |
| «killbill trabaja con euros en coma flotante» | kotlin-multiplatform | Parcial; retirada. El esquema guarda `amount Int` en céntimos. |
| «Céntimos enteros, sin problemas de coma flotante» | laravel | Parcial; matizada. Los totales de línea del ticket llegan en euros como `number` y pasan por `toCents` (`src/lib/splits.ts`). El riesgo de redondeo existe, acotado a ese punto. |
| Un servidor en Go obliga a renunciar al SDK oficial de MCP | flutter | Falsa: existe `modelcontextprotocol/go-sdk` v1.9.1. |
| Laravel es «la combinación con más reescritura» | flutter | Rebatida por laravel: Kotlin Multiplatform reescribe más. |
| Laravel necesita «cola y planificador aparte» | binario-unico | Inexacta según laravel: mismo contenedor con supervisor, sin Redis. |
| La pila actual reutiliza la interfaz de killbill «casi entera» | kotlin-multiplatform | Retirada. |

### 5.2 Dudosas o exageradas

- **«12.800 líneas de TSX de killbill se copian y adaptan»** (typescript-actual). La cifra es correcta; no cuenta como ventaja de conservar Next.js.
- **«Coste de adopción nulo» y Next.js como «adaptador sustituible» que se puede aplazar** (typescript-actual).
- **«La imagen de 1,16 GB es un defecto del Dockerfile, no de la pila»** (typescript-actual). Cierto solo a medias según el juez de auto-alojamiento.
- **Comparar 1,16 GB con los 31 MB de Beszel** (binario-unico). Injusta, admitido por su autor: Beszel no es fogarr.
- **Réplica sin conexión también en web con `expo-sqlite`** (typescript-alternativo). Retirada. Exige wasm y cabeceras COOP/COEP; que SharedArrayBuffer solo exista en contexto seguro se afirmó por conocimiento de la plataforma, sin comprobarlo.
- **Playwright sobre la exportación web verifica la mayor parte del comportamiento móvil** (typescript-alternativo). Exagerada, concedida.
- **react-native-web en «solo mantenimiento»** (informe neutral, Software Mansion). Fuente secundaria; el proyecto sigue publicando. El riesgo a 5 años sigue siendo mayor que el de React DOM.
- **«Apple rechaza carcasas de web remota (directriz 4.2)»** (`05-clientes-y-api.md` §1.2). No verificable y probablemente exagerada: Home Assistant y Actual Budget usan ese patrón. Que el frontend de Home Assistant se cargue desde el servidor del usuario es una inferencia, no lo dice su documentación de forma explícita.
- **«Fijar Hono en la rama 4» como opción conservadora.** La 5.0.0 salió el día del debate, una hora después de la 4.13.24. La medición de memoria de typescript-alternativo se hizo con Hono 5.0.0, no con la rama que propone.
- **Fastify 5 como refugio estable.** Ya tiene `6.0.0-alpha.6` en `next`.
- **Flutter Web no es adecuado para una web de gestión densa.** typescript-actual lo tomó de `05-clientes-y-api.md` sin comprobarlo; el defensor de Flutter aportó después la documentación que lo respalda.
- **Riesgo de continuidad de oRPC y Better Auth** (laravel): apreciación propia sin datos. Para oRPC sí hay un dato: 641 commits del mantenedor principal frente a 5 del siguiente.
- **CVE-2025-55182.** Aportada con fuentes por typescript-alternativo; el juez de auto-alojamiento no la reverificó y recuerda que una SPA con API reduce la superficie, no el riesgo a cero.

### 5.3 No verificadas o sin medir

- **Calidad de los agentes por lenguaje.** No hay medición comparable. Multi-SWE-bench (modelos de 2025; mide tanto la dificultad de los repositorios como el lenguaje) y SWE-bench Multilingual (muestra pequeña, Claude 3.7 Sonnet) no sirven para decidir. El desglose por lenguaje de SWE-bench Multilingual lo aportó binario-unico; el informe neutral no lo obtuvo.
- **Tamaño de la imagen adelgazada.** «Menos de 400 MB», «150-250 MB»: nadie lo midió.
- **Memoria.** 101 MB (Hono) frente a 175 MB (Next): una ejecución en macOS sin Docker. 115-336 MiB: OrbStack con un esqueleto casi vacío. Ninguna medición en Raspberry Pi o NAS, ni de Laravel ni de la JVM.
- **Informes de Next.js creciendo hasta 1-2 GB:** anecdóticos, de foros.
- **Estimaciones de esfuerzo.** Todas son de parte y sin medir: 1-2 semanas para paridad web con killbill; 1-2 semanas para rehacer el esqueleto sobre Hono; «días» para portar la lógica a PHP; 2-4 días a Go; 3-6 semanas de retraso con Go; 1-2 meses con Kotlin.
- **Compatibilidad de Uniwind 1.14 con Expo SDK 58** y con la exportación web; compatibilidad de `@hono/node-server` con Hono 4.13.
- **Comportamiento de COOP/COEP tras proxies inversos** habituales en auto-alojamiento.
- **Licencia del servicio de PowerSync** (Apache-2.0 en el repositorio, FSL en la documentación) y sus requisitos (512 MiB según un alegato, 1 GB por contenedor según el informe neutral).
- **Que el servicio push de Expo siga admitiendo envíos sin credenciales del proyecto:** verificado por typescript-actual en la primera ronda, no reverificado por los jueces.
- **Que Serverpod carezca de OIDC, 2FA u OpenAPI;** licencia de los plugins de Firebase y SecureStorage de NativePHP; existencia de una versión estable de Room 3 para KMP.
- **Tamaño de los binarios Wasm de Compose:** testimonios de la comunidad, de versiones distintas.
- **Estado del equipo de Flutter y del fork Flock en 2026:** sin datos.
- **Cifras que no cuadran entre alegatos** (no afectan a las conclusiones): lógica pura de killbill 900, 1.161 o 1.200 líneas; pruebas 5.168, 5.571 o 3.133 (solo `src/lib`); esqueleto de fogarr entre 9.028 y 9.553 líneas; Prisma `8.0.0-rc.40` (cita de `01-stack.md`) frente a `rc.41` (`npm view`).

## 6. Cambios propuestos a la arquitectura actual

Lista de lo que propusieron defensores y jueces. Se indica entre paréntesis cuando la propuesta es de un solo juez.

### 6.1 Aplicables sin cambiar de pila

**Imagen y operación**
- Rehacer el Dockerfile con un único árbol: CLI, migraciones y semillas empaquetadas, sin pnpm ni `tsx` en la etapa final.
- Limitar el heap con `--max-old-space-size` y recomendar un `mem_limit` en `docker-compose.yml`.
- Fijar un presupuesto de tamaño comprobado en CI y publicar imágenes multi-arquitectura (auto-alojamiento).
- Medir en una Raspberry Pi 4 o un NAS real y publicar las cifras como requisitos mínimos.
- Documentar y probar la subida de versión mayor de PostgreSQL y el acoplamiento de `postgresql-client-18`; conservar del `entrypoint.sh` el volcado previo a migrar y el aborto si la base es más nueva que la imagen (auto-alojamiento).

**Versiones**
- Prisma 7 con versión exacta; regla de Renovate y aviso en `AGENTS.md` contra `prisma@latest`. Revisar el ORM cuando Prisma 8 o Drizzle 1.0 sean estables.
- oRPC en la rama 1, aislado tras `@fogarr/api`; tratar el `openapi.json` versionado como el contrato real con las apps de tienda.
- Una subida de Expo SDK al año, la que obligue Apple; versiones mayores solo con ventana planificada.

**Móvil y sincronización**
- Declarar el servicio push de Expo como dependencia de un tercero sin SLA. Mantener `PushProvider` y documentar la salida (`getDevicePushTokenAsync` más relé propio sin estado) sin construirla.
- Capa SQL tipada con migraciones versionadas para la réplica y la cola de escrituras, en lugar de `expo-sqlite` a pelo.
- Recordatorios locales en v1 en lugar de «primera versión menor tras v1» (producto móvil).
- Revisar el vaciado de la cola en segundo plano que `05` §6.4 deja fuera de v1 (producto móvil).
- Reconsiderar «sin actualizaciones OTA en v1» (producto móvil).
- Pruebas en dispositivo o simulador para cámara, emparejamiento, lista sin conexión y push, por ejemplo con Maestro (producto móvil).
- Adelantar la app en el calendario y abrir ya las cuentas de desarrollador, TestFlight y la prueba cerrada de Google (producto móvil).
- Decidir qué pasa con el uso desde el navegador del móvil mientras no haya app en tiendas: como mínimo, manifiesto instalable y aviso claro de «sin conexión» (producto móvil).
- No hacer depender ninguna función de COOP/COEP ni de HTTPS (auto-alojamiento).

**Dominio y web**
- Exportar las pruebas de `domain/` como vectores JSON de referencia; sirven de oráculo para la migración de killbill, en especial el paso `toCents` de las líneas de ticket.
- Componentes CRUD genéricos dirigidos por el descriptor del módulo y los esquemas zod (tabla con filtros, formulario, detalle) para Mascotas, Vehículos y Mantenimiento: la respuesta a Filament sin cambiar de lenguaje (mantenimiento).

**Documentación**
- Corregir `05-clientes-y-api.md` §1.2 y `01-stack.md`: retirar la premisa de la web densa heredada de killbill y el argumento de portar killbill como razón de la pila. La razón que sobrevive es ejecutar las mismas reglas en servidor y cliente sin conexión.
- Rebajar la afirmación de que Apple rechaza las carcasas WebView a riesgo no verificado.

### 6.2 Cambios que implican cambiar la pila

**Con consenso de los seis defensores y los tres jueces**
- Sacar Next.js del servidor ahora: un proceso Node 24 que sirva la API oRPC, el trabajador pg-boss, MCP, SSE y los estáticos de la web. Montar oRPC por su adaptador `fetch`, `node` o `fastify` para que el marco HTTP sea sustituible. Elección entre Hono 4.13.x y Fastify 5 abierta (sección 4.4).
- Eliminar con ello `instrumentation.ts`, `import "server-only"`, `--conditions=react-server` y la regla «una sola versión de React en todo el repositorio, la que marque Expo».
- La web se sirve como estáticos en cualquiera de las dos variantes de interfaz.

**Pendiente de un prototipo**
- Prototipo acotado de una semana con Expo universal sobre los hooks compartidos, antes de escribir módulos:
  - Lista de la compra con réplica, editor de reparto y captura de ticket, en web, Android e iOS.
  - Una pantalla densa `solo web` con tabla y gráfica como `.web.tsx`.
  - Estilos con `StyleSheet` + tokens, no con Uniwind ni NativeWind 5.
  - Playwright sobre la exportación web.
  - Criterios escritos de antemano: escritorio aceptable, fluidez en un Android de gama media real, aspecto en el navegador del móvil, Metro en monorepo sin días de diagnóstico; medir además imagen y memoria.
- Si sale bien: una sola interfaz (`apps/app`).
- Si sale mal: SPA React con Vite, Tailwind y Radix para la web y Expo solo para móvil.

**Descartados por ahora por quienes los propusieron**
- Cambiar de ORM a Drizzle o Kysely.
- SQLite como motor del servidor: queda como posible evolución, no como requisito.
- Motores de sincronización externos (PowerSync, Zero, Electric): se mantiene el protocolo propio. TanStack DB queda como candidato cuando salga la 1.0 final.
- Cambiar de lenguaje (PHP, Dart, Kotlin, Go) con los requisitos tal como están escritos.

## 7. Preguntas para el usuario

Las respuestas a estas preguntas inclinarían la decisión; el debate no puede contestarlas.

1. **¿Es firme el requisito móvil tal como está escrito?** Es decir, app nativa con réplica sin conexión de Listas y vista previa del reparto en el dispositivo. Si aceptas un cliente fino o una carcasa WebView/PWA, Laravel + Filament pasa a ser la mejor opción para los defensores de TypeScript y de Laravel y para los tres jueces.
2. **¿Cuánto pesa tu experiencia con Laravel y Filament frente a compartir reglas entre servidor y cliente?** Con Laravel revisarías con más criterio el código de servidor y web, a cambio de dos lenguajes y reglas duplicadas.
3. **¿Qué usa más la familia: el móvil o la web de escritorio?** Si la web densa de escritorio es el uso principal, pierde la interfaz única y gana la doble vista (o Laravel si además se cumple la pregunta 1).
4. **¿Se usa hoy killbill como PWA desde el navegador del móvil?** El plan actual deja la web sin uso sin conexión hasta que la app esté en tiendas, lo que sería un retroceso.
5. **¿Qué urge más: sustituir killbill cuanto antes o reducir el coste recurrente a cinco años?** Lo primero favorece la web en React DOM con tecnología conocida; lo segundo, probar la interfaz única.
6. **¿Aceptas dedicar una semana a un prototipo de Expo universal antes de escribir módulos, y con qué criterios lo darías por bueno o por fallido?**
7. **¿Cuál es el hardware mínimo que quieres soportar?** Raspberry Pi 4 con 2 GB o más mantiene la decisión; 512 MB o distribución sin Docker reabre Go + SQLite.
8. **¿Quieres atraer colaboradores, y de qué perfil?** Next.js + Tailwind + Radix tiene la mayor cantera web; PHP/Laravel y Go tienen base en el mundo auto-alojado; una interfaz en primitivas de React Native reduce la cantera, pero permite entregar una función tocando una sola capa.
9. **¿Aceptas depender del servicio push de Expo (tercero, sin SLA, modo sin autenticación), o prefieres asumir desde el principio un relé propio?** Solo lo segundo quita la penalización a Flutter y Kotlin.
10. **¿Estarías dispuesto a operar algún servicio central del proyecto (relé push, instancia de demostración para Apple)?**
11. **¿Hay o habrá un comantenedor con experiencia en Flutter, Kotlin/Android o Go?** Es la condición que citan esos tres defensores para reabrir su opción.
12. **¿Se mantiene el requisito de adjuntos en WebP (RF-GAS-22) y PostgreSQL como único motor?** Ambos condicionan la opción Go.
13. **¿Hono 4 o Fastify 5 para el servidor?** Los jueces no coinciden; es una decisión menor pero hay que tomarla si sale Next.js.

## 8. Fuentes citadas en el debate

**Registros y API consultados el 2026-12-08**
- `npm view` (next, expo, react-native, react-native-web, expo-router, expo-sqlite, @orpc/server, zod, better-auth, pg-boss, typescript, prisma, @prisma/client, drizzle-orm, kysely, hono, fastify, @capacitor/core, nativewind, uniwind, tamagui, react-strict-dom, @tanstack/db, @tanstack/offline-transactions, vite, openapi-typescript, @hey-api/openapi-ts, @openapitools/openapi-generator-cli).
- Packagist (laravel/framework, filament/filament, livewire/livewire, laravel/mcp, laravel/boost, laravel/ai, laravel/sanctum, laravel/octane, spatie/laravel-data, dedoc/scramble, laravel/wayfinder, prism-php/prism, nativephp/mobile).
- pub.dev y `releases_macos.json` de Flutter.
- API de GitHub (middleapi/orpc, immich-app/immich, ente-io/ente, JetBrains/compose-multiplatform, Kotlin/kotlin-lsp, modelcontextprotocol/go-sdk, pocketbase, go-vikunja, henrygd/beszel, gen2brain/webp y otros), go.dev/dl, proxy.golang.org, Docker Hub.

**Documentación y anuncios oficiales**
- https://expo.dev/changelog/sdk-58
- https://expo.dev/blog/app-store-connect-minimum-sdk-26
- Blog de Expo, «Expo Router SDK 58» (2026-11-30)
- https://docs.expo.dev/push-notifications/sending-notifications
- https://docs.expo.dev/push-notifications/sending-notifications-custom/
- https://docs.expo.dev/guides/new-architecture
- Documentación de `expo-sqlite` para SDK 58
- Documentación de Next.js (trabajos en segundo plano, `instrumentation.ts`, servidor propio y `standalone`)
- https://nextjs.org/blog/CVE-2025-66478, react.dev y NVD (CVE-2025-55182)
- https://prisma.io/docs/prisma-orm/release-status y blog de Prisma (2026-09-09)
- https://laravel.com/docs/13.x/releases y https://laravel.com/docs/13.x/boost
- https://nativephp.com/docs/mobile/4 (introducción, bases de datos, hoja de ruta) y https://nativephp.com/plugins
- https://docs.flutter.dev/release/whats-new
- https://docs.flutter.dev/platform-integration/web/wasm
- https://docs.flutter.dev/ai/mcp-server
- https://flutter.dev/blog/flutter-q2-2026-survey
- https://flutter.dev/blog/flutter-darts-2026-roadmap
- https://kotlinlang.org/docs/multiplatform/supported-platforms.html
- https://kotlinlang.org/docs/multiplatform/compose-accessibility.html
- https://kotlinlang.org/docs/js-to-kotlin-interop.html
- https://blog.jetbrains.com/kotlin/2025/09/compose-multiplatform-1-9-0-compose-for-web-beta/
- https://ktor.io/docs/openapi-spec-generation.html
- https://developer.android.com/kotlin/multiplatform/room
- https://docs.powersync.com/intro/self-hosting y documentación de Zero
- https://docs.ntfy.sh/config/
- https://ionic.io/blog/announcing-capacitor-8

**Proyectos de referencia**
- https://immich.app/blog/sync-v2 y docs.immich.app/developer/architecture
- contributors.home-assistant.io/companion/apple/architecture
- https://companion.home-assistant.io/docs/notifications/notification-local
- https://developers.home-assistant.io/docs/android/architecture/overview
- Documentación de Ente (servidor «museum») y `rust/README.md`

**Fuentes secundarias y de opinión**
- Shopify, «Native is now the future of mobile at Shopify» (shopify.engineering/back-to-native, 2026-09-10)
- Handoff, charla de App.js Conf (2026-06-08)
- Software Mansion, «React Native in 2026»
- https://github.com/necolas/react-native-web/discussions/2646
- https://laravel-news.com/filament-5, https://laravel-news.com/nativephp-v4-supernative, https://laravel-news.com/nativephp-mobile-security-advisories
- ma.ttias.be (memoria de Octane con FrankenPHP)
- https://www.helpnetsecurity.com/2025/01/17/bitwarden-native-mobile-applications/
- TechCrunch, The New Stack, DevClass y omgubuntu.co.uk (patrocinio de Flutter)
- slack-chats.kotlinlang.org (tamaños de Wasm)

**Benchmarks**
- https://arxiv.org/html/2504.02605v1 (Multi-SWE-bench)
- https://swebench.com/multilingual

**Mediciones propias de los defensores**
- Imagen construida con `docker/Dockerfile` y `docker history`; `docker stats` del contenedor del esqueleto y de `postgres:18-alpine`; `henrygd/beszel:0.18.7`.
- Ejecuciones en macOS con el `standalone` de Next y con un servidor Hono.
- Recuentos con `grep` y `wc` sobre `/Users/jeromo/Dev/killbill` (solo lectura) y sobre este repositorio (`docs/spec`, `apps/`, `packages/`, `docker/`).

**Documentos del repositorio**
- `docs/arquitectura/01-stack.md`
- `docs/arquitectura/04-convenciones.md`
- `docs/arquitectura/05-clientes-y-api.md` (§1.2, §4, §5.3-5.5, §6)
- `docs/spec/02-gastos.md` (línea 928 y RF-GAS-22)
