import type { ComponentProps } from "react";
import { cn } from "./cn";

export type ProgressTone = "primary" | "success" | "danger";

// `accent-color` no llega a la barra: el borde a cero de la hoja base ya le quita el aspecto
// nativo, y Chromium pasa a pintar `<progress>` con sus colores fijos. Se pinta con los
// seudoelementos de cada navegador, una clase por cada uno: juntos en una misma regla, el que
// un navegador no conoce la anularía entera.
const FILL: Record<ProgressTone, string> = {
  primary: "[&::-moz-progress-bar]:bg-primary [&::-webkit-progress-value]:bg-primary",
  success: "[&::-moz-progress-bar]:bg-success [&::-webkit-progress-value]:bg-success",
  danger: "[&::-moz-progress-bar]:bg-danger [&::-webkit-progress-value]:bg-danger",
};

export interface ProgressBarProps extends Omit<ComponentProps<"progress">, "value" | "max"> {
  value: number;
  max: number;
  tone?: ProgressTone | undefined;
}

/** Barra de progreso con valor. El fondo lo pinta el propio elemento en Firefox y `-webkit-progress-bar` en los demás. */
export function ProgressBar({ tone = "primary", className, ...props }: ProgressBarProps) {
  return <progress className={cn("h-2 w-full appearance-none bg-border [&::-webkit-progress-bar]:bg-border", FILL[tone], className)} {...props} />;
}
