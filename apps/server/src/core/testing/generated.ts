/**
 * El texto sin lo que se genera al azar o con el reloj: identificadores (cuid2 y UUID) y la hora en
 * milisegundos de una línea del registro. Para comprobar que un importe NO sale: buscado en el texto
 * entero, «4000» aparece de vez en cuando dentro de un identificador y la prueba falla sin motivo.
 */
export function withoutGenerated(text: string): string {
  return text
    .replace(/(?<![A-Za-z0-9])[a-z][a-z0-9]{23}(?![A-Za-z0-9])/g, "<id>")
    .replace(/(?<![A-Za-z0-9])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![A-Za-z0-9])/gi, "<uuid>")
    .replace(/"time":\d{13}(?!\d)/g, '"time":"<hora>"');
}
