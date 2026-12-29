import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isInvitation } from '../invitation.ts';

const fixtures = JSON.parse(readFileSync(new URL('../fixtures/invitations.v1.json', import.meta.url), 'utf8'));
test('v1 shared invitation fixtures', () => {
  for (const value of fixtures.valid) assert.equal(isInvitation(value), true);
  for (const value of fixtures.invalid) assert.equal(isInvitation(value), false);
});
