import { useEffect, useState } from "react";
import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";

/** «Hoy» en la zona del hogar; se vuelve a mirar al volver a la ventana (una pestaña abierta desde ayer). */
export function useToday(timeZone: string): PlainDate {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setNow(new Date());
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return todayIn(timeZone, now);
}
