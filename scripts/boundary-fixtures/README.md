# Casos de prueba de las fronteras

Árbol mínimo con importaciones PROHIBIDAS a propósito. `scripts/check-boundary-rules.ts`
(parte de `pnpm lint:boundaries`) ejecuta dependency-cruiser aquí y falla si alguna regla
de `.dependency-cruiser.cjs` deja de dispararse. No es código del proyecto: está excluido
del linter, del chequeo de tipos y de la pasada normal de fronteras.
