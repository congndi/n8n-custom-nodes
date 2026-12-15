const fs = require('fs');

const SESSIONS_PATH = process.env.ZALO_SESSIONS_PATH || '/home/node/.n8n/custom/zalo-sessions.json';

function loadAllSessions() {
  if (!fs.existsSync(SESSIONS_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(SESSIONS_PATH, 'utf8'));
  } catch (e) {
    return {};
  }
}

function saveSessionFor(label, data) {
  if (!label) throw new Error('Missing Account Label.');
  const all = loadAllSessions();
  all[label] = Object.assign({}, data, { savedAt: new Date().toISOString() });
  fs.writeFileSync(SESSIONS_PATH, JSON.stringify(all, null, 2), 'utf8');
}

function loadSessionFor(label) {
  if (!label) return null;
  const all = loadAllSessions();
  return all[label] || null;
}

function deleteSessionFor(label) {
  if (!label) throw new Error('Missing Account Label to delete.');
  const all = loadAllSessions();
  if (!(label in all)) return false;
  delete all[label];
  fs.writeFileSync(SESSIONS_PATH, JSON.stringify(all, null, 2), 'utf8');
  return true;
}

function listAccountLabels() {
  return Object.keys(loadAllSessions());
}

module.exports = { saveSessionFor, loadSessionFor, deleteSessionFor, listAccountLabels, loadAllSessions, SESSIONS_PATH };
