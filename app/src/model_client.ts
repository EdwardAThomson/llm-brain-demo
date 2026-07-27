// The one shape of Anthropic call this demo makes, and where model IDs come
// from.
//
// Core spec §5: "Model IDs live in `config/models.json`, never in code." This
// module is the only reader of that file, so the invariant is enforced by
// there being nowhere else to put an ID. Callers name a *role* -- `router` or
// `synthesis` -- and the role carries its own `max_tokens` cap from §8 (512
// routing, 1,024 synthesis), so a cap cannot drift away from the model it was
// chosen for.
//
// Note what this is not: it is not a fifth adapter. `app/src/adapters/` exists
// because §2 names two runtime profiles for retrieval, sessions and rate
// limiting; the Anthropic API is identical on both, so an interface here buys
// testability and nothing else. That is why it is one method wide.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import Anthropic from '@anthropic-ai/sdk';

/** The two roles core spec §5 and §8 assign a model and a token cap to. */
export type ModelRole = 'router' | 'synthesis';

export interface ModelRoleConfig {
    model: string;
    max_tokens: number;
    /** List price per million tokens, for the §8 spend cap. */
    usd_per_mtok: { input: number; output: number };
}

/** Token usage, as both the API reports it and the trace shows it. */
export interface Usage {
    input_tokens: number;
    output_tokens: number;
}

/**
 * What one call cost, in dollars.
 *
 * Lives beside the config reader because the price and the model it belongs to
 * must not drift apart -- see the note in config/models.json.
 */
export function usdCost(role: ModelRole, usage: Usage): number {
    const { usd_per_mtok } = modelConfig(role);
    return (usage.input_tokens * usd_per_mtok.input + usage.output_tokens * usd_per_mtok.output) / 1_000_000;
}

/** A tool as the API is told about it. */
export interface ToolSpec {
    name: string;
    description: string;
    input_schema: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
    };
}

/** One tool call the model chose to make. */
export interface ToolCall {
    name: string;
    input: Record<string, unknown>;
}

export interface ModelRequest {
    role: ModelRole;
    system: string;
    messages: { role: 'user' | 'assistant'; content: string }[];
    tools: ToolSpec[];
    /**
     * `required` forces *some* tool call, which is what "constrained tool
     * call" means in §3 -- the SQL lane has no use for a chatty refusal. The
     * router (§5) wants `auto` so `answer_directly` stays reachable.
     */
    toolChoice?: 'auto' | 'required' | { name: string };
}

export interface ModelResponse {
    calls: ToolCall[];
    /** Any prose the model emitted alongside the calls; usually empty. */
    text: string;
    usage: { input_tokens: number; output_tokens: number };
}

/** A plain completion: no tools, prose back. */
export interface CompletionRequest {
    role: ModelRole;
    system: string;
    messages: { role: 'user' | 'assistant'; content: string }[];
}

export interface CompletionResponse {
    text: string;
    usage: Usage;
}

/**
 * The two shapes of call this demo makes.
 *
 * `toolCall` is routing and SQL generation; `complete` is synthesis. They are
 * separate methods because synthesis genuinely is a different kind of request
 * -- §5 wants a paragraph with inline attributions, and the alternative
 * (declaring an `answer` tool and forcing a call to it just to carry the text)
 * would put prose in a JSON field, cap it against a tool schema, and read as a
 * mistake to the next person. One method per shape keeps the fake client in
 * the tests honest too: a test that scripts tool calls cannot accidentally
 * satisfy a synthesis expectation.
 */
export interface ModelClient {
    toolCall(request: ModelRequest): Promise<ModelResponse>;
    complete(request: CompletionRequest): Promise<CompletionResponse>;
}

// config/models.json sits at the repo root, two levels above this file's
// package. Resolved from the module's own URL rather than process.cwd(),
// because the container runs from /app and a dev shell runs from anywhere --
// the same reasoning as the static-file root in index.ts.
const here = dirname(fileURLToPath(import.meta.url));
const MODELS_PATH = resolve(here, '..', '..', 'config', 'models.json');

let cachedConfig: Record<ModelRole, ModelRoleConfig> | undefined;

/**
 * Read a role's pinned model and token cap.
 *
 * Throws rather than defaulting if the file is missing or a role is absent: a
 * fallback model ID would be exactly the hardcoded ID §5 forbids, and a
 * fallback `max_tokens` would silently uncap spend on the client's key.
 */
