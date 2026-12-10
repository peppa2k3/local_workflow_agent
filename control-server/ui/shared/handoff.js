export function readDraft(email) {
  try { return JSON.parse(sessionStorage.getItem('control.dispatch.' + email)) || {}; }
  catch { return {}; }
}
export function saveDraft(email, changes) {
  sessionStorage.setItem('control.dispatch.' + email, JSON.stringify({...readDraft(email), ...changes}));
}
export function clearDraft(email) { sessionStorage.removeItem('control.dispatch.' + email); }
