// Precomprime los estáticos con hash (`dist/assets`) en Brotli y gzip tras `vite build`.
// El servidor los sirve con `serveStatic({ precompressed: true })`: no comprime en caliente.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const dir = join(import.meta.dirname, "../dist/assets");
const COMPRESSIBLE = /\.(js|css|json|svg|map)$/;
const MIN_BYTES = 1024;

let count = 0;
for (const name of readdirSync(dir)) {
  if (!COMPRESSIBLE.test(name)) continue;
  const file = join(dir, name);
  const source = readFileSync(file);
  if (source.length < MIN_BYTES) continue;
  writeFileSync(
    `${file}.br`,
    brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY } }),
  );
  writeFileSync(`${file}.gz`, gzipSync(source, { level: 9 }));
  count += 1;
}
console.log(`precompress: ${count} ficheros comprimidos (br + gz) en dist/assets`);
