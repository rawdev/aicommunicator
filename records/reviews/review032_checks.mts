import assert from 'node:assert/strict';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import Ajv2020 from 'ajv/dist/2020.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { world, sample, ok } from '../../tests/conformance/helpers.ts';

// Counterexamples for the proposed design, not tests of an implemented 032.
{
  const db = new Database(':memory:');
  db.exec('BEGIN IMMEDIATE');
  await Promise.resolve(); // Document A yields at an asynchronous DocTx call.
  let error: any;
  try { db.exec('BEGIN IMMEDIATE'); } catch (e) { error = e; } // Document B has a different document lock.
  assert.match(error?.message ?? '', /within a transaction/);
  console.log('SQLITE_CONNECTION', error.message);
  db.exec('ROLLBACK'); db.close();
}

{
  const w = world(); const s = sample(w);
  ok(w.apply(w.human, s.rev, [{ op: 'core.intent.set', input: { text: 'ack' } }]));
  const base = w.latest();
  const line = (w.concept(w.ai).body as any).scenes[0].lines[0].id;
  ok(w.apply(w.ai, base, [{ op: 'line.update', input: { line, text: 'AI edit' } }]));
  ok(w.apply(w.human, base, [{ op: 'line.update', input: { line, text: 'human edit' } }]));
  let found: string[] = [];
  try {
    w.tx(t => {
      w.engine.merge.mergeUpTo(t, w.human.participant, t.latestRevision()!);
      found = t.openConflicts().map(c => c.id);
      throw new Error('rollback proposed switch commit');
    });
  } catch {}
  const retained = w.tx(t => t.openConflicts().map(c => c.id));
  assert.ok(found.length > 0); assert.equal(retained.length, 0);
  console.log('SWITCH_ROLLBACK', JSON.stringify({ found, retained }));
  w.store.close();
}

{
  const source = fs.readFileSync(new URL('../../docs/ko/plugins/link-tools.md', import.meta.url), 'utf8');
  const schemas = [...source.matchAll(/```json\r?\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]));
  const sendOutput = schemas.find(s => s.properties?.status && s.$defs?.piece);
  const ajv = new (Ajv2020 as any)({ strict: false, validateFormats: false });
  const validate = ajv.compile(sendOutput);
  const missingPayload = { status: 'done', representation: { externalId: 'x' } };
  assert.equal(validate(missingPayload), true);
  assert.equal(validate({ error: 'NOT_FOUND', message: 'missing' }), false);
  console.log('SCHEMA_STATUS', JSON.stringify({ doneWithoutVersionPiecesMapping: true, errorFitsSuccessSchema: false }));
}

{
  const server = new McpServer({ name: 'link-review', version: '1' });
  server.registerTool('aic_send', { inputSchema: {}, outputSchema: { status: z.string(), representation: z.object({ externalId: z.string() }) } },
    async () => ({ isError: true, structuredContent: { error: 'NOT_FOUND', message: 'missing' }, content: [{ type: 'text', text: 'missing' }] }));
  const client = new Client({ name: 'link-review-client', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b); await client.listTools();
  let error: any;
  try { await client.callTool({ name: 'aic_send', arguments: {} }); } catch (e) { error = e; }
  assert.match(error?.message ?? '', /output schema|Structured content/i);
  console.log('SDK_ERROR_RESULT', error.message);
  await client.close(); await server.close();
}
