# Instantáneas del contrato

Una por versión publicada: `v1-r<N>.json` (copia de `openapi.json` en el momento de publicar la revisión `N`). `pnpm api:check` compara el contrato actual con la última instantánea y falla ante cualquier cambio no aditivo.

Todavía no hay ninguna versión publicada, así que esta carpeta está vacía y `pnpm api:check` solo comprueba que `openapi.json` coincide con el contrato.
