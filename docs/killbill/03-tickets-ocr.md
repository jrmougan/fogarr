# killbill — Flujo de tickets y OCR (comportamiento actual)

> Ingeniería inversa del repositorio `killbill` en el commit `05c38df` (2026-09-28).
> Objetivo: poder reimplementar en fogarr la función «dividir un gasto fotografiando el ticket» sin volver a mirar killbill.
>
> Convención de este documento:
> - **[V]** = verificado leyendo el código (y, cuando existen, los tests).
> - **[S]** = suposición o inferencia no comprobable solo con el código.
> - Las rutas de archivo son relativas a la raíz de killbill salvo que se indique lo contrario.

---

## 1. Resumen funcional

El usuario, al dar de alta un gasto, pulsa «Escanear recibo», hace una foto (o elige una imagen) y la app:

1. Envía la imagen a `POST /api/ocr`, que la valida y se la pasa a un modelo de visión (Gemini; si falla, OpenRouter). El modelo devuelve un JSON estructurado: tienda, categoría sugerida, líneas (`description`, `quantity`, `price`, `total`) y total.
2. Muestra una pantalla de confirmación («Recibo detectado») con las primeras líneas y el total. El usuario elige «Usar estos datos» o «Descartar».
3. Si acepta, rellena el formulario: importe, concepto (tienda), categoría y el «Desglose de ticket» editable.
4. En espacios de **exactamente dos miembros**, cada línea se puede marcar como «½» (común), «Yo» o la inicial de la otra persona. El reparto del gasto se deriva de esas marcas.
5. Al guardar, la imagen se sube con `POST /api/upload` (se almacena en disco) y el gasto se crea con `POST /api/expenses`, que persiste las líneas en la tabla `ReceiptLineItem` (en céntimos) y los `Split` por persona.

Puntos clave que conviene tener presentes desde el principio:

- **El OCR no persiste nada.** `/api/ocr` es una función pura «imagen → JSON»; no guarda la imagen, ni la respuesta del modelo, ni qué proveedor respondió. **[V]**
- **La imagen viaja dos veces**: una a `/api/ocr` (al escanear) y otra a `/api/upload` (al guardar). `AGENTS.md` afirma lo contrario («se sube y se pasa la ruta al OCR»), pero es documentación obsoleta. **[V]**
- **La asignación por líneas solo existe en la UI para 2 miembros.** El algoritmo de servidor sí es N-way, pero la interfaz oculta los botones de asignación en grupos de 3 o más. **[V]**
- **El importe final es la suma de las líneas, no el total leído por el modelo** (véase RN-31). **[V]**
- No hay tratamiento explícito de descuentos, impuestos ni propinas: todo depende de lo que el modelo devuelva como líneas. **[V]**

---

## 2. Mapa de archivos

| Archivo | Papel |
|---|---|
| `src/app/api/ocr/route.ts` | Endpoint OCR: sesión, límites de uso, validación de imagen, llamada al proveedor. |
| `src/lib/receipt-ocr-ai.ts` | Prompt, esquema JSON, llamadas a Gemini y OpenRouter, validación y reparación de la respuesta, conmutación entre proveedores. |
| `src/lib/receipt-ocr-ai.test.ts` | 15 tests del anterior (parseo, reparación, conmutación). |
| `src/lib/receipt-image.ts` | Tipos MIME admitidos, tamaño máximo y validación por *magic numbers*. |
| `src/app/api/upload/route.ts` | Almacenamiento de la imagen en `public/uploads`. |
| `src/lib/receipt.ts` (+ test) | `buildReceiptLineItems`: líneas en euros (float) → filas `ReceiptLineItem` en céntimos. |
| `src/lib/receipt-read.ts` (+ test) | Lectura: filas en céntimos → DTO en euros para la UI; forma mínima para recalcular splits. |
| `src/lib/splits.ts` (+ `splits.test.ts`, `splits-lines.test.ts`) | Reparto por líneas (`calculateSplitAmounts` y su gemelo en céntimos), `hasExclusiveReceiptItems`, `rescaleSplits`. |
| `src/app/api/expenses/route.ts` | `POST`: crea gasto + splits + líneas + asiento de ledger. |
| `src/app/api/expenses/[id]/route.ts` | `PATCH`: reescribe líneas y splits al editar. |
| `src/app/api/expenses/[id]/receipt-lines/route.ts` (+ test) | `GET` del desglose persistido (céntimos). |
| `src/app/api/expenses/[id]/share/route.ts` | Promoción de gasto personal a compartido; recalcula splits desde las líneas. |
| `src/app/expenses/new/page.tsx` | UI de alta: escaneo, confirmación, desglose, asignación, envío. |
| `src/app/expense/[id]/edit/client.tsx` | UI de edición: reescaneo sin confirmación, desglose, envío. |
| `src/app/expense/[id]/page.tsx` | Detalle: desglose de solo lectura e imagen del ticket. |
| `src/components/expense/split-editor.tsx` | Editor de reparto N-way (iguales, importes, porcentajes, favor). |
| `src/mcp/tools/ocr.ts`, `src/mcp/tools/finance.ts` | Herramientas MCP `parse_receipt` y `get_expense_receipt_breakdown`. |
| `src/lib/ocr_parser.ts` (+ test) | **Código muerto**: analizador de texto por expresiones regulares de la época anterior al modelo de visión. |
| `src/lib/rate-limit.ts` | Limitador de ventana fija en memoria. |
| `src/app/api/cron/purge/route.ts` | Único sitio donde se borran imágenes del disco. |

---

## 3. Entidades y campos implicados

### 3.1 `ReceiptLineItem` (tabla) **[V]** — `prisma/schema.prisma`

| Campo | Tipo | Notas |
|---|---|---|
| `id` | String (cuid) | PK. |
| `expenseId` | String | FK a `Expense`, `onDelete: Cascade`. Índice. |
| `description` | String | Se recorta a 191 caracteres al escribir. |
| `quantity` | Float, por defecto 1 | Admite fracciones (productos al peso). |
| `unitPrice` | Int | Precio unitario en **céntimos**. |
| `lineTotal` | Int | Total de línea en **céntimos**. Puede ser negativo (promociones). |
| `position` | Int, por defecto 0 | Orden original del ticket (índice del array). |
| `assignedToId` | String? | Usuario al que se carga el 100 % de la línea; `null` = común. FK a `User`, `onDelete: SetNull`. Índice. |
| `createdAt`, `updatedAt` | DateTime | |

No existe la restricción `lineTotal == quantity * unitPrice`: los tres valores se guardan tal como llegan. **[V]**

### 3.2 Campos de `Expense` relacionados **[V]**

- `receiptUrl: String?` — ruta relativa `/uploads/<uuid>.<ext>` (o cualquier cadena; no se valida, véase RN-45).
- `lineItems: ReceiptLineItem[]`.
- `splitStrategy: EQUAL | CUSTOM | EXCLUSIVE | ITEMIZED | null` — `ITEMIZED` = «derivado de las líneas del ticket (parte común repartida + líneas exclusivas)».
- `amount: Int` (céntimos), `splits: Split[]` (`userId`, `amount` en céntimos).
- La antigua columna JSON `Expense.receiptData` (euros en float) **ya no existe**: se eliminó en la migración `20260709100000_phase5_contract_drops`. El nombre sobrevive solo como campo del cuerpo de `POST /api/expenses`.

### 3.3 DTO en tránsito (no persistidos) **[V]**

