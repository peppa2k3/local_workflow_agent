const { randomUUID } = require('node:crypto');
const c = require('../shared/remote-protocol');

function validateDocument(document) {
  if (!c.object(document) || !Array.isArray(document.steps) || !document.steps.length || document.steps.length > 1000 ||
      document.steps.some(step => !c.object(step) || typeof step.action !== 'string') ||
      (document.variables !== undefined && !c.object(document.variables))) c.fail('Invalid scenario document');
  // Leave room for device metadata, receipts and the command envelope in polling.
  if (Buffer.byteLength(JSON.stringify(document)) > 48000) c.fail('Scenario exceeds 48 KB', 413);
  return structuredClone(document);
}

function getScenario(store, owner, id) {
  const item = store.get('scenarioPool', c.uuid(id));
  if (!item || item.owner !== owner) c.fail('Pool scenario not found', 404);
  return item;
}

function account(store, method, user, data) {
  if (method === 'GET') return { scenarios: store.list('scenarioPool', user.id) };
  return store.transaction(() => {
    const previous = data.id ? getScenario(store, user.id, data.id) : null;
    if (previous && data.revision !== previous.revision) c.fail('Scenario changed; reload before saving', 409);
    if (data.action === 'delete') {
      if (!previous) c.fail('Scenario ID required');
      store.remove('scenarioPool', previous.id);
      return { ok: true };
    }
    if (data.action !== 'save') c.fail('Invalid pool action');
    const scenario = { id: previous?.id || randomUUID(), owner: user.id, name: c.text(data.name, 120),
      revision: (previous?.revision || 0) + 1, document: validateDocument(data.document),
      created: previous?.created || Date.now(), updated: Date.now() };
    store.put('scenarioPool', scenario, user.id);
    return { scenario };
  });
}

function runSnapshot(store, owner, data) {
  const previous = store.get('command', data.requestId);
  if (previous?.owner === owner && previous.payload.pool?.id === data.poolId && previous.payload.pool.revision === data.poolRevision)
    return previous.payload.pool;
  const item = getScenario(store, owner, data.poolId);
  if (data.poolRevision !== item.revision) c.fail('Scenario changed; reload before running', 409);
  return { id: item.id, revision: item.revision, name: item.name, document: item.document };
}

module.exports = { account, runSnapshot, validateDocument };
