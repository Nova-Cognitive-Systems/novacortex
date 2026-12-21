/**
 * PMF import honours `?namespace=`. Before the port the parameter was
 * ignored without a word and the import landed in the namespace of the file.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPmf, createMemory, mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

let server: ShellServer;
let rest: RestClient;

beforeAll(async () => {
  server = await startShellServer({ license: 'enterprise' });
  rest = restClient(server);
});

afterAll(async () => {
  await server?.stop();
});

async function contents(namespace: string): Promise<string[]> {
  const reply = await rest('GET', `/memories?namespace=${namespace}&limit=100`);
  expect(reply.status).toBe(200);
  return (reply.body.data as Array<{ content: string }>).map((memory) => memory.content).sort();
}

async function exportPmf(namespace: string): Promise<Record<string, unknown>> {
  const reply = await rest('GET', `/memories/export/${namespace}/pmf`);
  expect(reply.status).toBe(200);
  expect(reply.body.header.magic).toBe('NCPMF');
  expect(reply.body.header.source.namespace).toBe(namespace);
  return reply.body as Record<string, unknown>;
}

describe('PMF import target namespace', () => {
  it('an import with ?namespace=x lands in x', async () => {
    await createMemory(rest, 'pmfq_src', 'query target fact one');
    await createMemory(rest, 'pmfq_src', 'query target fact two');
    const pmf = await exportPmf('pmfq_src');

    const reply = await rest('POST', '/memories/import/pmf?namespace=pmfq_x', { body: pmf });

    expect(reply.status).toBe(200);
    expect(reply.body.imported).toBe(2);
    expect(reply.body.skipped).toBe(0);
    expect(reply.body.errors).toEqual([]);
    expect(reply.body.importedIds.map((id: { namespace: string }) => id.namespace)).toEqual(['pmfq_x', 'pmfq_x']);
    expect(await contents('pmfq_x')).toEqual(['query target fact one', 'query target fact two']);
    expect(await contents('pmfq_src')).toEqual(['query target fact one', 'query target fact two']);
  });

  it('an import without the parameter lands in the namespace of the file', async () => {
    const pmf = buildPmf([
      { namespace: 'pmfq_file', content: 'file namespace fact one' },
      { namespace: 'pmfq_file', content: 'file namespace fact two' },
    ]);

    const reply = await rest('POST', '/memories/import/pmf', { body: pmf });

    expect(reply.status).toBe(200);
    expect(reply.body.imported).toBe(2);
    expect(reply.body.errors).toEqual([]);
    expect(await contents('pmfq_file')).toEqual(['file namespace fact one', 'file namespace fact two']);
    const listed = await rest('GET', '/namespaces');
    expect(listed.status).toBe(200);
    expect(listed.body.data).toContain('pmfq_file');
  });

  it('the query parameter wins over the header and the body field', async () => {
    const pmf = buildPmf([{ namespace: 'pmfq_origin', content: 'precedence fact' }]);

    const reply = await rest('POST', '/memories/import/pmf?namespace=pmfq_query', {
      body: { pmf, targetNamespace: 'pmfq_body' },
      headers: { 'X-PMF-Target-Namespace': 'pmfq_header' },
    });

    expect(reply.status).toBe(200);
    expect(reply.body.imported).toBe(1);
    expect(await contents('pmfq_query')).toEqual(['precedence fact']);
    expect(await contents('pmfq_body')).toEqual([]);
    expect(await contents('pmfq_header')).toEqual([]);
    expect(await contents('pmfq_origin')).toEqual([]);
  });

  it('keeps the header and the body field as targets when the parameter is absent', async () => {
    const viaHeader = await rest('POST', '/memories/import/pmf', {
      body: buildPmf([{ namespace: 'pmfq_origin', content: 'header target fact' }]),
      headers: { 'X-PMF-Target-Namespace': 'pmfq_via_header' },
    });
    const viaBody = await rest('POST', '/memories/import/pmf', {
      body: {
        pmf: buildPmf([{ namespace: 'pmfq_origin', content: 'body target fact' }]),
        targetNamespace: 'pmfq_via_body',
      },
      headers: { 'X-PMF-Target-Namespace': 'pmfq_via_header' },
    });

    expect(viaHeader.status).toBe(200);
    expect(viaBody.status).toBe(200);
    expect(await contents('pmfq_via_header')).toEqual(['header target fact']);
    expect(await contents('pmfq_via_body')).toEqual(['body target fact']);
    expect(await contents('pmfq_origin')).toEqual([]);
  });

  it('applies the parameter to a binary body', async () => {
    await createMemory(rest, 'pmfq_bin_src', 'binary target fact');
    const exported = await fetch(`${server.restUrl}/memories/export/pmfq_bin_src/pmf?format=binary`, {
      headers: { Authorization: `Bearer ${server.adminToken}` },
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-type')).toContain('application/x-msgpack');
    const bytes = new Uint8Array(await exported.arrayBuffer());

    const reply = await rest('POST', '/memories/import/pmf?namespace=pmfq_bin_x', {
      raw: bytes,
      headers: { 'Content-Type': 'application/x-msgpack' },
    });

    expect(reply.status).toBe(200);
    expect(reply.body.imported).toBe(1);
    expect(await contents('pmfq_bin_x')).toEqual(['binary target fact']);
  });

  it('rejects an empty or repeated parameter instead of ignoring it', async () => {
    const pmf = buildPmf([{ namespace: 'pmfq_reject', content: 'rejected fact' }]);

    const empty = await rest('POST', '/memories/import/pmf?namespace=', { body: pmf });
    const repeated = await rest('POST', '/memories/import/pmf?namespace=pmfq_a&namespace=pmfq_b', { body: pmf });

    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe('bad_request');
    expect(repeated.status).toBe(400);
    expect(repeated.body.error).toBe('bad_request');
    expect(await contents('pmfq_reject')).toEqual([]);
    expect(await contents('pmfq_a')).toEqual([]);
    expect(await contents('pmfq_b')).toEqual([]);
  });

  it('checks the parameter against the namespace of a bound token', async () => {
    const bound = await mintToken('agent', { agentId: 'pmf-bound', namespaceClaim: 'pmfq_bound' });
    const pmf = buildPmf([{ namespace: 'pmfq_bound', content: 'bound token fact' }]);

    const other = await rest('POST', '/memories/import/pmf?namespace=pmfq_other', { body: pmf, token: bound });
    const own = await rest('POST', '/memories/import/pmf?namespace=pmfq_bound', { body: pmf, token: bound });

    expect(other.status).toBe(403);
    expect(other.body.error).toBe('forbidden_namespace');
    expect(await contents('pmfq_other')).toEqual([]);
    expect(own.status).toBe(200);
    expect(own.body.imported).toBe(1);
    expect(await contents('pmfq_bound')).toEqual(['bound token fact']);
  });
});

describe('file name of an export', () => {
  const disposition = (reply: { headers: Headers }): string | null => reply.headers.get('content-disposition');

  it('keeps a plain namespace as the file name', async () => {
    await createMemory(rest, 'pmfq_plain.v1', 'plain name fact');

    const json = await rest('GET', '/memories/export/pmfq_plain.v1');
    const pmf = await rest('GET', '/memories/export/pmfq_plain.v1/pmf');
    const stream = await rest('GET', '/memories/export/pmfq_plain.v1/stream');

    expect(disposition(json)).toBe('attachment; filename="pmfq_plain.v1-export.json"');
    expect(disposition(pmf)).toBe('attachment; filename="pmfq_plain.v1-export.pmf.json"');
    expect(disposition(stream)).toBe('attachment; filename="pmfq_plain.v1-export.ndjson"');
  });

  it('keeps a quote in the namespace out of the file name', async () => {
    const namespace = 'pmfq"quoted';
    const inPath = encodeURIComponent(namespace);
    await createMemory(rest, namespace, 'quoted name fact');

    const json = await rest('GET', `/memories/export/${inPath}`);
    const pmf = await rest('GET', `/memories/export/${inPath}/pmf`);
    const stream = await rest('GET', `/memories/export/${inPath}/stream`);

    expect(json.status).toBe(200);
    expect(json.body.memories).toHaveLength(1);
    expect(disposition(json)).toBe('attachment; filename="pmfq_quoted-export.json"');
    expect(pmf.status).toBe(200);
    expect(pmf.body.header.source.namespace).toBe(namespace);
    expect(disposition(pmf)).toBe('attachment; filename="pmfq_quoted-export.pmf.json"');
    expect(stream.status).toBe(200);
    expect(disposition(stream)).toBe('attachment; filename="pmfq_quoted-export.ndjson"');
  });

  it('exports a namespace with a line break in its name', async () => {
    const namespace = 'pmfq\r\nbroken';
    const inPath = encodeURIComponent(namespace);
    await createMemory(rest, namespace, 'broken name fact');

    const json = await rest('GET', `/memories/export/${inPath}`);
    const pmf = await rest('GET', `/memories/export/${inPath}/pmf`);
    const stream = await rest('GET', `/memories/export/${inPath}/stream`);

    expect(json.status).toBe(200);
    expect(json.body.memories).toHaveLength(1);
    expect(disposition(json)).toBe('attachment; filename="pmfq__broken-export.json"');
    expect(pmf.status).toBe(200);
    expect(disposition(pmf)).toBe('attachment; filename="pmfq__broken-export.pmf.json"');
    expect(stream.status).toBe(200);
    expect(disposition(stream)).toBe('attachment; filename="pmfq__broken-export.ndjson"');
  });
});
