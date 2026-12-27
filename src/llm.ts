import type { Env } from "./types.ts";

export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export type Msg =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };
export interface Usage { input: number; output: number }

/** One streamed chat completion. Workers AI by default; any OpenAI-compatible API if LLM_BASE_URL and LLM_API_KEY are set. */
export async function complete(env: Env, messages: Msg[], tools: object[], onText: (t: string) => void) {
  const body = { messages, ...(tools.length ? { tools } : {}), stream: true, stream_options: { include_usage: true }, max_tokens: 900, temperature: 0.2 };
  let stream: ReadableStream<Uint8Array>;
  if (env.LLM_BASE_URL) {
    const res = await fetch(`${env.LLM_BASE_URL}/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.LLM_API_KEY}` }, body: JSON.stringify({ model: env.LLM_MODEL, ...body }),
    });
    if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 300)}`);
    stream = res.body!;
  } else {
    stream = await env.AI.run(env.LLM_MODEL as any, { ...body, chat_template_kwargs: { enable_thinking: false } } as any) as unknown as ReadableStream<Uint8Array>;
  }

  let text = "", buffer = "";
  const calls: ToolCall[] = [], usage: Usage = { input: 0, output: 0 };
  const decoder = new TextDecoder();
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      const event = JSON.parse(line.slice(5));
      if (event.error) throw new Error(`LLM: ${JSON.stringify(event.error).slice(0, 300)}`);
      if (event.usage) {
        // Workers AI reports the tokens of each chunk; OpenAI-style APIs send one total at the end
        const before = env.LLM_BASE_URL ? { input: 0, output: 0 } : usage;
        usage.input = before.input + (event.usage.prompt_tokens ?? 0); usage.output = before.output + (event.usage.completion_tokens ?? 0);
      }
      const delta = event.choices?.[0]?.delta;
      if (delta?.content) { text += delta.content; onText(delta.content); }
      for (const c of delta?.tool_calls ?? []) {
        const call = (calls[c.index ?? 0] ??= { id: c.id ?? `call_${crypto.randomUUID()}`, type: "function", function: { name: "", arguments: "" } });
        if (c.function?.name) call.function.name = c.function.name;
        if (c.function?.arguments) call.function.arguments += c.function.arguments;
      }
    }
  }
  return { text, calls: calls.filter((c) => c?.function.name), usage };
}
