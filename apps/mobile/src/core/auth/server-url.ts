// Validación de la dirección del servidor (05-clientes-y-api.md, apartado 4.1). Pura.

export type ServerUrlResult =
  | { ok: true; url: string; apiUrl: string; insecureLocal: boolean }
  | { ok: false; reason: "invalid" | "insecure" };

const LOCAL_SUFFIXES = [".local", ".lan", ".home.arpa"];

/**
 * ¿El anfitrión es de red local o de una VPN? Rangos privados IPv4/IPv6, `localhost`,
 * sufijos locales y el rango 100.64.0.0/10 (CGNAT, RFC 6598), que es el que usan Tailscale
 * y otras VPN de malla: no es enrutable en Internet y el túnel ya cifra el tráfico.
 * Los nombres `*.ts.net` NO se admiten por `http://`: Tailscale da certificados para ellos
 * (`tailscale cert`), así que ahí se exige HTTPS; por `http://` se usa la dirección IP.
 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  // IPv6: bucle local, direcciones únicas locales (fc00::/7) y de enlace local (fe80::/10).
  return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
}

/**
 * Normaliza lo que escribe el usuario: añade `https://` si falta el esquema, quita la
 * barra final y admite subruta. HTTPS es obligatorio salvo hacia redes locales (con aviso
 * explícito en la pantalla). Nunca `http://` hacia Internet.
 */
export function normalizeServerUrl(input: string): ServerUrlResult {
  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: false, reason: "invalid" };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, reason: "invalid" };
  if (!parsed.hostname || parsed.username || parsed.password) return { ok: false, reason: "invalid" };
  const insecure = parsed.protocol === "http:";
  if (insecure && !isLocalHost(parsed.hostname)) return { ok: false, reason: "insecure" };

  const path = parsed.pathname.replace(/\/+$/, "");
  const url = `${parsed.protocol}//${parsed.host}${path}`;
  return { ok: true, url, apiUrl: `${url}/api/v1`, insecureLocal: insecure };
}

/** Rutas de la web que la aplicación puede abrir: solo caracteres de ruta, sin `//` inicial. */
const WEB_PATH = /^\/(?!\/)[A-Za-z0-9/_\-.~%]*$/;

/**
 * «Abrir en la web» (RF-NUC-159): la MISMA ruta en la web del servidor emparejado. Nunca
 * lleva la credencial del dispositivo ni parámetros: una ruta que no tenga forma de ruta se
 * sustituye por la raíz, así un enlace extraño no puede llevar a otro sitio.
 */
export function webUrl(serverUrl: string, path: string): string {
  const safePath = WEB_PATH.test(path) && !path.split("/").includes("..") ? path : "/";
  return `${serverUrl.replace(/\/+$/, "")}${safePath === "/" ? "/" : safePath}`;
}
