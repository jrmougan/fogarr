// `pnpm image:check`: compila la imagen del servidor, mide su tamaño y la arranca de verdad
// con `docker compose` (PostgreSQL incluido) para comprobar que migra, siembra, responde,
// sirve la web, ejecuta trabajos programados y hace y restaura copias de seguridad. Objetivos: docs/arquitectura/01-stack.md, apartado 6.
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
// Solo Node ya ocupa más de 100 MB: por debajo de esto, lo que ha fallado es la medición.
const MIN_MB = 100;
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
const [, arch] = must("docker", ["image", "inspect", image, "--format", "{{.Size}} {{.Os}}/{{.Architecture}}"]).split(" ");
// El tamaño es la suma de las capas sin comprimir (lo que da `docker images` con el almacén
// clásico). NO se usa `.Size` de `docker image inspect`: con el almacén de imágenes de
// containerd (Docker Desktop, GitHub Actions) suma además las capas comprimidas y la imagen
// parecería un tercio más grande.
//
// Ese mismo almacén solo desempaqueta al cargarla la imagen de la arquitectura de la máquina: la
// de otra (arm64 en el CI) queda comprimida y `docker history` da 0 en TODAS sus capas. Crear un
// contenedor, sin arrancarlo, la desempaqueta.
must("docker", ["rm", "-v", must("docker", ["create", ...platformArgs, image])]);
const bytes = must("docker", ["history", "--no-trunc", "--human=false", "--format", "{{.Size}}", image])
  .split("\n")
  .reduce((total, line) => total + Number(line), 0);
// Una medida que no mide nada no protege el límite: es un error, no «0 MB».
if (!Number.isFinite(bytes) || bytes < MIN_MB * MB) {
  console.error(`image:check: FALLA: el tamaño medido de ${image} (${arch}) no es creíble (${bytes} bytes): docker history no ha dado el tamaño de las capas`);
  process.exit(1);
}
const sizeMb = Math.round(bytes / MB);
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
// Las copias de seguridad usan el cliente de PostgreSQL 18 y `tar` de la imagen.
const tools = must("docker", [
  "run", "--rm", ...platformArgs, "--entrypoint", "sh", image, "-c",
  "pg_dump --version; psql --version; tar --version | head -1",
]);
if (!/pg_dump \(PostgreSQL\) 18\./.test(tools) || !/psql \(PostgreSQL\) 18\./.test(tools) || !/tar/.test(tools)) fail(`faltan pg_dump 18, psql 18 o tar en la imagen: ${tools}`);
else console.log("image:check: ok · pg_dump 18, psql 18 y tar en la imagen");

