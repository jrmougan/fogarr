// Proveedor de identidad (OIDC) FALSO para las pruebas: un servidor HTTP local con
// descubrimiento, claves, autorización, canje y `userinfo`. Comprueba de verdad lo que le toca a
// un proveedor (cliente y su secreto, `redirect_uri`, PKCE S256, códigos de un solo uso) y firma
// con RS256, para que el inicio de sesión recorra el mismo camino que con uno real. No pide
// contraseña: `/authorize` vuelve de inmediato con la identidad elegida. Dentro del servidor de
// fogarr no hay ningún proveedor «de prueba»: esto solo existe en esta carpeta.
//
// Dos usos:
//  - Como programa, para Playwright: escucha en `E2E_OIDC_PORT` (3212). El servidor de fogarr se
//    configura con `FOGARR_OIDC_ISSUER=http://127.0.0.1:3212`, `FOGARR_OIDC_CLIENT_ID=fogarr-e2e`
//    y `FOGARR_OIDC_CLIENT_SECRET=e2e-oidc-secret`.
//  - Como biblioteca (`createFakeOidcServer`), para `apps/server/src/sso.int.test.ts`, que además
//    le hace mentir con `behavior`.
//
// Qué identidad entra, por orden:
//  1. La de la cookie `fake_oidc_identity` del navegador (JSON en base64url) en el origen del
//     proveedor: cada prueba elige la suya sin estorbar a las que corren en paralelo.
//  2. La global, fijada con `PUT /__identity`.
// Forma: `{ sub, email, email_verified, name }`, o `{ error: "access_denied" }` para cancelar.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const FAKE_OIDC_CLIENT_ID = "fogarr-e2e";
export const FAKE_OIDC_CLIENT_SECRET = "e2e-oidc-secret";
export const FAKE_OIDC_IDENTITY_COOKIE = "fake_oidc_identity";

const DEFAULT_IDENTITY = { sub: "e2e-sso", email: "sso@fogarr.test", email_verified: true, name: "Sara SSO" };
const CALLBACK_PATH = "/api/auth/callback/oidc";
const CODE_SECONDS = 60;
const MAX_BODY_BYTES = 16 * 1024;

const base64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const sha256url = (value) => createHash("sha256").update(value).digest("base64url");
const sameText = (a, b) => timingSafeEqual(createHash("sha256").update(String(a)).digest(), createHash("sha256").update(String(b)).digest());
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function newKey() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid: randomBytes(8).toString("hex"), privateKey };
}

function signJwt(claims, { kid, privateKey }) {
  const content = `${base64url({ alg: "RS256", typ: "JWT", kid })}.${base64url(claims)}`;
  return `${content}.${sign("RSA-SHA256", Buffer.from(content), privateKey).toString("base64url")}`;
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("cuerpo demasiado grande");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Identidad válida, o `null`: un objeto con `sub` o con `error`. */
function parseIdentity(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && (typeof value.sub === "string" || typeof value.error === "string") ? value : null;
  } catch {
    return null;
  }
}

function cookieIdentity(request) {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === FAKE_OIDC_IDENTITY_COOKIE) return parseIdentity(Buffer.from(value.join("="), "base64url").toString("utf8"));
  }
  return null;
}

/** Credenciales del cliente, en la cabecera `Basic` o en el cuerpo del formulario. */
function clientAuthenticated(request, form, client) {
  const header = request.headers.authorization ?? "";
  let id = form.get("client_id");
  let secret = form.get("client_secret");
  if (header.startsWith("Basic ")) {
    const [user = "", ...rest] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
    const decode = (value) => decodeURIComponent(value.replaceAll("+", " "));
    id = decode(user);
    secret = decode(rest.join(":"));
  }
  return id === client.id && sameText(secret ?? "", client.secret);
}

/**
 * Crea el proveedor, sin escuchar todavía.
 *
 * `behavior` es un objeto MODIFICABLE en caliente con las mentiras posibles (todas opcionales):
 *  - `discovery(document)`: devuelve otro documento de descubrimiento (p. ej. otro `issuer`).
 *  - `discoveryStatus` / `discoveryDelayMs`: descubrimiento caído o lento.
 *  - `claims(claims)`: cambia lo que se firma (`iss`, `aud`, `azp`, `nonce`, `exp`, `email`…).
 *  - `foreignKey`: firma con una clave que no está en `/jwks`.
 *  - `idToken(token)`: cambia el token ya firmado; `undefined` lo omite de la respuesta.
 *  - `tokenStatus` / `tokenDelayMs`: canje que falla o tarda.
 *  - `userinfo(claims)` / `userinfoStatus`: cambia o rompe la respuesta de `/userinfo`.
 */