```ts
// Respuesta del modelo y de /api/ocr (euros, float)
interface ReceiptAIItem { description: string; quantity: number; price: number; total: number }
interface ReceiptAIResult { store: string; category: string; items: ReceiptAIItem[]; total: number }

// DTO de UI y cuerpo de POST/PATCH (euros, float) — src/types/index.ts
interface ReceiptItem {
  description: string; quantity: number; price: number; total: number;
  assignedTo?: string | null; // userId = exclusiva; null = común
}
```

**Asimetría de unidades**: el cliente y el cuerpo de las peticiones trabajan en **euros con decimales**; la base de datos y `GET …/receipt-lines` en **céntimos enteros**. La conversión es `toCents(x) = Math.round(x * 100)` al escribir y `cents / 100` al leer (`src/lib/currency.ts`).

---

## 4. Reglas de negocio

### 4.1 Captura y validación de la imagen

- **RN-01** — La captura se hace con un `<input type="file" accept="image/*" capture="environment">` oculto, disparado por el botón «Escanear recibo» del paso de importe. En móvil abre la cámara trasera. *(`src/app/expenses/new/page.tsx`)* **[V]**
- **RN-02** — En la pantalla de edición el `<input>` es `accept="image/*"` **sin** `capture`: permite elegir de la galería. *(`src/app/expense/[id]/edit/client.tsx`)* **[V]**
- **RN-03** — El cliente no redimensiona, comprime ni convierte la imagen: envía el archivo tal cual. *(mismo archivo)* **[V]**
- **RN-04** — Tipos MIME admitidos: `image/png`, `image/jpeg`, `image/webp`. Cualquier otro → 400. *(`src/lib/receipt-image.ts`, `src/app/api/upload/route.ts`)* **[V]**
- **RN-05** — Tamaño máximo: 8 MB (`8 * 1024 * 1024` bytes), tanto en OCR como en subida. Excederlo → 413. *(ídem)* **[V]**
- **RN-06** — Tras el filtro por MIME se validan los **bytes reales** (los primeros 12): JPEG `FF D8 FF`, PNG `89 50 4E 47`, GIF `47 49 46 38`, WEBP `RIFF….WEBP`. Menos de 12 bytes o firma desconocida → 400 `Invalid image file`. La validación ocurre **antes** de gastar una llamada al proveedor. *(`src/lib/receipt-image.ts`)* **[V]**
- **RN-07** — Rareza: la firma GIF pasa la comprobación de bytes, pero `image/gif` no está en la lista de MIME. Un GIF solo entra si el cliente declara un MIME permitido, y entonces se guarda con la extensión de ese MIME. *(ídem)* **[V]**

### 4.2 Límites de uso del OCR

- **RN-08** — `/api/ocr` exige sesión (`getSession()`); sin ella → 401. Las sesiones de invitado están permitidas. *(`src/app/api/ocr/route.ts`)* **[V]**
- **RN-09** — Límite por usuario: **10 peticiones cada 5 minutos**, clave `ocr:user:<userId>`. Superado → 429 con cabecera `Retry-After` (segundos). *(ídem)* **[V]**
- **RN-10** — Límite adicional para invitados: **50 peticiones cada 24 h por espacio**, clave `ocr:space:<groupId>`. Mensaje: «Se alcanzó el límite diario de escaneos de este espacio.» *(ídem)* **[V]**
- **RN-11** — El contador se incrementa **antes** de leer y validar el archivo: una petición rechazada por tipo o tamaño también consume cuota. Los reintentos del usuario también. *(ídem)* **[V]**
- **RN-12** — El limitador es de ventana fija, en memoria del proceso: se pierde al reiniciar y no se comparte entre instancias. Queda **desactivado por completo** si `TEST_ROUTES_ENABLED=true`. *(`src/lib/rate-limit.ts`)* **[V]**
- **RN-13** — `/api/upload` no tiene límite de uso. *(`src/app/api/upload/route.ts`)* **[V]**

### 4.3 Proveedores de IA

- **RN-14** — Orden fijo: **Gemini primero**, **OpenRouter después**. Cada proveedor solo se intenta si su clave está definida. *(`src/lib/receipt-ocr-ai.ts`, `analyzeReceiptImage`)* **[V]**
- **RN-15** — **Un único intento por proveedor**: no hay reintentos, esperas ni *backoff*. Tampoco hay `AbortController` ni tiempo máximo en los `fetch`. *(ídem)* **[V]**
- **RN-16** — Se pasa a OpenRouter ante **cualquier** excepción de Gemini: error HTTP (p. ej. 400, 429, 503), respuesta vacía, JSON no reparable, forma inválida o «total sin líneas». Cubierto por tests: «falls back after a Gemini HTTP error», «…invalid JSON», «…empty response», «…total without line items». *(ídem + test)* **[V]**
- **RN-17** — Si Gemini responde bien, OpenRouter no se llama (test «uses Gemini without calling OpenRouter»). Si Gemini no está configurado, se usa OpenRouter directamente (test «can use OpenRouter when Gemini is not configured»). **[V]**
- **RN-18** — Si no hay ninguna clave: `ReceiptAIError("GEMINI_API_KEY or OPENROUTER_API_KEY must be configured")`. Si fallan todos los intentos: `ReceiptAIError("No se pudo procesar la imagen con los proveedores de IA disponibles.")`. Ambos se traducen en **502**. **[V]**
- **RN-19** — Registro: fallo de Gemini con `console.warn` («Receipt OCR: Gemini failed, trying OpenRouter: …»); fallo de OpenRouter con `console.error`. Los errores HTTP incluyen el código y los **primeros 300 caracteres del cuerpo** con los espacios colapsados. **[V]**

**Llamada a Gemini** **[V]**

- `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=<GEMINI_API_KEY>` (la clave va en la URL).
- Cuerpo: `contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type, data: <base64> } }] }]`.
- `generationConfig`: `temperature: 0.1`, `maxOutputTokens: 8192`, `responseMimeType: "application/json"`, `responseSchema: <esquema sin additionalProperties>`.
- Texto de respuesta: `candidates[0].content.parts[0].text`. Si no es una cadena no vacía → error «Gemini returned an empty response».

**Llamada a OpenRouter** **[V]**

- `POST https://openrouter.ai/api/v1/chat/completions`, cabeceras `Authorization: Bearer <clave>` y `X-OpenRouter-Title: Kill Bill`.
- `model`: `OPENROUTER_OCR_MODEL` o, por defecto, `xiaomi/mimo-v2.6-flash`.
- `messages`: un mensaje `user` con `[{ type: "text", text: PROMPT }, { type: "image_url", image_url: { url: "data:<mime>;base64,<datos>" } }]`.
- `temperature: 0.1`, `max_tokens: 8192`.
- `response_format: { type: "json_schema", json_schema: { name: "receipt", strict: true, schema: <esquema completo> } }`.
- `provider: { require_parameters: true, data_collection: "deny" }` (solo enruta a proveedores que soporten salida estructurada y que no retengan datos).
- Texto de respuesta: `choices[0].message.content`. Vacío → error «OpenRouter returned an empty response».

### 4.4 Prompt y esquema

- **RN-20** — El prompt es idéntico para ambos proveedores y está en español. Texto literal *(`src/lib/receipt-ocr-ai.ts`)* **[V]**:

