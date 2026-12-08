// `pnpm image:check`: compila la imagen del servidor, mide su tamaño y la arranca de verdad
// con `docker compose` (PostgreSQL incluido) para comprobar que migra, siembra, responde y
// sirve la web. Objetivos: docs/arquitectura/01-stack.md, apartado 6.
//
//   node scripts/check-image.mjs              compila fogarr:check, mide y prueba
//   node scripts/check-image.mjs --no-build   usa una imagen ya compilada (FOGARR_IMAGE o fogarr:check)
//   node scripts/check-image.mjs --no-smoke   solo compila y mide
//   node scripts/check-image.mjs --platform=linux/arm64 --no-smoke
//                                             compila y mide OTRA arquitectura (la imagen se
//                                             publica en amd64 y arm64, y arm64 pesa más)
//
// Sale con código 1 si el tamaño supera el LÍMITE (en la arquitectura medida) o si la prueba
// de arranque falla. Lo que supera un OBJETIVO sin llegar al límite sale como «AVISO».
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TARGET_MB = 350;
const LIMIT_MB = 450;
const TARGET_RSS_MIB = 150;
const MB = 1000 * 1000; // megabytes decimales, como `docker images`

const root = join(import.meta.dirname, "..");
const args = new Set(process.argv.slice(2));
const platform = [...args].find((arg) => arg.startsWith("--platform="))?.slice("--platform=".length);
const platformArgs = platform ? ["--platform", platform] : [];
const image = process.env.FOGARR_IMAGE ?? (platform ? `fogarr:check-${platform.replaceAll("/", "-")}` : "fogarr:check");
const port = Number(process.env.FOGARR_CHECK_PORT ?? 3987);
const project = `fogarr-check-${process.pid}`;

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { cwd: root, encoding: "utf8", ...options });
  if (result.error) throw result.error;
  return result;
}
function must(command, commandArgs, options = {}) {
  const result = run(command, commandArgs, options);
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(" ")} falló (${result.status}):\n${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}
const fail = (message) => {
  console.error(`image:check: FALLA: ${message}`);
  process.exitCode = 1;
};
let warnings = 0;
const warn = (message) => {
  warnings += 1;
  console.log(`image:check: AVISO: ${message}`);
};

if (run("docker", ["version", "--format", "{{.Server.Version}}"]).status !== 0) {
  console.error("image:check: Docker no responde en esta máquina; no se puede comprobar la imagen.");
  process.exit(1);
}

// ---------------------------------------------------------------- 1. Compilar y medir
if (!args.has("--no-build")) {
  console.log(`image:check: compilando ${image}…`);
  const build = run("docker", ["build", ...platformArgs, "-f", "docker/Dockerfile", "-t", image, "."], { stdio: "inherit" });
  if (build.status !== 0) process.exit(1);
}
const [bytes, arch] = must("docker", ["image", "inspect", image, "--format", "{{.Size}} {{.Os}}/{{.Architecture}}"]).split(" ");
const sizeMb = Math.round(Number(bytes) / MB);
console.log(`image:check: tamaño sin comprimir de ${image} (${arch}): ${sizeMb} MB (objetivo ≤ ${TARGET_MB}, límite ${LIMIT_MB})`);
if (sizeMb > LIMIT_MB) fail(`la imagen pesa ${sizeMb} MB y el límite es ${LIMIT_MB} MB`);
else if (sizeMb > TARGET_MB) warn(`la imagen pesa ${sizeMb} MB, por encima del objetivo de ${TARGET_MB} MB (margen hasta el límite: ${LIMIT_MB - sizeMb} MB)`);
if (platform && arch !== platform) fail(`se pidió ${platform} y la imagen ${image} es ${arch}`);

