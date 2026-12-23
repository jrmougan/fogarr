import { useEffect, useRef, useState } from "react";

/** Lo que se espera desde la última tecla para escribir el texto en la URL. */
const URL_TEXT_DELAY_MS = 300;
const URL_TEXT_MAX = 100;

/**
 * Texto de búsqueda de la URL (`?q=`), o `undefined` si no lo hay. El enrutador lee `?q=2026` como
 * un número: se devuelve como texto.
 */
export function parseTextSearch(value: unknown, max = URL_TEXT_MAX): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  return String(value).trim().slice(0, max) || undefined;
}

/**
 * Texto de un buscador que vive en la URL. Se teclea en estado local (navegar en cada tecla
 * perdería letras) y se escribe en la URL al dejar de teclear. Si la URL cambia por otra vía
 * (atrás, «Ver más» del buscador del hogar), manda la URL.
 */
export function useUrlText(value: string, onChange?: (value: string) => void): [string, (next: string) => void] {
  const [text, setText] = useState(value);
  const timer = useRef<number | undefined>(undefined);
  /** Lo que hemos escrito en la URL y todavía no ha vuelto: verlo llegar no debe pisar lo tecleado después. */
  const sent = useRef<string[]>([]);
  const known = useRef(value);

  useEffect(() => {
    if (known.current === value) return;
    known.current = value;
    const own = sent.current.indexOf(value);
    if (own >= 0) {
      sent.current = sent.current.slice(own + 1);
      return;
    }
    sent.current = [];
    window.clearTimeout(timer.current);
    setText(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function change(next: string): void {
    setText(next);
    window.clearTimeout(timer.current);
    if (!onChange) return;
    timer.current = window.setTimeout(() => {
      const query = parseTextSearch(next) ?? "";
      if (query === (sent.current.at(-1) ?? known.current)) return;
      sent.current.push(query);
      onChange(query);
    }, URL_TEXT_DELAY_MS);
  }
  return [text, change];
}