```text
Analiza este ticket de compra y extrae los productos en JSON.

REGLAS:
- Extrae TODOS los productos con precio
- Usa descripciones CORTAS (max 20 caracteres, sin marcas largas)
- Ignora IVA, subtotales, métodos de pago
- El total es la cantidad final pagada
- Precios con punto decimal (ej: 2.50, no 2,50)
- Elige la categoría más apropiada para el ticket completo:
  "shopping" = supermercado, ropa, electrodomésticos, bazar
  "food" = restaurante, bar, cafetería, comida preparada, delivery
  "health" = farmacia, parafarmacia, médico
  "transport" = gasolinera, parking, peaje, tren, bus
  "entertainment" = cine, teatro, museo, parque
  "utilities" = factura luz, gas, agua, internet
  "other" = cualquier otra cosa
```

- **RN-21** — Esquema JSON exigido **[V]**:

```json
{
  "type": "object",
  "properties": {
    "store": { "type": "string" },
    "category": { "type": "string" },
    "items": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "description": { "type": "string" },
          "quantity": { "type": "number" },
          "price": { "type": "number" },
          "total": { "type": "number" }
        },
        "required": ["description", "quantity", "price", "total"],
        "additionalProperties": false
      }
    },
    "total": { "type": "number" }
  },
  "required": ["store", "category", "items", "total"],
  "additionalProperties": false
}
```

- **RN-22** — A **Gemini** se le envía el mismo esquema pero **eliminando recursivamente** toda clave `additionalProperties` (su `responseSchema` solo acepta un subconjunto de OpenAPI y responde 400 si la ve). A **OpenRouter** se le envía completo, porque el modo `strict` la exige. Dos tests fijan este comportamiento. **[V]**
- **RN-23** — El prompt no menciona descuentos, promociones, líneas negativas, propinas, fecha del ticket ni moneda. Tampoco ofrece la categoría `rent` ni las categorías personalizadas del espacio. `category` es una cadena libre en el esquema (sin `enum`). **[V]**

### 4.5 Validación y reparación de la respuesta

Todo en `parseReceiptAIResponse` y `toReceiptResult` *(`src/lib/receipt-ocr-ai.ts`)*.