// La imagen no lleva herramientas de desarrollo ni código fuente.
const listing = must("docker", [
  "run", "--rm", ...platformArgs, "--entrypoint", "sh", image, "-c",
  "ls /app; ls /app/node_modules | grep -c . ; for t in pnpm npm tsx; do command -v $t || true; done; ls /app/node_modules | grep -x -e tsx -e typescript -e vitest -e esbuild -e vite -e react-dom || true",
]);
for (const forbidden of ["pnpm", "npm", "tsx", "typescript", "vitest", "esbuild", "vite", "react-dom", "src"]) {
  if (listing.split("\n").some((line) => line === forbidden || line.endsWith(`/${forbidden}`))) {
    fail(`la imagen contiene «${forbidden}»`);
  }
}
// La web se sirve sin mapas de fuente (pesan más que el resto de la web; apps/web/vite.config.ts).
const maps = must("docker", [
  "run", "--rm", ...platformArgs, "--entrypoint", "sh", image, "-c", "find /app/public -name '*.map*' | head -3",
]);
if (maps) fail(`la imagen sirve mapas de fuente de la web: ${maps.split("\n").join(", ")}`);
// En el árbol de producción no hay herramientas de migración ajenas, interfaz ni otros
// controladores de base de datos: solo lo que el servidor importa (`apps/server/build.mjs` lo
// comprueba al compilar). `react` sí está: es dependencia «peer» de `use-intl`, del que el
// servidor usa `use-intl/core` (sin React).
const stray = must("docker", [
  "run", "--rm", ...platformArgs, "--entrypoint", "sh", image, "-c",
  "cd /app/node_modules && ls -d react-dom scheduler mysql2 @radix-ui prisma @prisma 2>/dev/null || true",
]).split("\n").filter(Boolean);
if (stray.length > 0) fail(`el árbol de dependencias de la imagen contiene paquetes que el servidor no usa: ${stray.join(", ")}`);
// Las migraciones van en la imagen como SQL plano, una carpeta por propietario.
const migrations = must("docker", [
  "run", "--rm", ...platformArgs, "--entrypoint", "sh", image, "-c", "ls /app/migrations/core | head -1",
]);
if (!migrations.endsWith(".sql")) fail("la imagen no contiene /app/migrations/core/*.sql");

