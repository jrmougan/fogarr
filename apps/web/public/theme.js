// Tema elegido a mano, aplicado ANTES del primer pintado (RF-NUC-69). Es un fichero aparte
// y no un script en línea porque la CSP del servidor es `script-src 'self'`. Va sin `defer`
// ni `type="module"` para que bloquee el análisis del HTML: cuesta una petición pequeña
// (revalidada con `no-cache`) a cambio de que no haya parpadeo. Sin preferencia guardada no
// hace nada: la hoja de estilos sigue al sistema con `prefers-color-scheme`.
// La clave y los valores son los de `src/core/theme/theme.ts` (lo comprueba su prueba).
(() => {
  try {
    const theme = window.localStorage.getItem("fogarr_theme");
    if (theme === "light" || theme === "dark") document.documentElement.setAttribute("data-theme", theme);
  } catch {
    // Almacenamiento bloqueado (modo privado estricto): se sigue el tema del sistema.
  }
})();
