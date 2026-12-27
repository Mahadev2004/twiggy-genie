/** One chat turn against a running Twiggy, with the event stream collected. Shared by the evals and the tests. */
export interface Turn { reply: string; tools: { name: string; args: any; ok?: boolean; summary?: string }[]; cart?: any; preview?: any; order?: any; done?: any }

export async function chatTurn(base: string, token: string, message: string): Promise<Turn> {
  const res = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ message }) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const turn: Turn = { reply: "", tools: [] };
  for (const block of (await res.text()).split("\n\n").filter(Boolean)) {
    const event = block.match(/^event: (.*)$/m)![1], data = JSON.parse(block.match(/^data: (.*)$/m)![1]);
    if (event === "error") throw new Error(`${data.code}: ${data.message}`);
    if (event === "text") turn.reply += data.text;
    else if (event === "reset") turn.reply = "";
    else if (event === "tool_call") turn.tools.push(data);
    else if (event === "tool_result") Object.assign(turn.tools.find((t: any) => t.id === data.id)!, data);
    else (turn as any)[event] = data;
  }
  turn.reply = turn.reply.trim();
  return turn;
}