- **RN-24** — Se eliminan las vallas de Markdown: prefijo `` ```json `` o `` ``` `` y sufijo `` ``` ``, con `trim` antes y después. **[V]**
- **RN-25** — **Reparación de JSON truncado**: si `JSON.parse` falla, se buscan `lastIndexOf("},")` y `lastIndexOf("}]")`. Si la primera posición es mayor que la segunda (es decir, el array de líneas quedó sin cerrar), se corta justo tras la última línea completa y se añade `],"total":0}`. El resultado es un ticket **parcial con total 0**. Test: «repairs a response truncated after a complete item». **[V]**
- **RN-26** — Forma exigida: objeto con `items` array; cada elemento debe ser un objeto con `description` de tipo cadena y `quantity`, `price`, `total` **números finitos** (un número en forma de cadena invalida toda la respuesta); `total` raíz número finito. Cualquier incumplimiento → `ReceiptAIError("La respuesta del modelo no contiene un ticket válido.")`. **[V]**
- **RN-27** — `store` y `category` son tolerantes: si no son cadenas se sustituyen por `""`. **[V]**
- **RN-28** — **Total sin líneas = fallo**: `items.length === 0 && total > 0` → `ReceiptAIError("La respuesta del modelo tiene total pero ninguna línea.")`, lo que da paso al siguiente proveedor. **[V]**
- **RN-29** — Sí se aceptan: ticket vacío con total 0 (test «accepts an empty receipt with a zero total») y ticket con líneas y total 0 (caso de la reparación). **[V]**
- **RN-30** — **No** se comprueba que la suma de líneas coincida con el total, ni que `quantity × price ≈ total`, ni signos, ni longitud de la descripción (los «20 caracteres» son solo una petición en el prompt), ni propiedades extra. El endpoint añade `assignedTo: null` a cada línea y descarta cualquier otro campo. **[V]**

### 4.6 Pantalla de confirmación y volcado al formulario (alta)

Todo en `src/app/expenses/new/page.tsx`.

- **RN-31** — Al pulsar «Usar estos datos» (`applyScan`): primero se fija el importe con el `total` del modelo y, **si hay líneas, se sobrescribe inmediatamente con la suma de los `total` de las líneas** (`syncAmountFromItems`). Es decir, con líneas manda la suma; el total del modelo solo se usa si no hay líneas. **[V]**
- **RN-32** — El concepto se rellena con `store` **solo si el campo está vacío**. **[V]**
- **RN-33** — La categoría sugerida solo se acepta si su clave pertenece al conjunto efectivo de categorías del contexto (las 8 de sistema por defecto, más las personalizadas una vez cargado el selector). Si se acepta, se muestra la insignia «✨ Auto», que desaparece cuando el usuario cambia la categoría a mano. Si no se acepta, la categoría conserva su valor (por defecto `food`). **[V]**
- **RN-34** — Si hay líneas, se abre automáticamente la sección «Más opciones» (donde vive el desglose) y se salta al paso de detalles. **[V]**
- **RN-35** — La confirmación muestra: tienda (o «Ticket»), número de productos, las **8 primeras** líneas con su total, «…y N productos más», y el total **del modelo**. No permite editar; la edición se hace después en el desglose. **[V]**
- **RN-36** — «Descartar» (o la ✕) cierra la superposición y borra el archivo, la vista previa y el resultado pendiente; el formulario queda intacto. **[V]**
- **RN-37** — Mientras hay líneas en el desglose, **las líneas son la fuente de verdad del importe**: añadir, quitar o cambiar cantidad/precio recalcula el importe como suma de totales, con `toFixed(2)`. Cambiar solo la descripción o la asignación no lo recalcula. **[V]**
- **RN-38** — Al editar cantidad o precio, `total = Number((quantity × price).toFixed(2))`. El `total` que vino del modelo se respeta mientras no se toque la línea, aunque no cuadre con cantidad × precio. **[V]**
- **RN-39** — Los campos numéricos de línea solo admiten `[0-9.,]` y se fuerzan a `>= 0`: **no se puede teclear una línea negativa** (un descuento) a mano, aunque el modelo sí puede devolverla y se conserva. **[V]**

### 4.7 Asignación de líneas a personas

- **RN-40** — Los botones de asignación por línea solo se muestran si el gasto es **compartido** y el espacio tiene **exactamente 2 miembros** (`isTwoMember`). Tres estados: `½` → `assignedTo = null` (común, por defecto); `Yo` → `assignedTo = <mi userId>`; inicial de la otra persona → `assignedTo = <su userId>`. *(`src/app/expenses/new/page.tsx`, `…/edit/client.tsx`)* **[V]**
- **RN-41** — Una línea se asigna entera a **una** persona o es común a **todos**. No existe asignación a un subconjunto, ni por unidades, ni por porcentaje. **[V]**
- **RN-42** — Bajo el desglose (2 miembros) se muestra el resumen «Tu parte» / «<nombre>», calculado en euros float: cada línea común suma `total / 2` a cada uno; cada línea exclusiva suma `total` a su asignado. **[V]**
- **RN-43** — Con 3 o más miembros el desglose sigue siendo editable y se guarda, pero todas las líneas van con `assignedTo = null` y el reparto se decide en el `SplitEditor` (iguales, importes, porcentajes o «favor»). **[V]**
- **RN-44** — En el servidor, un `assignedTo` que no sea miembro activo del espacio se convierte en `null` al persistir la línea (así la FK no puede fallar). En un gasto personal no hay miembros, luego **todas** las asignaciones se pierden. Test: «keeps a valid assignee but drops an unknown one to null». *(`src/lib/receipt.ts`)* **[V]**

### 4.8 De líneas a splits

Hay **dos caminos distintos** y no dan exactamente el mismo redondeo.

**Camino A — el que usa la UI web (2 miembros): el cliente calcula y envía `customSplits`.**

- **RN-46** — En el alta, si hay **alguna línea** (aunque ninguna esté asignada) y el espacio tiene 2 miembros, el reparto por líneas **sustituye** al `SplitEditor` (que se oculta). El cliente envía:
  - `miParte = Math.round(Σ(comunes/2 + mis exclusivas) × 100)` céntimos,
  - `otraParte = importeTotalCents − miParte`.
  El gasto se guarda con estrategia **`CUSTOM`**, no `ITEMIZED`. *(`src/app/expenses/new/page.tsx`)* **[V]**
- **RN-47** — En la edición la condición es más estricta: el reparto por líneas solo sustituye al editor si **alguna línea está asignada**. Si no, se envían los importes del `SplitEditor`. En ambos casos la edición **siempre** manda `customSplits` explícitos, por lo que todo gasto compartido editado desde la UI acaba en estrategia `CUSTOM`. *(`…/edit/client.tsx`)* **[V]**
- **RN-48** — Consecuencia del redondeo en el camino A: quien registra el gasto recibe su mitad redondeada (`Math.round`) y la otra persona absorbe la diferencia, incluida cualquier discrepancia entre el importe y la suma de líneas. **[V]**

**Camino B — algoritmo de servidor `calculateSplitAmounts` (N-way).** Se usa cuando la petición **no** trae `customSplits` ni `beneficiaryId`. *(`src/lib/splits.ts`)*

- **RN-49** — Si ninguna línea tiene `assignedTo`, o no hay líneas, o hay menos de 2 miembros: reparto a partes iguales. `base = floor(importe / n)`; los `importe − base × n` céntimos sobrantes se dan de uno en uno a los **primeros** miembros. Estrategia `EQUAL`. **[V]**
- **RN-50** — Si alguna línea tiene `assignedTo`: estrategia `ITEMIZED` y
  1. cada línea se pasa a céntimos (`Math.round(total × 100)`);
  2. las comunes se suman en `comun`; las exclusivas en `exclusivo[userId]`;
  3. `comun` se reparte entre **todos** los miembros: `floor(comun / n)` y el resto, de céntimo en céntimo, a los primeros;
  4. a cada miembro se le suma su `exclusivo`;
  5. **ajuste final**: `diff = importe − Σ splits`; si no es 0 se suma **entero al primer miembro** (puede ser negativo). **[V]**
- **RN-51** — «Primer miembro» = orden de `getGroupMembers`: membresías `ACTIVE` ordenadas por `joinedAt` ascendente y, en empate, `userId` ascendente. Es determinista y no depende de quién paga ni de quién registra. *(`src/lib/membership.ts`)* **[V]**
- **RN-52** — Las líneas exclusivas asignadas a alguien que no es miembro se acumulan en `exclusivo` pero nadie las recibe; su importe acaba en el ajuste del paso 5, es decir, en el primer miembro. **[V]**
- **RN-53** — Existe un gemelo en céntimos, `calculateSplitAmountsFromLines`, que opera sobre filas persistidas (`lineTotal`, `assignedToId`) con el mismo algoritmo. `splits-lines.test.ts` fija que ambos devuelven resultados idénticos. Se usa al **recalcular** sin líneas nuevas: edición solo de importe de un gasto `ITEMIZED` y promoción de personal a compartido. **[V]**
- **RN-54** — Ejemplos fijados por tests (miembros `[user1, user2]`): común 17,74 € + exclusiva de user2 7,18 €, importe 24,92 € → `[887, 1605]`; común 10 € + 3 € de user1 + 5 € de user2 → `[800, 1000]`; todo exclusivo de user2 (15 €) → `[0, 1500]`; 100 céntimos entre 3 → `[34, 33, 33]`. **[V]**

**Validaciones de servidor sobre `customSplits`** *(`src/app/api/expenses/route.ts`, `[id]/route.ts`)* **[V]**

- **RN-55** — Ningún importe negativo → si no, 400 `Split amounts must not be negative`.
- **RN-56** — Todos los `userId` deben ser miembros activos → si no, 400 `Split user is not a member of your couple`.
- **RN-57** — La suma debe ser **exactamente** el importe en céntimos → si no, 400 `Splits must sum to the total amount`.
- **RN-58** — Precedencia en el alta: gasto personal (sin splits) → `customSplits` (`CUSTOM`) → `beneficiaryId` (`EXCLUSIVE`) → cálculo por líneas (`ITEMIZED` o `EQUAL`).

### 4.9 Persistencia de las líneas

- **RN-59** — `buildReceiptLineItems(receiptData, memberIds)`: si la entrada no es un array devuelve `[]`. Por cada elemento: `description` → cadena, recortada a 191; `quantity` → el número o 1; `unitPrice = toCents(price)`, usando `total` si falta `price`; `lineTotal = toCents(total)`, usando `price` si falta `total`; `position` = índice; `assignedToId` según RN-44. *(`src/lib/receipt.ts` + test)* **[V]**
- **RN-60** — Los totales negativos se conservan (test «preserves negative line totals (promotions)»). **[V]**
- **RN-61** — En el alta, las líneas se crean anidadas en el mismo `expense.create`, dentro de la transacción que también crea los splits y el asiento de ledger. **[V]**
- **RN-62** — En la edición, si el cuerpo trae `receiptItems` (cualquier valor distinto de `undefined`), se **borran todas** las líneas del gasto y se recrean; es un reemplazo completo, no un *diff*. Los `id` de línea no son estables. **[V]**
- **RN-63** — Las líneas se guardan también en gastos personales (sin asignaciones). **[V]**
- **RN-64** — Al borrar un gasto, sus líneas se eliminan en cascada. **[V]**

### 4.10 Almacenamiento de la imagen

- **RN-65** — La imagen se sube **al guardar el gasto**, no al escanear. Si la subida falla en el alta, se muestra «No se pudo subir el ticket. Inténtalo de nuevo.» y **no se crea el gasto**. *(`src/app/expenses/new/page.tsx`)* **[V]**
- **RN-66** — Se guarda en `<cwd>/public/uploads/<uuid v4>.<ext>`, con la extensión derivada del MIME (`png`, `jpg`, `webp`), nunca del nombre original. El nombre no contiene el identificador del usuario. *(`src/app/api/upload/route.ts`)* **[V]**
- **RN-67** — La respuesta es `{ success: true, url: "/uploads/<archivo>" }` y esa ruta relativa es lo que se guarda en `Expense.receiptUrl`. **[V]**
- **RN-68** — La imagen se sirve como archivo estático público: `/uploads` **no** está entre las rutas protegidas del *proxy* (`src/proxy.ts`). La única protección es que el UUID no es adivinable. **[V]**
- **RN-69** — En Docker, `public/uploads` es un volumen con nombre (`killbill_uploads:/app/public/uploads`), creado en la imagen con propietario `nextjs:nodejs`. Un *bind mount* quedaría como root y fallaría con `EACCES` (comentado en `docker-compose.yml` y `Dockerfile`). **[V]**
- **RN-45** — `receiptUrl` no se valida en `POST`/`PATCH /api/expenses`: se acepta cualquier cadena (incluida una URL externa) y luego se pinta en un `<img src>`. No se comprueba que el archivo exista ni que lo subiera el mismo usuario. **[V]**
- **RN-70** — Las imágenes **solo se borran** en la purga de espacios efímeros archivados (`/api/cron/purge`), que además solo toca rutas que empiezan por `/uploads/`. Borrar un gasto, quitar su ticket o sustituirlo deja el archivo huérfano en disco. **[V]**

---

## 5. Endpoints

### 5.1 `POST /api/ocr`

- **Autenticación**: cookie de sesión (usuario o invitado).
- **Entrada**: `multipart/form-data` con el campo **`image`** (archivo).
- **Salida 200**:

```json
{
  "success": true,
  "store": "MERCADONA",
  "category": "shopping",
  "items": [
    { "description": "LECHE", "quantity": 1, "price": 1.2, "total": 1.2, "assignedTo": null }
  ],
  "total": 1.2
}
```

Importes en **euros** (float). `category` puede ser cualquier cadena o `""`.

| Código | Cuerpo | Causa |
|---|---|---|
| 401 | `{ "error": "Unauthorized" }` | Sin sesión. |
| 429 | `{ "error": "Demasiadas solicitudes. Inténtalo de nuevo más tarde." }` + `Retry-After` | Más de 10 en 5 min por usuario. |
| 429 | `{ "error": "Se alcanzó el límite diario de escaneos de este espacio." }` + `Retry-After` | Invitado: más de 50 en 24 h por espacio. |
| 400 | `{ "error": "No image provided" }` | Falta el campo `image`. |
| 400 | `{ "error": "Invalid file type. Only PNG, JPEG and WEBP images are allowed." }` | MIME no admitido. |
| 413 | `{ "error": "File too large. Maximum size is 8 MB." }` | Más de 8 MB. |
| 400 | `{ "error": "Invalid image file" }` | Los bytes no son una imagen admitida. |
| 502 | `{ "error": "<mensaje de ReceiptAIError>" }` | Ningún proveedor configurado, o todos fallaron. |
| 500 | `{ "error": "Internal server error" }` | Excepción no prevista. |

### 5.2 `POST /api/upload`

- **Autenticación**: cookie de sesión.
- **Entrada**: `multipart/form-data` con el campo **`file`** (nótese: distinto de `image`).
- **Salida 200**: `{ "success": true, "url": "/uploads/<uuid>.<ext>" }`.

| Código | Cuerpo | Causa |
|---|---|---|
| 401 | `{ "error": "Unauthorized" }` | Sin sesión. |
| 400 | `{ "error": "No file uploaded" }` | Falta el campo. |
| 400 | `{ "error": "Invalid file type. Only PNG, JPEG and WEBP images are allowed." }` | MIME no admitido. |
| 413 | `{ "error": "File too large. Maximum size is 8 MB." }` | Más de 8 MB. |
| 400 | `{ "error": "Invalid image file" }` | Bytes no válidos. |
| 500 | `{ "error": "Upload failed" }` | Error de escritura u otro. |

### 5.3 `GET /api/expenses/[id]/receipt-lines`

- **Autenticación**: `getSessionCtx()`. Gasto personal → solo su `ownerId`. Gasto compartido → `requireSpaceAccess` contra el espacio **del gasto** con `allowGuest: true` y `allowArchived: true` (lectura permitida a invitados y en espacios archivados).
- **Salida 200** (importes en **céntimos**, ordenado por `position`):

```json
{
  "expenseId": "…",
  "items": [
    { "description": "LECHE", "quantity": 1, "unitPriceCents": 120, "lineTotalCents": 120, "position": 0, "assignedToId": null }
  ]
}
```

Un gasto sin desglose devuelve `items: []` con 200.

| Código | Cuerpo | Causa |
|---|---|---|
| 401 | `{ "error": "Unauthorized" }` | Sin sesión (no se consulta la base de datos). |
| 404 | `{ "error": "Gasto no encontrado" }` | No existe. |
| 403 | `{ "error": "No autorizado" }` | Gasto personal de otro usuario. |
| según `requireSpaceAccess` | `{ "error", "code" }` | No miembro del espacio, etc. |
| 500 | `{ "error": "Error al obtener el desglose del recibo" }` | Fallo de base de datos. |

Los ocho casos están cubiertos en `route.test.ts`.

### 5.4 `POST /api/expenses` (parte relativa al ticket)

Campos del cuerpo JSON relevantes:

| Campo | Tipo | Notas |
|---|---|---|
| `amount` | número, **euros** | Se convierte con `toCents`. Debe ser > 0. |
| `receiptUrl` | cadena opcional | Se guarda tal cual (`|| null`). |
| `receiptData` | `ReceiptItem[]` opcional, **euros** | Las líneas. Nombre heredado de la antigua columna JSON. |
| `customSplits` | `[{ userId, amount }]`, **céntimos** | Si viene, manda sobre el cálculo por líneas. |
| `beneficiaryId` | cadena opcional | Reparto exclusivo. |
| `paidById`, `visibility` / `isPersonal`, `description`, `category`, `notes`, … | | Fuera del alcance de este documento. |

Salida 200: `{ "success": true, "expenseId": "…" }`. Errores 400 propios del ticket: los de RN-55 a RN-57. El resto (401, `No Couple`, `Invalid description`, `Invalid amount`, `Invalid category`, espacio no escribible, 500 `Error al crear el gasto`) pertenecen al área de gastos.

### 5.5 `PATCH /api/expenses/[id]` (parte relativa al ticket)

| Campo | Semántica |
|---|---|
| `receiptItems` | **Nombre distinto** al del alta (`receiptData`). `undefined` = no tocar las líneas; un array = reemplazo completo. |
| `receiptUrl` | cadena = fijar o sustituir; `null` = quitar; `undefined` = no tocar. |
| `customSplits` | Céntimos; mismas validaciones. |
| `amount` | Euros; se procesa con `parseFloat`. |

Recalculo de splits cuando cambia algo que les afecta, por este orden: `customSplits` → `CUSTOM`; si no, `receiptItems` nuevos → `ITEMIZED` o `EQUAL` con `calculateSplitAmounts`; si no, según la estrategia **persistida**: `EXCLUSIVE` conserva al beneficiario, `ITEMIZED` recalcula desde las líneas guardadas, `CUSTOM` reescala proporcionalmente (`rescaleSplits`), `EQUAL` reparte a partes iguales.

### 5.6 Herramientas MCP

- **`parse_receipt`** *(`src/mcp/tools/ocr.ts`)* — Entrada: `imageBase64` (sin prefijo `data:`), `mimeType` opcional (por defecto `image/jpeg`). Construye un `File` llamado `receipt.jpg` y lo reenvía como `multipart` a `/api/ocr` con el JWT del agente como cookie. Mismos límites y errores que el endpoint; un fallo se devuelve como `isError` con «API error (<código>): <mensaje>». **[V]**
- **`get_expense_receipt_breakdown`** *(`src/mcp/tools/finance.ts`)* — Entrada: `expenseId`. Llama a `GET …/receipt-lines`. **[V]**
- **Carencia**: `create_expense` acepta `receiptUrl` pero **no** `receiptData`, y no hay herramienta de subida de imagen. Un agente puede leer un ticket y crear el gasto con `customSplits`, pero **no puede persistir el desglose por líneas** ni adjuntar la imagen. **[V]**

---

## 6. Flujos de usuario

### 6.1 Alta de gasto con ticket (flujo principal)

1. El usuario abre «Nuevo gasto». Paso 1: teclado numérico del importe y botón «Escanear recibo».
2. Pulsa «Escanear recibo» → se abre la cámara trasera → hace la foto.
3. La app crea una vista previa local (`URL.createObjectURL`) y muestra una superposición a pantalla completa con la miniatura, una línea de escaneo animada y «Analizando recibo… N %». El porcentaje es **cosmético**: salta a 15, 35, 80 y 100 en puntos fijos del código.
4. Se envía `POST /api/ocr` con el campo `image`.
5. **Éxito** → superposición «Recibo detectado»: tienda, «N productos», hasta 8 líneas, total, botones «Usar estos datos» y «Descartar».
6. «Usar estos datos» → se aplica RN-31 a RN-34 y se pasa al paso 2 con «Más opciones» desplegado.
7. En «Desglose de ticket» el usuario puede corregir descripción, cantidad y precio de cada línea, borrar líneas o añadir otras con «+ Item». El importe de cabecera se actualiza solo.
8. Si el espacio tiene 2 miembros y el gasto es «Común», marca en cada línea `½` / `Yo` / inicial. Debajo ve «Tu parte» y la del otro. El `SplitEditor` no aparece.
9. Elige quién pagó, revisa concepto y categoría, y pulsa «Guardar gasto».
10. La app sube la imagen (`POST /api/upload`), luego crea el gasto (`POST /api/expenses`) con `receiptUrl`, `receiptData` y, en su caso, `customSplits`. Después aplica las etiquetas y vuelve al panel.

### 6.2 Fallo del OCR y reintento

- Respuesta no 2xx → «No se pudo leer el ticket. Puedes reintentar o rellenarlo a mano.»
- 2xx sin `success` → «No se reconoció el ticket. Prueba otra foto o rellénalo a mano.»
- Excepción de red → «Error al procesar la imagen. Comprueba tu conexión y reintenta.»

En los tres casos la superposición se cierra y aparece un aviso bajo el botón de escaneo con un botón **«Reintentar»**, que vuelve a enviar **el mismo archivo** (nueva petición completa, consume cuota). El usuario también puede teclear el importe y seguir a mano. El mensaje es genérico: no distingue 413, 429 ni 502.

### 6.3 Edición de un gasto con ticket

1. La página de edición carga las líneas persistidas (`receiptItemsView`: céntimos → euros) y la imagen actual.
2. El usuario puede quitar la imagen (✕) o elegir otra. Elegir otra lanza el OCR **sin pantalla de confirmación**: el resultado **sobrescribe directamente** importe (si el total es distinto de 0), concepto (siempre), categoría (si es válida) y líneas (si hay alguna).
3. Los fallos se comunican con `alert()` («No se pudo procesar el ticket. Intenta con otra foto.» / «Error al procesar la imagen»). No hay botón de reintento.
4. Al guardar: sube la imagen si es nueva y envía `PATCH` con `receiptItems`, `receiptUrl` y `customSplits`.

### 6.4 Consulta

En el detalle del gasto se muestra «Desglose de Compra»: cada línea con un icono (corazón = común, persona = exclusiva), cantidad × precio si la cantidad es mayor que 1, y total. Si hay alguna línea exclusiva, un pie con «Común» y una fila «Solo tú» / «Solo <nombre>» por cada asignado (ya es N-way). Debajo, «Total Detallado» (suma de líneas) y la imagen del ticket. La analítica usa las líneas de los últimos 3 meses para el «top 15 de productos», agrupando por descripción en minúsculas.

### 6.5 Gasto personal con ticket

El escaneo y el desglose funcionan igual, sin botones de asignación. Si más tarde se promociona a compartido (`POST …/share`), los splits se calculan desde las líneas guardadas, que no tienen asignaciones, así que el resultado es siempre un reparto a partes iguales.

---

## 7. Descuentos, impuestos y redondeos

| Aspecto | Comportamiento actual |
|---|---|
| **IVA** | El prompt pide ignorarlo. Se asume precio con IVA incluido (ticket español de consumidor). No hay ningún campo de impuestos. **[V]** |
| **Descuentos y promociones** | No hay regla en el prompt. Si el modelo emite el descuento como línea con `total` negativo, se conserva de extremo a extremo y la suma cuadra. Si lo omite, la suma de líneas supera lo pagado y, por RN-31, **el importe del gasto queda inflado** sin aviso. La frecuencia real de cada caso es desconocida. **[V] el mecanismo, [S] la frecuencia** |
| **Descuento manual** | No se puede teclear una línea negativa (RN-39). La única salida es bajar el precio de alguna línea. **[V]** |
| **Propinas, envases, redondeo en efectivo** | Sin tratamiento. **[V]** |
| **Moneda** | Solo euros; no hay campo de moneda en ningún punto del flujo. **[V]** |
| **Euros ↔ céntimos** | `Math.round(x × 100)` por línea al persistir; el importe del gasto se convierte por separado. La suma de líneas en céntimos puede diferir del importe en algún céntimo. **[V]** |
| **Discrepancia líneas / importe** | No se valida ni se avisa. Camino A: la absorbe la otra persona. Camino B: la absorbe el primer miembro. **[V]** |
| **Céntimo sobrante de la parte común** | Camino A: `Math.round` a favor o en contra de quien registra. Camino B: a los primeros miembros por orden de alta. **[V]** |
| **Fecha del ticket** | No se extrae. El gasto toma la fecha de creación. **[V]** |

---

## 8. Casos límite

| Caso | Resolución actual |
|---|---|
| Ticket muy largo, respuesta truncada | Reparación de RN-25: se conservan las líneas completas y el total pasa a 0. El importe sale de la suma de líneas. **El usuario no recibe aviso de que faltan productos.** |
| El modelo devuelve total pero ninguna línea | Se trata como fallo y se prueba el siguiente proveedor (RN-28). Si es el último, 502. |
| La imagen no es un ticket | Si el modelo devuelve `items: []` y `total: 0`, se acepta: aparece «Recibo detectado · Ticket» con total 0,00 €, y al aceptar el importe queda en «0,00» (no válido para continuar). |
| Foto de más de 8 MB | 413; el usuario ve el mensaje genérico de «no se pudo leer». No hay compresión en cliente. Que las cámaras actuales superen ese tamaño es plausible. **[S]** |
| Foto HEIC | El servidor la rechazaría con 400. Con `capture`, iOS suele entregar JPEG. **[S]** |
| Categoría devuelta fuera del conjunto | Se ignora en silencio. |
| Gemini saturado (503) u OpenRouter sin saldo (402) | Conmutación automática si hay otro proveedor; si no, 502. |
| El usuario cambia el importe a mano tras escanear | Se respeta hasta que toque una cantidad, un precio o añada o quite una línea; entonces vuelve a ser la suma. |
| Importe manual menor que «mi parte» por líneas (2 miembros) | `otraParte` sale negativa → 400 `Split amounts must not be negative`. |
| Se asignan líneas y luego se cambia a «Personal» | Las asignaciones se descartan al guardar (RN-44). |
| El usuario borra todas las líneas en la edición | El cliente envía `receiptItems: undefined` → el servidor **no toca** las líneas: reaparecen. No se puede eliminar el desglose completo desde la UI. **[V]** |
| El asignado deja el espacio o se borra su usuario | `assignedToId` pasa a `null` (FK `SetNull`); la línea se vuelve común. Los splits ya guardados no cambian. |
| Fallo de subida en la edición | Se ignora en silencio: el gasto se guarda sin imagen nueva. (En el alta, en cambio, bloquea.) |
| Espacio de un solo miembro | Rama degenerada: todo el importe a ese miembro, aunque haya líneas asignadas (test). |
| Dos usuarios editan el mismo gasto | Última escritura gana; las líneas se reemplazan enteras. |

---

## 9. Variables de entorno

| Variable | Obligatoria | Uso |
|---|---|---|
| `GEMINI_API_KEY` | Una de las dos | Proveedor principal. |
| `OPENROUTER_API_KEY` | Una de las dos | Proveedor de reserva (o único). |
| `OPENROUTER_OCR_MODEL` | No | Modelo de OpenRouter. Por defecto `xiaomi/mimo-v2.6-flash`. |
| `TEST_ROUTES_ENABLED` | No | Con `true` desactiva **todos** los límites de uso. |
| `JWT_SECRET` | Sí | Sesión, necesaria para todos los endpoints. |

**No configurables** (constantes en código): modelo de Gemini (`gemini-flash-latest`), temperatura (0,1), tokens máximos (8192), tamaño máximo (8 MB), tipos MIME, límites de uso (10 / 5 min y 50 / día) y directorio de subidas (`<cwd>/public/uploads`).

---

## 10. Fallos conocidos (historial de git)

| Fecha | Commit | Qué pasó y cómo se resolvió |
|---|---|---|
| 2026-02-18 | `2ae6201` | Los tickets grandes rompían el `JSON.parse`. Se subió `maxOutputTokens` de 2048 a 8192, se forzó `responseMimeType: application/json`, se añadió la reparación de JSON truncado y se acortó el prompt. |
| 2026-06-16 | `cd23de5` | Subida y OCR confiaban en el MIME del cliente; archivos que no eran imágenes llegaban a la llamada de pago. Se añadió la validación por *magic numbers*. |
| 2026-07-08 / 09 | `4799c00`, `be43348` | Migración de la columna JSON `receiptData` (euros float) a la tabla `ReceiptLineItem` (céntimos): 705 líneas de 60 gastos, 20 asignaciones exclusivas conservadas. Después se cambió la lectura a la tabla y se eliminó la columna. |
| 2026-07-14 | `bdee85f` | Se añade OpenRouter como reserva y se extrae la lógica a `receipt-ocr-ai.ts`. **Introduce un fallo**: ambos proveedores comparten esquema con `additionalProperties`. |
| 2026-09-28 | `34c8f8a` | Gemini llevaba **dos meses** respondiendo 400 («Unknown name additionalProperties») y el OCR solo funcionaba gracias a la reserva. Se descubrió cuando OpenRouter se quedó sin saldo (402). Pasó inadvertido porque el registro decía solo «HTTP 400». Arreglo: esquema sin esa clave para Gemini y registro del cuerpo del error. |
| 2026-09-28 | `0bebffc` | Con Gemini saturado (503), el modelo de reserva `qwen3-vl-235b` devolvió 200 con total e `items: []` en un ticket real de 24 líneas; el gasto quedó sin desglose. Arreglo: RN-28 y cambio del modelo por defecto a `xiaomi/mimo-v2.6-flash` (24 líneas correctas por unos 0,0015 $). El mensaje del commit anota que `qwen3.8-flash` se truncaba y que `gpt-6-luna/sol` no tienen *endpoint* compatible con `strict` + `require_parameters`. |

Lecciones que se desprenden: (1) un proveedor de reserva puede **ocultar** durante semanas que el principal está roto; (2) «HTTP 200 con JSON válido» no implica resultado útil; (3) los modelos difieren mucho en tickets largos; (4) los esquemas estructurados no son portables entre proveedores.

---

## 11. Deuda técnica y rarezas

1. **Nombres heredados de «pareja»**: `Couple`, `coupleId`, `coupleMembers`, la interfaz `CoupleMMember` (con errata), `GET /api/couple`, mensajes `No Couple` y `…member of your couple`, variables `partner` / `partnerName`, textos «50/50» y «½». **[V]**
2. **Tres nombres para lo mismo**: `receiptData` (cuerpo del `POST`), `receiptItems` (cuerpo del `PATCH` y estado de la UI) y `lineItems` (relación en base de datos). Además `assignedTo` frente a `assignedToId`, y `price` / `total` frente a `unitPrice` / `lineTotal`. **[V]**
3. **Dos campos de formulario distintos**: `image` en `/api/ocr` y `file` en `/api/upload`. **[V]**
4. **Unidades mezcladas**: euros float en peticiones y UI, céntimos en base de datos y en `GET …/receipt-lines`; en una misma petición `amount` va en euros y `customSplits[].amount` en céntimos. **[V]**
5. **`ITEMIZED` es inalcanzable desde la UI web actual**: la interfaz siempre envía `customSplits`, así que los repartos por líneas se guardan como `CUSTOM`. `ITEMIZED` solo aparece llamando a la API sin `customSplits` y con líneas asignadas, o en datos históricos. Por tanto **`splitStrategy` no sirve para saber si un gasto se repartió por líneas**; hay que mirar si alguna línea tiene `assignedToId`. **[V]** el mecanismo; **[S]** que existan gastos `ITEMIZED` históricos.
6. **El camino más probado no es el que se usa**: `calculateSplitAmounts` tiene buena cobertura, pero el cálculo real de la UI (RN-46) está duplicado en dos componentes cliente, en float, sin tests. **[V]**
7. **Lógica de reparto duplicada cuatro veces**: `calculateSplitAmounts`, su gemelo en céntimos, y los dos `reduce` de alta y edición. **[V]**
8. **Alta y edición divergen**: confirmación frente a sobrescritura directa; mensajes en línea frente a `alert()`; reintento frente a nada; `capture` frente a galería; condición de `hasItemAssignments` distinta; fallo de subida bloqueante frente a silencioso; importe con coma frente a `parseFloat` con punto. **[V]**
9. **`isAllowedImage` duplicada**: copia literal en `upload/route.ts` y en `receipt-image.ts`. **[V]**
10. **`src/lib/ocr_parser.ts` es código muerto**: solo lo importa su propio test. Es el analizador de texto por expresiones regulares anterior al modelo de visión (detecta `TOTAL` / `TOT` / `IMPORTE`, precios al final de línea, patrón `2 x 1,50`, y descarta líneas con palabras como `cif`, `iva`, `tarjeta`, `cambio`). `AGENTS.md` aún lo cita como parte del flujo. **[V]**
11. **`AGENTS.md` describe mal el flujo** («se sube y se pasa la ruta a `/api/ocr`»). **[V]**
12. **Sin trazabilidad del OCR**: no se guarda proveedor, modelo, respuesta original, duración ni coste. Tampoco si el resultado fue reparado por truncamiento. **[V]**
13. **Sin tiempo máximo ni cancelación** en las llamadas a los proveedores; cerrar la superposición no aborta la petición. **[V]**
14. **Clave de Gemini en la URL** (`?key=`), con riesgo de acabar en registros de intermediarios. **[V]**
15. **Imágenes públicas y huérfanas** (RN-68, RN-70) y `receiptUrl` sin validar (RN-45). **[V]**
16. **Almacenamiento dentro de `public/`** de una aplicación Next.js en modo `standalone`. Que los archivos añadidos en caliente se sirvan sin reiniciar depende del comportamiento del servidor de Next; no lo he comprobado en ejecución. **[S]**
17. **Limitador en memoria** que cuenta antes de validar (RN-11, RN-12). **[V]**
18. **Progreso falso** en la superposición de escaneo. **[V]**
19. **Categoría capturada por cierre**: `runOCR` usa el conjunto de categorías vigente al lanzarse; si el selector aún no cargó las personalizadas, solo valen las 8 de sistema. **[V]**
20. **Sin pruebas de extremo a extremo** del flujo de ticket: no hay ninguna referencia a OCR ni a subida en `e2e/`. Tampoco hay tests de `/api/ocr` ni de `/api/upload` como rutas. **[V]**
21. **No se puede vaciar el desglose al editar** (véase la tabla de casos límite). **[V]**

---

## 12. Recomendaciones para fogarr

### 12.1 Conservar tal cual

- **El flujo en tres tiempos**: foto → confirmación → desglose editable. Es lo que el usuario valora; la confirmación previa evita pisar datos ya tecleados.
- **Salida estructurada con esquema** y el **prompt** como punto de partida (corto, en el idioma del ticket, descripciones breves).
- **Validación estricta de la respuesta** y, sobre todo, la regla «**total sin líneas = fallo**» (RN-28).
- **Reparación de JSON truncado**, pero marcando el resultado como parcial (véase 12.3).
- **Cadena de proveedores con conmutación ante cualquier fallo**, y el registro del cuerpo del error.
- **Validación de imagen por bytes reales antes de la llamada de pago**, nombre de archivo UUID con extensión derivada del tipo.
- **Tabla `ReceiptLineItem` en céntimos**, con `position`, `quantity` decimal, `lineTotal` con signo y `assignedToId` con `SetNull`.
- **Algoritmo de servidor de reparto por líneas** (RN-49 a RN-51): ya es N-way, determinista y con tests. Los ejemplos de RN-54 sirven como pruebas de regresión.
- **Invariante `Σ splits == importe`** validada en servidor.
- **Límite de uso por usuario** en el endpoint de pago y `data_collection: "deny"` en OpenRouter.
- **Endpoint de lectura del desglose** y las herramientas MCP equivalentes.

### 12.2 Generalizar a hogares de N personas

- **Asignación por línea para cualquier número de miembros.** Hoy la UI la limita a 2. Propuesta mínima con paridad: selector de persona por línea («Común» o un miembro). Propuesta recomendada: asignar cada línea a un **subconjunto** de miembros (p. ej. «los adultos», «todos menos el peque»), lo que exige una tabla intermedia `receipt_line_assignees` en lugar de un único `assignedToId`. «Común» = todos los miembros; un asignado = caso actual.
- **Un único cálculo, en servidor y en céntimos.** El cliente envía las líneas con sus asignaciones y el servidor deriva los splits y guarda la estrategia `ITEMIZED`. Así desaparecen el cálculo duplicado en float, la divergencia de redondeo entre caminos y la falsa estrategia `CUSTOM`. La vista previa del cliente puede llamar a la misma función pura compartida.
- **Regla explícita para el céntimo sobrante y la discrepancia.** Decidir y documentar una sola (p. ej. orden estable de miembros, o prorrateo por mayor resto) y aplicarla en todo el módulo.
- **Vocabulario neutro**: `household`, `member`, «Común», «a partes iguales»; nada de `couple`, `partner`, «½» ni «50/50».
- **Categorías**: construir la lista del prompt con las categorías efectivas del hogar y declararla como `enum` en el esquema.
- **Proveedores configurables por variables de entorno** (fogarr es autoalojado): lista ordenada de proveedores, modelo de cada uno, y posibilidad de un *endpoint* compatible con OpenAI (p. ej. un modelo local). El OCR debe poder **desactivarse** si no hay clave, dejando el alta manual plenamente funcional. Abstraer tras una interfaz `ReceiptExtractor`.
- **Almacenamiento configurable**: directorio de datos por variable de entorno, **fuera de `public/`**, servido por una ruta autenticada que compruebe la pertenencia al hogar. Volumen Docker documentado.
- **Límites configurables** (tamaño, cuota por usuario y por hogar) y persistentes si hay varias instancias.
- **MCP con paridad**: que `create_expense` acepte las líneas y exista una herramienta de subida de imagen.

### 12.3 Descartar o rehacer

- **`ocr_parser.ts`**: no migrar.
- **Doble envío de la imagen**: subirla una vez, obtener un identificador de adjunto y lanzar el OCR sobre él. Permite además reintentar sin reenviar y guardar el resultado.
- **Importe = suma de líneas sin aviso** (RN-31): mostrar ambos valores y, si difieren, avisar y ofrecer una línea de ajuste («Descuento / diferencia») en lugar de inflar el importe en silencio.
- **Descuentos sin tratamiento**: pedir en el prompt que los descuentos se devuelvan como líneas con importe negativo, y permitir teclear líneas negativas.
- **Truncamiento silencioso**: propagar un indicador `partial: true` y avisar al usuario de que pueden faltar productos.
- **Progreso falso**: sustituir por un indicador indeterminado.
- **Mensaje de error único**: distinguir al menos imagen demasiado grande, límite de uso alcanzado, servicio de IA no disponible y OCR no configurado.
- **Divergencia alta / edición**: un solo componente de ticket para ambas pantallas.
- **Imágenes sin comprimir**: redimensionar en el cliente antes de enviar (reduce coste, latencia y rechazos por tamaño) y aceptar o convertir HEIC.
- **Imágenes huérfanas**: borrar el archivo al eliminar el gasto o sustituir el ticket.
- **Sin tiempo máximo**: añadir tiempo límite por proveedor y cancelación.
- **Sin trazabilidad**: guardar por escaneo el proveedor, el modelo, la duración, si hubo reparación y la respuesta original. También ayuda a detectar un proveedor principal roto (incidente de `34c8f8a`): conviene una alerta o un indicador visible para el administrador cuando el principal falla de forma sostenida.
- **Nombres y unidades inconsistentes**: un solo nombre (`lines`) y céntimos enteros en toda la API.
- **Reemplazo total de líneas al editar**: aceptable, pero debe permitir vaciar el desglose (array vacío explícito).

### 12.4 Notas para la migración de datos

- Migrar `ReceiptLineItem` uno a uno; ya está en céntimos. `assignedToId` → miembro del hogar.
- **No fiarse de `splitStrategy` para reconstruir el reparto**: los `Split` persistidos son la verdad contable y deben migrarse tal cual, sin recalcular. Recalcular con otra regla de redondeo cambiaría saldos ya liquidados.
- Si fogarr quiere marcar como `ITEMIZED` los gastos repartidos por líneas, el criterio es «tiene alguna línea con `assignedToId` no nulo», no el valor de `splitStrategy`.
- `receiptUrl` son rutas relativas `/uploads/<uuid>.<ext>`: hay que copiar el contenido del volumen `killbill_uploads` y reescribir las referencias. Conviene comprobar antes si hay valores que no empiecen por `/uploads/` y cuántos archivos huérfanos existen. **[S]** sobre su existencia.
- No hay ningún dato de OCR que migrar (no se persiste).