// ---------------------------------------------------------------- 2. Arrancar de verdad
if (!args.has("--no-smoke")) {
  const dir = mkdtempSync(join(tmpdir(), "fogarr-image-check-"));
  const envFile = join(dir, "check.env");
  const override = join(dir, "override.yml");
  writeFileSync(
    envFile,
    [
      `FOGARR_URL=http://localhost:${port}`,
      `FOGARR_SECRET=${randomBytes(36).toString("base64")}`,
      `POSTGRES_PASSWORD=${randomBytes(24).toString("hex")}`,
      `FOGARR_PORT=${port}`,
      `FOGARR_IMAGE=${image}`,
      "FOGARR_INSTANCE_NAME=Comprobación de imagen",
      "",
    ].join("\n"),
  );
  writeFileSync(override, `services:\n  app:\n    env_file:\n      - path: ${envFile}\n        required: true\n`);
  const compose = ["compose", "-p", project, "--env-file", envFile, "-f", "docker-compose.yml", "-f", override];
  const base = `http://127.0.0.1:${port}`;
  try {
    must("docker", [...compose, "up", "-d", "--no-build"]);
    const app = must("docker", [...compose, "ps", "-q", "app"]);

    let health = "";
    for (let attempt = 0; attempt < 60 && health !== "healthy"; attempt += 1) {
      health = must("docker", ["inspect", "--format", "{{.State.Health.Status}}", app]);
      if (health !== "healthy") await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (health !== "healthy") throw new Error(`el contenedor no llega a «healthy» (estado: ${health})`);

    const check = async (name, path, test, init) => {
      const response = await fetch(`${base}${path}`, init);
      const body = await response.text();
      const problem = test(response, body);
      if (problem) fail(`${name}: ${problem}`);
      else console.log(`image:check: ok · ${name}`);
    };
    await check("GET /api/health", "/api/health", (r, body) => {
      const json = JSON.parse(body);
      return r.status === 200 && json.status === "ok" && json.db === "ok" ? null : `${r.status} ${body}`;
    });
    await check("GET /api/v1/meta", "/api/v1/meta", (r, body) =>
      r.status === 200 && JSON.parse(body).app === "fogarr" && r.headers.get("x-fogarr-api-revision") ? null : `${r.status} ${body}`,
    );
    await check("GET /api/v1/openapi.json", "/api/v1/openapi.json", (r, body) =>
      r.status === 200 && JSON.parse(body).paths["/meta"] ? null : `${r.status}`,
    );
    await check("GET /api/no-existe (404 JSON)", "/api/no-existe", (r) =>
      r.status === 404 && (r.headers.get("content-type") ?? "").includes("json") ? null : `${r.status}`,
    );
    let script = "";
    await check("GET / (web)", "/", (r, body) => {
      script = /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(body)?.[1] ?? "";
      const csp = r.headers.get("content-security-policy") ?? "";
      if (r.status !== 200 || !body.includes('<div id="root">')) return `${r.status}: no es la carcasa de la web`;
      if (!csp.includes("script-src 'self'")) return "falta la CSP";
      if (r.headers.get("cache-control") !== "no-cache") return "index.html debe ir con Cache-Control: no-cache";
      return script ? null : "index.html no referencia ningún script de /assets";
    });
    await check("GET /h/preview/expenses (respaldo de SPA)", "/h/preview/expenses", (r, body) =>
      r.status === 200 && body.includes('<div id="root">') ? null : `${r.status}`,
    );
    await check(
      `GET ${script} (inmutable y precomprimido)`,
      script,
      (r) =>
        r.status === 200 && (r.headers.get("cache-control") ?? "").includes("immutable") && r.headers.get("content-encoding") === "br"
          ? null
          : `${r.status} cache=${r.headers.get("cache-control")} encoding=${r.headers.get("content-encoding")}`,
      { headers: { "accept-encoding": "br" } },
    );

    const version = must("docker", [...compose, "exec", "-T", "app", "fogarr", "version"]);
    console.log(`image:check: ok · fogarr version → ${version}`);
    // Las semillas son idempotentes: se pueden repetir.
    must("docker", [...compose, "exec", "-T", "app", "fogarr", "seed"]);
    console.log("image:check: ok · fogarr seed (segunda vez)");

    const user = must("docker", [...compose, "exec", "-T", "app", "id", "-u"]);
    if (user === "0") fail("el contenedor se ejecuta como root");
    // Memoria residente del proceso del servidor (PID 1), en reposo. Se mide y se publica.
    const rssKb = Number(must("docker", [...compose, "exec", "-T", "app", "sh", "-c", "awk '/VmRSS/ { print $2 }' /proc/1/status"]));
    const rssMib = Math.round(rssKb / 1024);
    console.log(`image:check: memoria en reposo del servidor (RSS): ${rssMib} MiB (objetivo ≤ ${TARGET_RSS_MIB})`);
    if (rssMib > TARGET_RSS_MIB) warn(`la memoria en reposo (${rssMib} MiB) supera el objetivo de ${TARGET_RSS_MIB} MiB`);

    // El arranque aplicó las migraciones con `fogarr migrate` y, repetido, no hace nada.
    const logs = run("docker", [...compose, "logs", "--no-color", "app"]);
    const startupLogs = `${logs.stdout}\n${logs.stderr}`;
    if (!/Migraciones aplicadas: \d+ \(core\/0001_init/.test(startupLogs)) fail("los registros del arranque no muestran las migraciones aplicadas");
    else console.log("image:check: ok · migraciones aplicadas en el arranque");
    const again = must("docker", [...compose, "exec", "-T", "app", "fogarr", "migrate"]);
    if (!/al día/.test(again)) fail(`\`fogarr migrate\` repetido no dice que está al día: ${again}`);
    else console.log("image:check: ok · fogarr migrate (segunda vez: nada pendiente)");

    // Parada ordenada: UNA sola línea de «parada ordenada» y salida limpia.
    must("docker", [...compose, "stop", "-t", "20", "app"]);
    const stopLogs = run("docker", [...compose, "logs", "--no-color", "app"]).stdout;
    const stops = stopLogs.split("\n").filter((line) => line.includes("parada ordenada")).length;
    const exitCode = must("docker", ["inspect", "--format", "{{.State.ExitCode}}", app]);
    if (stops !== 1) fail(`la parada se registró ${stops} veces (debe ser 1)`);
    else if (exitCode !== "0") fail(`el servidor terminó con código ${exitCode} tras SIGTERM`);
    else console.log("image:check: ok · parada ordenada (una vez, código 0)");
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    console.error(run("docker", [...compose, "logs", "--tail", "60", "app"]).stdout);
  } finally {
    run("docker", [...compose, "down", "-v", "--remove-orphans"]);
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(
  process.exitCode
    ? "image:check: con fallos"
    : warnings > 0
      ? `image:check: correcto, con ${warnings} aviso(s) (ver «AVISO» arriba)`
      : "image:check: todo correcto",
);