export function modelConfig(role: ModelRole): ModelRoleConfig {
    if (cachedConfig === undefined) {
        const parsed = JSON.parse(readFileSync(MODELS_PATH, 'utf8')) as Record<string, unknown>;
        const roles: Partial<Record<ModelRole, ModelRoleConfig>> = {};

        for (const name of ['router', 'synthesis'] as const) {
            const entry = parsed[name] as Partial<ModelRoleConfig> | undefined;
            if (entry === undefined || typeof entry.model !== 'string' || typeof entry.max_tokens !== 'number') {
                throw new Error(`config/models.json is missing a usable "${name}" entry (model, max_tokens)`);
            }
            // The price is validated here rather than at the first call to
            // usdCost, and it is validated as hard as the ID is. A missing rate
            // does not degrade the spend cap, it removes it: §8's
            // MAX_SESSION_SPEND is a dollar figure, so with no rate there is
            // nothing to compare against and the session would run uncapped on
            // the client's key. Failing at startup is the whole point.
            const price = entry.usd_per_mtok;
            if (price === undefined || typeof price.input !== 'number' || typeof price.output !== 'number') {
                throw new Error(`config/models.json "${name}" is missing usd_per_mtok {input, output}`);
            }
            roles[name] = {
                model: entry.model,
                max_tokens: entry.max_tokens,
                usd_per_mtok: { input: price.input, output: price.output },
            };
        }

        cachedConfig = roles as Record<ModelRole, ModelRoleConfig>;
    }

    return cachedConfig[role];
}

/** Reset the memoised config. Tests only. */
export function resetModelConfigCache(): void {
    cachedConfig = undefined;
}

function toolChoiceParam(choice: ModelRequest['toolChoice']): Anthropic.ToolChoice {
    if (choice === undefined || choice === 'auto') return { type: 'auto' };
    if (choice === 'required') return { type: 'any' };
    return { type: 'tool', name: choice.name };
}

/**
 * The real client.
 *
 * The API key is read from the environment here and nowhere else, and never
 * leaves the server (§8). The SDK's own retry/backoff is left at its default;
 * the *semantic* retry -- re-prompting after a Postgres error -- is the SQL
 * lane's business and is bounded to one attempt there.
 */
export class AnthropicModelClient implements ModelClient {
    private readonly client: Anthropic;

    constructor(apiKey: string = requireApiKey()) {
        this.client = new Anthropic({ apiKey });
    }

    async toolCall(request: ModelRequest): Promise<ModelResponse> {
        const { model, max_tokens } = modelConfig(request.role);

        const response = await this.client.messages.create({
            model,
            max_tokens,
            system: request.system,
            messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
            tools: request.tools,
            tool_choice: toolChoiceParam(request.toolChoice),
        });

        const calls: ToolCall[] = [];
        let text = '';

        for (const block of response.content) {
            if (block.type === 'tool_use') {
                calls.push({ name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
            } else if (block.type === 'text') {
                text += block.text;
            }
        }

        return {
            calls,
            text,
            usage: {
                input_tokens: response.usage.input_tokens,
                output_tokens: response.usage.output_tokens,
            },
        };
    }

    async complete(request: CompletionRequest): Promise<CompletionResponse> {
        const { model, max_tokens } = modelConfig(request.role);

        const response = await this.client.messages.create({
            model,
            max_tokens,
            system: request.system,
            messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
        });

        return {
            text: response.content
                .filter((block): block is Anthropic.TextBlock => block.type === 'text')
                .map((block) => block.text)
                .join(''),
            usage: {
                input_tokens: response.usage.input_tokens,
                output_tokens: response.usage.output_tokens,
            },
        };
    }
}

/**
 * Read `ANTHROPIC_API_KEY` or fail.
 *
 * Checked at client construction rather than at first request, so a
 * misconfigured deployment fails at startup instead of halfway through a
 * user's first question.
 */
export function requireApiKey(): string {
    const key = process.env['ANTHROPIC_API_KEY'];
    if (key === undefined || key === '') {
        throw new Error('ANTHROPIC_API_KEY is not set -- see .env.example (core-spec.md §8)');
    }
    return key;
}
