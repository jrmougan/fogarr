import { z } from "zod";

/** Valor conocido o, si el servidor es más nuevo que el cliente, cualquier otra cadena. */
export type OpenEnum<TKnown extends string> = TKnown | (string & {});

/**
 * Enumerado de salida ABIERTO (05-clientes-y-api.md, apartado 3.2): el esquema acepta
 * cualquier cadena y el tipo incluye el caso desconocido, de modo que una aplicación
 * antigua no se rompe al recibir un valor nuevo. Todo `switch` sobre él lleva rama por
 * defecto. Los valores conocidos se documentan en OpenAPI como `x-known-values`.
 */
export function openEnum<const TValues extends readonly [string, ...string[]]>(
  values: TValues,
): z.ZodType<OpenEnum<TValues[number]>> {
  return z.string().meta({ "x-known-values": [...values] }) as unknown as z.ZodType<
    OpenEnum<TValues[number]>
  >;
}

/** `true` si el valor es uno de los conocidos por este cliente. */
export function isKnownValue<const TValues extends readonly string[]>(
  values: TValues,
  value: string,
): value is TValues[number] {
  return values.includes(value);
}
