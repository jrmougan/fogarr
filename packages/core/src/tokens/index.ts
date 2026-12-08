/**
 * Tokens de diseño compartidos por las dos carcasas: la web los expone como variables
 * CSS de Tailwind (`apps/web/src/styles.css`) y la aplicación los usa en
 * `StyleSheet`. Sin dependencias.
 */
export const colors = {
  light: {
    background: "#fafaf9",
    surface: "#ffffff",
    border: "#e7e5e4",
    text: "#1c1917",
    textMuted: "#57534e",
    primary: "#b45309",
    onPrimary: "#ffffff",
    danger: "#b91c1c",
    success: "#15803d",
  },
  dark: {
    background: "#0c0a09",
    surface: "#1c1917",
    border: "#44403c",
    text: "#fafaf9",
    textMuted: "#a8a29e",
    primary: "#f59e0b",
    onPrimary: "#1c1917",
    danger: "#f87171",
    success: "#4ade80",
  },
} as const;

export type ColorScheme = keyof typeof colors;
export type ColorToken = keyof (typeof colors)["light"];

/** Espaciado en puntos (dp / px). */
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const radii = { sm: 6, md: 10, lg: 16, full: 9999 } as const;

export const typography = {
  size: { sm: 13, md: 15, lg: 17, xl: 22, xxl: 28 },
  weight: { regular: "400", medium: "500", bold: "700" },
} as const;

/** Objetivo táctil mínimo (44 px en web, 44 pt en la aplicación). */
export const MIN_TOUCH_TARGET = 44;
