# Casos de prueba de `spec:check`

Dos repositorios en miniatura para `scripts/check-spec.ts`, que los analiza en cada
ejecución antes de mirar el repositorio real:

- `valido/`: todos los formatos admitidos de requisito, de cita, de título de prueba y de
  propuesta. No debe dar ningún error, y las definiciones y los requisitos con prueba deben
  ser exactamente los esperados.
- `errores/`: un caso por cada error que la comprobación sabe dar (lista `EXPECTED_ERRORS`
  del script). Si alguno deja de detectarse, o aparece uno no previsto, `pnpm spec:check`
  falla.

No es código ni documentación del proyecto: está excluido del linter, del chequeo de tipos,
de la pasada de fronteras y del propio `spec:check`. Los identificadores usan el prefijo
inventado `DEM`.