export function createFakeOidcServer(options = {}) {
  const client = { id: options.clientId ?? FAKE_OIDC_CLIENT_ID, secret: options.clientSecret ?? FAKE_OIDC_CLIENT_SECRET };
  const behavior = options.behavior ?? {};
  const key = newKey();
  let foreignKey = null;
  let identity = options.identity ?? DEFAULT_IDENTITY;
  let issuer = options.issuer ?? "";
  /** Códigos sin canjear y tokens de acceso emitidos, solo en memoria. */
  const codes = new Map();
  const accessTokens = new Map();
  /** Cuántas veces se ha llamado a cada ruta. */
  const hits = {};

  async function handle(request, response) {
    const url = new URL(request.url ?? "/", "http://localhost");
    const route = `${request.method} ${url.pathname}`;
    hits[url.pathname] = (hits[url.pathname] ?? 0) + 1;
    const send = (status, body, headers = {}) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
      response.end(JSON.stringify(body));
    };

    if (route === "GET /health") return send(200, { ok: true });

    if (route === "PUT /__identity") {
      const next = parseIdentity(await readBody(request));
      if (!next) return send(400, { error: "hace falta `sub` o `error`" });
      identity = next;
      return send(200, { ok: true });
    }

    if (route === "GET /.well-known/openid-configuration") {
      if (behavior.discoveryDelayMs) await wait(behavior.discoveryDelayMs);
      if (behavior.discoveryStatus) return send(behavior.discoveryStatus, { error: "server_error" });
      const document = {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["openid", "email", "profile"],
      };
      return send(200, behavior.discovery ? behavior.discovery(document) : document);
    }

    if (route === "GET /jwks") {
      const jwk = createPublicKey(key.privateKey).export({ format: "jwk" });
      return send(200, { keys: [{ ...jwk, kid: key.kid, use: "sig", alg: "RS256" }] });
    }

    if (route === "GET /authorize") {
      const query = url.searchParams;
      const redirectUri = query.get("redirect_uri") ?? "";
      // Con un cliente o una vuelta que no valen, un proveedor NO redirige: enseña el error.
      if (query.get("client_id") !== client.id) return send(400, { error: "invalid_client" });
      if (!URL.canParse(redirectUri) || new URL(redirectUri).pathname !== CALLBACK_PATH) return send(400, { error: "invalid_redirect_uri" });
      const back = (params) => {
        const target = new URL(redirectUri);
        for (const [name, value] of Object.entries({ ...params, state: query.get("state"), iss: issuer })) if (value) target.searchParams.set(name, value);
        response.writeHead(302, { location: target.href, "cache-control": "no-store" });
        response.end();
      };
      const scopes = (query.get("scope") ?? "").split(" ");
      if (query.get("response_type") !== "code" || !scopes.includes("openid") || !query.get("state")) return back({ error: "invalid_request" });
      if (query.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(query.get("code_challenge") ?? "")) return back({ error: "invalid_request" });
      const who = cookieIdentity(request) ?? identity;
      if (who.error) return back({ error: who.error, error_description: "Texto del proveedor que fogarr no debe reenviar" });
      const code = randomBytes(24).toString("base64url");
      codes.set(code, {
        identity: who,
        redirectUri,
        challenge: query.get("code_challenge"),
        nonce: query.get("nonce"),
        scope: scopes.join(" "),
        expiresAt: Date.now() + CODE_SECONDS * 1000,
      });
      return back({ code });
    }

    if (route === "POST /token") {
      const form = new URLSearchParams(await readBody(request));
      if (behavior.tokenDelayMs) await wait(behavior.tokenDelayMs);
      if (behavior.tokenStatus) return send(behavior.tokenStatus, { error: "server_error" });
      if (!clientAuthenticated(request, form, client)) return send(401, { error: "invalid_client" });
      const grant = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const valid =
        form.get("grant_type") === "authorization_code" &&
        grant &&
        grant.expiresAt > Date.now() &&
        grant.redirectUri === form.get("redirect_uri") &&
        sha256url(form.get("code_verifier") ?? "") === grant.challenge;
      if (!valid) return send(400, { error: "invalid_grant" });

      const now = Math.floor(Date.now() / 1000);
      const { sub, ...profile } = grant.identity;
      const base = { iss: issuer, sub, aud: client.id, iat: now, exp: now + 300, ...(grant.nonce ? { nonce: grant.nonce } : {}), ...profile };
      const claims = behavior.claims ? behavior.claims(base) : base;
      if (behavior.foreignKey) foreignKey ??= newKey();
      // Con la clave ajena se conserva el `kid`: quien verifica encuentra una clave, pero no firma ella.
      const signed = signJwt(claims, behavior.foreignKey ? { ...foreignKey, kid: key.kid } : key);
      const accessToken = randomBytes(24).toString("base64url");
      accessTokens.set(accessToken, grant.identity);
      return send(200, {
        access_token: accessToken,
        refresh_token: randomBytes(24).toString("base64url"),
        token_type: "Bearer",
        expires_in: 300,
        scope: grant.scope,
        id_token: behavior.idToken ? behavior.idToken(signed) : signed,
      });
    }

    if (route === "GET /userinfo") {
      if (behavior.userinfoStatus) return send(behavior.userinfoStatus, { error: "server_error" });
      const who = accessTokens.get((request.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!who) return send(401, { error: "invalid_token" });
      return send(200, behavior.userinfo ? behavior.userinfo(who) : who);
    }

    return send(404, { error: "not_found" });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "invalid_request" }));
    });
  });

  return {
    server,
    behavior,
    hits,
    get issuer() {
      return issuer;
    },
    setIdentity(next) {
      identity = next;
    },
    /** Escucha en 127.0.0.1 (puerto 0 = uno libre) y devuelve el emisor. */
    async listen(port = 0) {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      issuer ||= `http://127.0.0.1:${server.address().port}`;
      return issuer;
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const provider = createFakeOidcServer();
  await provider.listen(Number(process.env.E2E_OIDC_PORT ?? 3212));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void provider.close().then(() => process.exit(0)));
}
