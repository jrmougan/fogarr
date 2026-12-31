/**
 * Descripción de un gasto para el texto de un aviso. Admite 200 caracteres contados como puntos de código,
 * pero un parámetro de `notify` mide unidades UTF-16: una llena de emojis se recorta para que el aviso no
 * impida la escritura de la que sale.
 */
export const noticeDescription = (description: string): string => (description.length <= 200 ? description : Array.from(description).slice(0, 100).join(""));
