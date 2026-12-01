// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import { exceedsKeytermWords, refusesTypedContext } from '../languages.mjs';
import { subsetMatch } from '../verify.mjs';
import { withMock } from './helpers.mjs';

const RUNS = { numRuns: 100 };
const METHODS = ['GET', 'POST', 'PUT', 'DELETE'];
const ROUTE_PREFIXES = ['/v1/uploads', '/v1/jobs', '/v1/account', '/v1/agent', '/__state'];

test('property: arbitrary JSON bodies on any route are answered, never a 5xx', async () => {
  await withMock(async (m) => {
    await m.scenario('happy-direct');
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...METHODS),
        fc.constantFrom(...ROUTE_PREFIXES),
        fc.array(fc.string({ maxLength: 12 }), { maxLength: 3 }),
        fc.json({ maxDepth: 4 }),
        async (method, prefix, tail, body) => {
          const path = [prefix, ...tail.map(encodeURIComponent)].join('/');
          const res = await m.api(method, path, {
            ...(method === 'GET' ? {} : { body, headers: { 'content-type': 'application/json' } }),
          });
          assert.ok(res.status < 500, `${method} ${path} answered ${res.status}`);
        },
      ),
      RUNS,
    );
    assert.equal((await m.api('GET', '/__health', { auth: false })).status, 200, 'the server is still serving');
  });
});

test('property: arbitrary bytes for an upload part are rejected cleanly or accepted, never a 5xx', async () => {
  await withMock(async (m) => {
    await m.scenario('happy-proxied');
    const { job_id: id } = (
      await m.api('POST', '/v1/uploads', {
        json: { size_bytes: 1000, duration_seconds: 21, idempotency_key: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
      })
    ).json;
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 2048 }), fc.integer({ min: -2, max: 12 }), async (bytes, n) => {
        const res = await m.api('PUT', `/v1/uploads/${id}/parts/${n}`, {
          body: bytes,
          headers: { 'content-type': 'application/octet-stream' },
        });
        assert.ok(res.status < 500, `part ${n} answered ${res.status}`);
      }),
      RUNS,
    );
  });
});

test('property: scenario option checks never throw and keep their invariants', () => {
  const text = fc.oneof(fc.string({ maxLength: 40 }), fc.constantFrom('\u0085', '﻿', '', ' ', 'en', 'de'));
  const options = fc.record(
    {
      keyterms_prompt: fc.oneof(fc.array(text, { maxLength: 8 }), fc.anything()),
      one_off_keyterms: fc.oneof(fc.array(text, { maxLength: 8 }), fc.anything()),
      prompt: fc.oneof(text, fc.anything()),
      one_off_prompt: fc.oneof(text, fc.anything()),
      language_code: fc.oneof(text, fc.anything()),
      expected_languages: fc.oneof(fc.array(text, { maxLength: 4 }), fc.anything()),
    },
    { requiredKeys: [] },
  );
  fc.assert(
    fc.property(options, (value) => {
      assert.equal(typeof refusesTypedContext(value), 'boolean');
      assert.equal(typeof exceedsKeytermWords(value), 'boolean');
      assert.equal(exceedsKeytermWords({ ...value, one_off_keyterms: [], keyterms_prompt: [] }), false);
    }),
    RUNS,
  );
});

test('property: subsetMatch is reflexive and ignores extra keys in the actual value', () => {
  fc.assert(
    fc.property(fc.jsonValue(), fc.string({ maxLength: 8 }), (value, extra) => {
      assert.equal(subsetMatch(value, value), true);
      if (typeof value === 'object' && value !== null && !Array.isArray(value) && !(extra in value)) {
        assert.equal(subsetMatch(value, { ...value, [extra]: 1 }), true);
      }
    }),
    RUNS,
  );
});
