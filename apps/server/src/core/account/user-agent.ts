// Navegador y sistema a partir del `User-Agent` con el que se abrió una sesión (RF-NUC-14). Solo para
// que su dueño la reconozca en una lista: nada se decide con esto, y lo puede escribir cualquiera.

/** En orden: casi todos dicen ser también Chrome o Safari. */
const BROWSERS: ReadonlyArray<[pattern: RegExp, name: string]> = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\b(?:OPR|OPiOS|Opera)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bVivaldi\//, "Vivaldi"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

/** En orden: Android dice ser Linux, y un iPhone, «like Mac OS X». */
const SYSTEMS: ReadonlyArray<[pattern: RegExp, name: string]> = [
  [/\b(?:iPhone|iPod)\b/, "iOS"],
  [/\biPad\b/, "iPadOS"],
  [/\bAndroid\b/, "Android"],
  [/\bWindows\b/, "Windows"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bMacintosh\b|\bMac OS X\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

/** Un `User-Agent` real no llega a la mitad; lo demás no se mira. */
const MAX_LENGTH = 512;

/** `null` en lo que no se reconoce: nunca se devuelve el texto recibido. */
export function parseUserAgent(userAgent: string | null): { browser: string | null; os: string | null } {
  const text = (userAgent ?? "").slice(0, MAX_LENGTH);
  const match = (table: typeof BROWSERS) => table.find(([pattern]) => pattern.test(text))?.[1] ?? null;
  return { browser: match(BROWSERS), os: match(SYSTEMS) };
}
