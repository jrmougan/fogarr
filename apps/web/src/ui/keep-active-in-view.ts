/** Lo que marca el enrutador en el enlace de la pantalla abierta. */
const ACTIVE = '[data-status="active"]';

/** Margen en el que el enrutador puede deshacer el desplazamiento tras cambiar de pestaña. */
const SETTLE_MS = 300;

/**
 * `ref` de una tira de pestañas que se desplaza de lado: deja a la vista la activa, al abrir la
 * pantalla y al cambiar de pestaña. Sin esto, en un móvil la pestaña abierta puede quedar fuera y
 * no se sabe dónde se está. Mueve solo la tira, nunca la página.
 */
export function keepActiveInView(strip: HTMLElement | null): (() => void) | undefined {
  if (!strip) return undefined;
  const center = () => {
    const active = strip.querySelector(ACTIVE);
    if (!active) return;
    const outer = strip.getBoundingClientRect();
    const inner = active.getBoundingClientRect();
    if (inner.left >= outer.left && inner.right <= outer.right) return;
    strip.scrollLeft += inner.left - outer.left - (outer.width - inner.width) / 2;
  };
  center();
  // El enrutador cambia la marca sin volver a montar la tira y, unos milisegundos después, la
  // devuelve al desplazamiento que tenía: durante ese rato se vuelve a centrar. Pasado, manda el dedo.
  let changedAt = Number.NEGATIVE_INFINITY;
  const observer = new MutationObserver(() => {
    changedAt = performance.now();
    center();
  });
  const onScroll = () => {
    if (performance.now() - changedAt < SETTLE_MS) center();
  };
  observer.observe(strip, { subtree: true, attributes: true, attributeFilter: ["data-status"] });
  strip.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    observer.disconnect();
    strip.removeEventListener("scroll", onScroll);
  };
}
