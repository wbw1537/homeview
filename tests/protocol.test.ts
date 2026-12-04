import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { clientMessage, maxA2uiBytes, serverMessage } from '@homeview/protocol';
import { cardAction, createCard, deleteCard, updateCard } from './a2ui-fixture';

test('validates A2UI v1.0 operations, bounded replay logs and bidirectional dismissal', () => {
  const messages = [createCard('controls'), updateCard('controls', null), deleteCard('controls')];
  const upsert = { type: 'a2ui.upsert', surfaceId: 'controls', messages, expiresAt: Date.now(), dismissible: true };
  assert.deepEqual(serverMessage.parse(upsert), upsert);
  for (const invalid of [
    [{ version: '0.9', deleteSurface: { surfaceId: 'controls' } }],
    [{ version: '1.0', deleteSurface: { surfaceId: '' } }],
    [{ version: '1.0', createSurface: { surfaceId: 'controls' }, deleteSurface: { surfaceId: 'controls' } }],
    [{ version: '1.0', updateDataModel: { surfaceId: 'controls' } }],
    [{ version: '1.0', updateComponents: { surfaceId: 'controls', components: [null] } }],
    [updateCard('controls', '界'.repeat(Math.ceil(maxA2uiBytes / 3)))],
    [updateCard('controls', Array.from({ length: 50 }).reduce(value => [value], null as unknown))],
    Array.from({ length: 257 }, () => updateCard('controls', 'Ready')),
  ]) {
    assert.equal(serverMessage.safeParse({ ...upsert, messages: invalid }).success, false);
  }
  for (const protocol of [clientMessage, serverMessage]) {
    assert(protocol.safeParse({ type: 'a2ui.dismiss' }).success);
    assert(protocol.safeParse({ type: 'a2ui.dismiss', surfaceId: 'controls' }).success);
  }
});

test('accepts context-only actions and rejects legacy preview messages', () => {
  const requestId = randomUUID();
  const a2uiAction = cardAction('controls');
  const action = { type: 'a2ui.action', requestId, a2uiAction };
  assert.deepEqual(clientMessage.parse(action), action);
  const { context: _context, ...minimal } = a2uiAction.action;
  assert(clientMessage.safeParse({ ...action, a2uiAction: { version: '1.0', action: minimal } }).success);
  for (const override of [
    { timestamp: 'now' },
    { sourceComponentId: '' },
    { context: { label: '界'.repeat(3000) } },
  ]) {
    assert.equal(clientMessage.safeParse({ ...action, a2uiAction: {
      ...a2uiAction, action: { ...a2uiAction.action, ...override },
    } }).success, false);
  }
  assert.equal(clientMessage.safeParse({ ...action, text: '  ' }).success, false);
  assert.equal(clientMessage.safeParse({ type: 'artifact.save', requestId }).success, false);
  assert.equal(clientMessage.safeParse({ type: 'agent.input', text: 'Hello', requestId, request: 'preview' }).success, false);
});
