import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ModuleId } from "@fogarr/core/kernel";
import type { LoadedHouseholdContext } from "@/core/households";
import type { Actor, McpPrompt } from "@/core/kernel";
import { moduleFilter, protocolError, withHouseholdId, type GuardedRun, type McpCall, type McpDeps, type McpInput } from "./run";

// *Prompts* de MCP (docs/spec/01-nucleo.md, RF-NUC-146): todos son de un hogar y los declaran los
// módulos. Pedir uno pasa por las mismas guardas que una herramienta.

/** Un *prompt* tal como lo lista `prompts/list`. */
export interface ListedPrompt {
  name: string;
  title: string;
  description: string;
  arguments: Array<{ name: string; description?: string; required: boolean }>;
}

export interface PromptResult {
  [key: string]: unknown;
  description: string;
  messages: Array<{ role: "user"; content: { type: "text"; text: string } }>;
}

export interface PromptCatalog {
  names: readonly string[];
  list(actor: Actor): Promise<ListedPrompt[]>;
  /** Lanza `McpError`, también si no existe. */
  get(name: string, args: unknown, call: McpCall): Promise<PromptResult>;
}

interface PromptEntry {
  moduleId: ModuleId;
  prompt: McpPrompt;
  input: McpInput;
  listed: { open: ListedPrompt; scoped: ListedPrompt };
}

/** `required` sale del esquema: lo opcional lo es de verdad. */
function listedPrompt({ name, title, description }: McpPrompt, input: z.ZodObject): ListedPrompt {
  const schema = z.toJSONSchema(input, { io: "input", unrepresentable: "any" }) as { properties?: Record<string, { description?: string }>; required?: string[] };
  return {
    name,
    title,
    description,
    arguments: Object.entries(schema.properties ?? {}).map(([key, field]) => ({
      name: key,
      ...(field.description ? { description: field.description } : {}),
      required: schema.required?.includes(key) ?? false,
    })),
  };
}

/** Un cliente con formulario envía `""` en lo que la persona deja sin rellenar: es no enviarlo. */
function withoutBlanks(args: unknown): unknown {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== ""));
}

export function createPromptCatalog(deps: McpDeps, guarded: GuardedRun, modules: ReadonlyArray<{ moduleId: ModuleId; prompts: readonly McpPrompt[] }>): PromptCatalog {
  const entries: PromptEntry[] = modules.flatMap(({ moduleId, prompts }) =>
    prompts.map((prompt) => {
      const input = withHouseholdId(prompt.input.shape);
      return { moduleId, prompt, input, listed: { open: listedPrompt(prompt, input.open), scoped: listedPrompt(prompt, input.scoped) } };
    }),
  );
  const byName = new Map(entries.map((entry) => [entry.prompt.name, entry]));

  return {
    names: entries.map(({ prompt }) => prompt.name),
    async list(actor) {
      const { scoped, usable } = await moduleFilter(deps, actor);
      return entries.filter((entry) => usable(entry.moduleId, entry.prompt.permission)).map(({ listed }) => (scoped ? listed.scoped : listed.open));
    },
    async get(name, args, call) {
      const entry = byName.get(name);
      if (!entry) throw new McpError(ErrorCode.InvalidParams, `Prompt desconocido: ${name.slice(0, 100)}`);
      const { prompt, moduleId, input } = entry;
      const target = { kind: "prompt" as const, name, moduleId, household: true, permission: prompt.permission, onlyReads: true, input };
      const outcome = await guarded(target, withoutBlanks(args), call, async ({ household, input: values, t }) =>
        prompt.build((household as LoadedHouseholdContext).ctx, values, { t, signal: call.signal }),
      );
      if (!outcome.ok) throw protocolError("prompt", outcome.error);
      return { description: prompt.description, messages: [{ role: "user", content: { type: "text", text: outcome.value } }] };
    },
  };
}
