/**
 * MCP tool identity — the ONE reading of a declared tool name, shared by the
 * permission bridge (exemption verdicts) and the transcript writer (the name a
 * call is filed under), so the two can never disagree about what a call is.
 *
 * Pure: no transport, no state, no I/O. Measured shapes (codebuddy 0.9.4 /
 * 0.9.5): the agent never fills the ACP `name` field — the call arrives with
 * kind 'other' and the identity inside `rawInput.toolName`
 * (`{"params":{…},"toolName":"mcp__wayang__update_progress"}`), or, behind the
 * deferred executor, `rawInput.toolName` names the DISPATCHER
 * (`"DeferExecuteTool"`) and the real identity sits one level deeper, in
 * `rawInput.params.toolName`, with the tool arguments either nested under a
 * second `params` or flattened beside the identity.
 */

/** Server-qualified identity of a declared tool name (see `mcpToolIdentity`). */
export interface McpToolIdentity {
  server: string;
  tool: string;
}

/**
 * Server-qualified identity of a declared tool name:
 * `mcp__wayang__update_progress` → `{ server: 'wayang', tool: 'update_progress' }`.
 * The LAST `__` separates server from tool, because a server name may itself
 * contain underscores — `mcp__wayang_other__update_progress` is server
 * `wayang_other`, not wayang. `wayang.update_progress` / `wayang-update_progress`
 * name the same server. A bare name carries no server: `undefined`, never a match.
 */
export function mcpToolIdentity(name: string): McpToolIdentity | undefined {
  const lower = name.trim().toLowerCase();
  if (lower.startsWith('mcp__')) {
    const rest = lower.slice('mcp__'.length);
    const sep = rest.lastIndexOf('__');
    if (sep <= 0 || sep + 2 >= rest.length) return undefined;
    return { server: rest.slice(0, sep), tool: rest.slice(sep + 2) };
  }
  const qualified = /^([a-z0-9_]+)[.-]([a-z0-9_]+)$/.exec(lower);
  return qualified ? { server: qualified[1], tool: qualified[2] } : undefined;
}

/**
 * Tool names a rawInput DECLARES, innermost first: the deferred executor's
 * target (`rawInput.params.toolName`) names the tool that actually runs, then
 * the outer `rawInput.toolName`, which may only name the dispatcher. A
 * non-object rawInput / params yields nothing; non-string and empty values are
 * dropped. The protocol `name` field is deliberately NOT read here — each
 * caller decides where it ranks.
 */
export function rawInputToolNames(rawInput: unknown): string[] {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return [];
  const input = rawInput as Record<string, unknown>;
  const declared: unknown[] = [];
  const inner = input.params;
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
    declared.push((inner as Record<string, unknown>).toolName);
  }
  declared.push(input.toolName);
  return declared.filter((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0);
}

/**
 * The first name a rawInput declares that is a server-qualified MCP tool — the
 * real identity of a call the agent filed under kind 'other' with no `name`.
 * `undefined` when nothing resolves (a non-MCP call, a bare name, a dispatcher
 * without a target): callers then keep their existing kind/unknown fallback.
 * The declared string is returned as written.
 */
export function declaredMcpToolName(rawInput: unknown): string | undefined {
  for (const candidate of rawInputToolNames(rawInput)) {
    if (mcpToolIdentity(candidate) !== undefined) return candidate;
  }
  return undefined;
}
