/**
 * K.26: the answering rules for agents in the protocol text of
 * `memory_status`. The text had five rules; the two answering rules that the
 * core exports are appended as rules 6 and 7. No tool is added: the list
 * still has 15 tools.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callTool, listTools } from '../helpers/mcp.js';
import { mintToken } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const NS = 'answer_guidance';
const REFUSAL = 'I do not have that information in my memory.';

const TOOLS = [
  'memory_store', 'memory_search', 'memory_recall', 'memory_relate', 'memory_forget',
  'memory_export', 'session_start', 'session_add_turn', 'session_get_context', 'session_end',
  'memory_status', 'memory_wakeup', 'memory_ingest', 'memory_current', 'memory_update',
];

let server: ShellServer;
let token: string;
let rules: readonly string[];

/** The numbered rules of a protocol text: the text of each line that starts with `<n>. `. */
function numberedRules(protocol: string): Map<number, string> {
  const found = new Map<number, string>();
  for (const line of protocol.split('\n')) {
    const match = /^(\d+)\. (.*)$/.exec(line);
    if (match) found.set(Number(match[1]), match[2]!);
  }
  return found;
}

beforeAll(async () => {
  const core = (await import('@novacortex/core')) as unknown as { AGENT_ANSWERING_RULES?: readonly string[] };
  expect(Array.isArray(core.AGENT_ANSWERING_RULES), 'missing functionality: the core does not export AGENT_ANSWERING_RULES').toBe(true);
  rules = core.AGENT_ANSWERING_RULES!;
  server = await startShellServer({ license: 'enterprise' });
  token = await mintToken('agent', { agentId: 'guidance-agent', namespaceClaim: NS });
}, 120000);

afterAll(async () => {
  await server?.stop();
});

describe('the answering rules of the core', () => {
  it('are two short rules that use the refusal sentence of the answer service', () => {
    expect(rules).toHaveLength(2);
    for (const rule of rules) {
      expect(rule.trim()).toBe(rule);
      expect(rule).not.toContain('\n');
      expect(rule.length).toBeGreaterThan(20);
      expect(rule.length).toBeLessThan(400);
    }
    expect(rules.join(' ')).toContain(REFUSAL);
  });
});

describe('memory_status', () => {
  it('returns a protocol text with seven rules; rules 6 and 7 are the answering rules of the core', async () => {
    const status = await callTool(server, { token }, 'memory_status', {});
    expect(status.isError, status.text).toBe(false);
    const protocol = status.data.protocol as string;
    expect(protocol.startsWith('=== NOVACORTEX MEMORY PROTOCOL ===')).toBe(true);
    expect(protocol.endsWith('=== END PROTOCOL ===')).toBe(true);

    const found = numberedRules(protocol);
    expect([...found.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(found.get(6)).toBe(rules[0]);
    expect(found.get(7)).toBe(rules[1]);
    expect(protocol).toContain(REFUSAL);
    // The five rules the text had before are still there.
    expect(found.get(1)!.startsWith('ON WAKE-UP:')).toBe(true);
    expect(found.get(2)!.startsWith('BEFORE ANSWERING')).toBe(true);
    expect(found.get(5)!.startsWith('WHEN FACTS CHANGE:')).toBe(true);
  });

  it('still lists 15 tools, and none of them answers a question', async () => {
    const names = (await listTools(server, { token })).map((tool: { name: string }) => tool.name);
    expect(names).toHaveLength(15);
    expect([...names].sort()).toEqual([...TOOLS].sort());
    expect(names.filter((name: string) => name.includes('answer'))).toEqual([]);
  });
});
