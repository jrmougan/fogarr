// Comprobación de salud del contenedor: GET /api/health debe responder 200.
const port = process.env.PORT || 3000;
fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(4000) })
  .then((response) => process.exit(response.ok ? 0 : 1))
  .catch(() => process.exit(1));
