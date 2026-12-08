<!-- Título: commit convencional con el módulo como ámbito, en español. Ejemplo:
     feat(vehicles): añade lecturas de cuentakilómetros -->

## Qué cambia y por qué

<!-- Dos o tres frases. Si hay propuesta, basta con lo que no esté ya en ella. -->

## RF afectados

<!-- Identificadores de docs/spec (RF-<MOD>-nn) que este cambio implementa, modifica o
     retira, y qué le pasa a cada uno. Si no toca ninguno, escribe «Ninguno». -->

-

## Propuesta

<!-- Obligatoria si el cambio toca el contrato de la API o el esquema de la base de datos,
     afecta a más de un cliente (web y aplicación) o modifica requisitos
     (docs/cambios/README.md). Marca una de las dos. -->

- [ ] Propuesta: `docs/cambios/<AAAA-MM-DD>-<slug>.md`, marcada `aplicado` en este PR
- [ ] No hace falta: el cambio no toca contrato ni esquema, afecta a un solo cliente y no modifica requisitos

## Especificación

<!-- Marca una de las dos. -->

- [ ] `docs/spec` actualizada en este PR (el comportamiento especificado cambia)
- [ ] `docs/spec` no cambia: el PR implementa los requisitos tal como están escritos, o no toca comportamiento

## Cómo se verificó

<!-- Lo que se ejecutó de verdad, con su resultado. Lo que no se pudo ejecutar, dilo. -->

- [ ] `pnpm check` (incluye `pnpm spec:check`)
- [ ] `pnpm build`
- [ ] `pnpm test:int` (si toca servicios, migraciones o HTTP)
- [ ] `pnpm test:e2e` (si toca pantallas de la web)
- [ ] Las pruebas nuevas citan su `RF` en el título
- Comprobación manual:

## Notas para quien revisa

<!-- Opcional: impacto en datos existentes si hay migración, pantalla `web + app` que queda
     pendiente en un cliente, decisiones tomadas por el camino. -->