// ---------------------------------------------------------------- 2. Arrancar de verdad
if (!args.has("--no-smoke")) {
  const dir = mkdtempSync(join(tmpdir(), "fogarr-image-check-"));
  const dbPassword = randomBytes(24).toString("hex");
  const envFile = join(dir, "check.env");
  const override = join(dir, "override.yml");
  writeFileSync(
    envFile,
    [
      `FOGARR_URL=http://localhost:${port}`,
      `FOGARR_SECRET=${randomBytes(36).toString("base64")}`,
      `POSTGRES_PASSWORD=${dbPassword}`,
      `FOGARR_PORT=${port}`,
      `FOGARR_IMAGE=${image}`,
      "FOGARR_INSTANCE_NAME=Comprobación de imagen",
      // La copia programada, cada minuto: así se ve un trabajo programado ejecutarse de verdad.
      "FOGARR_BACKUP_CRON=* * * * *",
      "",
    ].join("\n"),
  );
  writeFileSync(override, `services:\n  app:\n    env_file:\n      - path: ${envFile}\n        required: true\n`);
  const compose = ["compose", "-p", project, "--env-file", envFile, "-f", "docker-compose.yml", "-f", override];
  const base = `http://127.0.0.1:${port}`;
  try {
    must("docker", [...compose, "up", "-d", "--no-build"]);
    const app = must("docker", [...compose, "ps", "-q", "app"]);
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const waitHealthy = async () => {
      let health = "";
      for (let attempt = 0; attempt < 60 && health !== "healthy"; attempt += 1) {
        health = must("docker", ["inspect", "--format", "{{.State.Health.Status}}", app]);
        if (health !== "healthy") await sleep(2000);
      }
      if (health !== "healthy") throw new Error(`el contenedor no llega a «healthy» (estado: ${health})`);
    };
    await waitHealthy();
    const appLogs = () => {
      const logs = run("docker", [...compose, "logs", "--no-color", "app"]);
      return `${logs.stdout}\n${logs.stderr}`;
    };
    /** Lo que queda sembrado para el ciclo copia → base vacía → restauración. */
    let kept = null;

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
    await check("GET /h/hogar/expenses (respaldo de SPA)", "/h/hogar/expenses", (r, body) =>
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

    // Adjuntos DENTRO del contenedor: instala, entra, sube una imagen (que `sharp` recodifica con
    // sus bibliotecas nativas), la descarga y la borra, con el usuario sin privilegios y el
    // volumen /data.
    {
      const origin = `http://localhost:${port}`;
      const password = randomBytes(12).toString("hex");
      const json = (body) => ({ method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
      const setup = await fetch(`${base}/api/v1/setup`, json({ name: "Comprobación", email: "check@fogarr.test", password, household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } }));
      const { householdId } = await setup.json();
      const signIn = await fetch(`${base}/api/auth/sign-in/email`, json({ email: "check@fogarr.test", password }));
      const cookie = (signIn.headers.getSetCookie().find((value) => value.includes("fogarr_session=")) ?? "").split(";")[0];
      if (setup.status !== 201 || signIn.status !== 200 || !cookie) throw new Error(`no se ha podido instalar o entrar (${setup.status}, ${signIn.status})`);
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      const form = new FormData();
      form.set("file", new File([png], "../../etc/foto.png", { type: "text/html" }));
      const attachments = `/api/v1/households/${householdId}/attachments`;
      let id = "";
      await check("POST …/attachments (subida y recodificación con sharp)", attachments, (r, body) => {
        const created = r.status === 201 ? JSON.parse(body) : {};
        id = created.id ?? "";
        return created.mimeType === "image/webp" && created.hasThumb === true ? null : `${r.status} ${body}`;
      }, { method: "POST", headers: { origin, cookie }, body: form });
      for (const variant of ["original", "thumb"]) {
        const response = await fetch(`${base}${attachments}/${id}/content?variant=${variant}`, { headers: { cookie } });
        const bytes = Buffer.from(await response.arrayBuffer());
        const ok =
          response.status === 200 &&
          response.headers.get("content-type") === "image/webp" &&
          response.headers.get("x-content-type-options") === "nosniff" &&
          (response.headers.get("content-disposition") ?? "").startsWith("inline; filename=") &&
          bytes.subarray(8, 12).toString("latin1") === "WEBP";
        if (ok) console.log(`image:check: ok · GET …/content?variant=${variant} (WebP, nosniff)`);
        else fail(`descarga del adjunto (${variant}): ${response.status} ${response.headers.get("content-type")}`);
      }
      await check("GET …/content sin sesión (401)", `${attachments}/${id}/content`, (r) => (r.status === 401 ? null : `${r.status}`));
      // En el volumen: solo `attachments/<hogar>/<año>/<mes>/<id>[.thumb].webp`, del usuario del contenedor y sin permisos para otros.
      const files = must("docker", [...compose, "exec", "-T", "app", "sh", "-c", "cd /data && find . -type f -not -path './backups/*' -exec stat -c '%u %a %n' {} + | sort -k3"]).split("\n");
      const expected = new RegExp(`^${user} 600 \\./attachments/${householdId}/\\d{4}/\\d{2}/${id}(\\.thumb)?\\.webp$`);
      if (files.length === 2 && files.every((line) => expected.test(line))) console.log("image:check: ok · ficheros en /data/attachments (2, del usuario sin privilegios, modo 600)");
      else fail(`ficheros inesperados en /data: ${files.join(" | ")}`);
      // Un segundo adjunto, que NO se borra: viaja en la copia con adjuntos de más abajo.
      const second = new FormData();
      second.set("file", new File([png], "ticket.png", { type: "image/png" }));
      const keptResponse = await fetch(`${base}${attachments}`, { method: "POST", headers: { origin, cookie }, body: second });
      kept = { origin, email: "check@fogarr.test", password, attachments, id: (await keptResponse.json()).id, householdId, json };
      if (keptResponse.status !== 201 || !kept.id) throw new Error(`no se ha podido subir el segundo adjunto (${keptResponse.status})`);
      await check("DELETE …/attachments/{id}", `${attachments}/${id}`, (r) => (r.status === 200 ? null : `${r.status}`), { method: "DELETE", headers: { origin, cookie, "content-type": "application/json" }, body: "{}" });
      await check("GET …/content tras borrar (404)", `${attachments}/${id}/content`, (r) => (r.status === 404 ? null : `${r.status}`), { headers: { cookie } });
      const afterKb = Number(must("docker", [...compose, "exec", "-T", "app", "sh", "-c", "awk '/VmRSS/ { print $2 }' /proc/1/status"]));
      console.log(`image:check: memoria del servidor tras procesar una imagen (RSS): ${Math.round(afterKb / 1024)} MiB`);
    }

    // El arranque aplicó las migraciones con `fogarr migrate` y, repetido, no hace nada.
    const startupLogs = appLogs();
    if (!/Migraciones aplicadas: \d+ \(core\/0001_init/.test(startupLogs)) fail("los registros del arranque no muestran las migraciones aplicadas");
    else console.log("image:check: ok · migraciones aplicadas en el arranque");
    const again = must("docker", [...compose, "exec", "-T", "app", "fogarr", "migrate"]);
    if (!/al día/.test(again)) fail(`\`fogarr migrate\` repetido no dice que está al día: ${again}`);
    else console.log("image:check: ok · fogarr migrate (segunda vez: nada pendiente)");

    // Cola de trabajos DENTRO del contenedor: arranca (pg-boss instala su esquema en la base
    // recién migrada) y un trabajo programado se ejecuta: la copia automática, cada minuto.
    if (!/cola de trabajos en marcha/.test(startupLogs)) fail("los registros no muestran la cola de trabajos en marcha");
    else console.log("image:check: ok · cola de trabajos en marcha");
    const inData = (script) => must("docker", [...compose, "exec", "-T", "app", "sh", "-c", script]);
    const backupLines = () => inData("stat -c '%u %a %n' /data/backups /data/backups/* 2>/dev/null || true").split("\n").filter(Boolean);
    const AUTO = /^(\d+) 600 \/data\/backups\/fogarr-\d+\.\d+\.\d+[^/ ]*-\d{8}-\d{6}\.sql\.gz$/;
    let auto = [];
    for (let attempt = 0; attempt < 50 && auto.length === 0; attempt += 1) {
      auto = backupLines().filter((line) => AUTO.test(line) && !line.includes("fogarr-manual-"));
      if (auto.length === 0) await sleep(2000);
    }
    if (auto.length === 0) fail("el trabajo programado core.backup.run no ha dejado ninguna copia en /data/backups en 100 s");
    else console.log(`image:check: ok · trabajo programado ejecutado (${auto[0].split("/").at(-1)})`);

    // `fogarr backup --with-attachments` con el usuario sin privilegios: modo 600 en carpeta 700.
    const backupOutput = must("docker", [...compose, "exec", "-T", "app", "fogarr", "backup", "--with-attachments"]);
    const archive = /Copia guardada en (\/data\/backups\/fogarr-manual-[^ ]+\.tar)/.exec(backupOutput)?.[1];
    if (!archive) throw new Error(`\`fogarr backup --with-attachments\` no dice dónde ha guardado la copia: ${backupOutput}`);
    const listed = backupLines();
    const wrong = listed.filter((line) => !(line === `${user} 700 /data/backups` || (line.startsWith(`${user} 600 /data/backups/`) && /\.(sql\.gz|tar)$/.test(line))));
    if (wrong.length > 0 || !listed.some((line) => line.endsWith(archive))) fail(`permisos o ficheros inesperados en /data/backups: ${listed.join(" | ")}`);
    else console.log(`image:check: ok · fogarr backup --with-attachments (${listed.length - 1} copias, modo 600 en carpeta 700, sin restos .partial)`);

    // Ni la contraseña de la base de datos ni la cadena de conexión aparecen en los registros
    // ni en la salida de la orden.
    if (`${appLogs()}\n${backupOutput}`.includes(dbPassword) || /postgres(ql)?:\/\//.test(`${appLogs()}\n${backupOutput}`)) fail("la contraseña o la cadena de conexión de la base de datos aparece en los registros");
    else console.log("image:check: ok · sin contraseña ni cadena de conexión en los registros");

    // Parada ordenada con la cola en marcha: UNA sola línea de «parada ordenada», salida limpia
    // y dentro del plazo del contenedor.
    const stopStarted = Date.now();
    must("docker", [...compose, "stop", "-t", "30", "app"]);
    const stopSeconds = Math.round((Date.now() - stopStarted) / 1000);
    const stopLogs = appLogs();
    const stops = stopLogs.split("\n").filter((line) => line.includes("parada ordenada")).length;
    const exitCode = must("docker", ["inspect", "--format", "{{.State.ExitCode}}", app]);
    if (stops !== 1) fail(`la parada se registró ${stops} veces (debe ser 1)`);
    else if (exitCode !== "0") fail(`el servidor terminó con código ${exitCode} tras SIGTERM`);
    else if (!/cola de trabajos parada/.test(stopLogs)) fail("la parada no registra la cola de trabajos parada");
    else console.log(`image:check: ok · parada ordenada (una vez, código 0, cola parada, ${stopSeconds} s)`);

    // Ciclo completo: base de datos VACÍA y sin adjuntos → `fogarr restore` → el servidor
    // arranca y el usuario de antes entra y descarga su adjunto.
    must("docker", [...compose, "exec", "-T", "db", "psql", "-U", "fogarr", "-d", "postgres", "-q", "-c", "DROP DATABASE fogarr WITH (FORCE)", "-c", "CREATE DATABASE fogarr"]);
    const oneOff = (entrypoint, ...commandArgs) => run("docker", [...compose, "run", "--rm", "--no-deps", "-T", "--entrypoint", entrypoint, "app", ...commandArgs]);
    const wiped = oneOff("sh", "-c", "rm -rf /data/attachments && ls /data");
    if (wiped.status !== 0 || wiped.stdout.trim() !== "backups") throw new Error(`no se ha podido vaciar /data/attachments: ${wiped.stdout}${wiped.stderr}`);
    const unconfirmed = oneOff("fogarr", "restore", archive);
    if (unconfirmed.status === 0) fail("`fogarr restore` sin --yes ni terminal ha restaurado");
    else console.log("image:check: ok · fogarr restore sin confirmación no hace nada");
    const restored = oneOff("fogarr", "restore", archive, "--yes");
    if (restored.status !== 0 || !/Restauración terminada/.test(restored.stdout)) throw new Error(`\`fogarr restore\` ha fallado (${restored.status}):\n${restored.stdout}\n${restored.stderr}`);
    if (`${restored.stdout}${restored.stderr}`.includes(dbPassword)) fail("`fogarr restore` muestra la contraseña de la base de datos");
    console.log("image:check: ok · fogarr restore --yes sobre una base de datos vacía");
    must("docker", [...compose, "up", "-d", "--no-build", "app"]);
    await waitHealthy();
    {
      const signIn = await fetch(`${base}/api/auth/sign-in/email`, kept.json({ email: kept.email, password: kept.password }));
      const cookie = (signIn.headers.getSetCookie().find((value) => value.includes("fogarr_session=")) ?? "").split(";")[0];
      if (signIn.status === 200 && cookie) console.log("image:check: ok · tras restaurar, el usuario de antes inicia sesión");
      else fail(`tras restaurar, el usuario de antes no puede entrar (${signIn.status})`);
      const response = await fetch(`${base}${kept.attachments}/${kept.id}/content`, { headers: { cookie } });
      const bytes = Buffer.from(await response.arrayBuffer());
      if (response.status === 200 && bytes.subarray(8, 12).toString("latin1") === "WEBP") console.log("image:check: ok · tras restaurar, su adjunto se descarga");
      else fail(`tras restaurar, el adjunto no se descarga (${response.status})`);
      const after = appLogs().split("servidor de fogarr a la escucha").at(-1) ?? "";
      if (/cola de trabajos en marcha/.test(after) && !/pre-migrate|Volcado previo/.test(after)) console.log("image:check: ok · tras restaurar, la cola vuelve a arrancar y no hay migraciones pendientes");
      else fail("tras restaurar, la cola no arranca o el arranque encuentra migraciones pendientes");
    }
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
