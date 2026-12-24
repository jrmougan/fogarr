import type { Locator } from "@playwright/test";

/**
 * Color REALMENTE pintado en un punto de un elemento, sacado de una captura. Sirve para lo que
 * `getComputedStyle` no cuenta bien, como los seudoelementos de `<progress>`.
 *
 * @param at Posición horizontal, de 0 (borde izquierdo) a 1 (derecho); la vertical es el centro.
 */
export async function paintedColor(target: Locator, at: number): Promise<string> {
  // Al centro: Playwright da por visible lo que tapa la barra inferior fija del móvil.
  await target.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  const image = (await target.screenshot({ animations: "disabled" })).toString("base64");
  // Se descodifica en el propio navegador, sin `data:` ni `blob:` en la página (la CSP manda).
  return target.page().evaluate(
    async ({ image, at }) => {
      const bytes = Uint8Array.from(atob(image), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      if (!context) throw new Error("sin lienzo 2D");
      context.drawImage(bitmap, 0, 0);
      const x = Math.min(bitmap.width - 1, Math.round(bitmap.width * at));
      const [r, g, b] = context.getImageData(x, Math.floor(bitmap.height / 2), 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    },
    { image, at },
  );
}
