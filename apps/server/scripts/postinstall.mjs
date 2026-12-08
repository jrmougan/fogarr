// `postinstall` de @fogarr/server: genera el cliente de Prisma tras `pnpm install`.
// En la copia de producción que hace `pnpm deploy` (etapa `deps` de docker/Dockerfile) no
// hay workspace ni hace falta el cliente (ya va dentro de `dist`): ahí no hace nada.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const serverDir = join(import.meta.dirname, "..");
if (!existsSync(join(serverDir, "../../pnpm-workspace.yaml"))) process.exit(0);

const result = spawnSync("prisma", ["generate"], { cwd: serverDir, stdio: "inherit", shell: true });
process.exit(result.status ?? 1);
