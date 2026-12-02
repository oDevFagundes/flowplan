// The browser side of an agent run's Server-Sent Events (lib/agents/http.ts),
// shared by the agent's Chat tab and the Ask AI panel.
// Server-Sent Events of a fetch response, one at a time.
export async function* sseEvents(res: Response, signal: AbortSignal) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let id = 0,
          data = "";
        for (const line of chunk.split("\n")) {
          if (line.startsWith("id: ")) id = Number(line.slice(4)) || 0;
          else if (line.startsWith("data: ")) data += line.slice(6);
        }
        if (!data) continue;
        try {
          yield { id, event: JSON.parse(data) as Record<string, unknown> & { type: string } };
        } catch {}
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
