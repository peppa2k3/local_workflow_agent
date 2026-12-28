// One dispatch per account and tab. A history link is a view, never a new target.
export function readDraft(email) {
  try {
    const draft = JSON.parse(sessionStorage.getItem('control.dispatch.' + email));
    return draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : {};
  } catch {
    return {};
  }
}

export function saveDraft(email, draft) {
  sessionStorage.setItem('control.dispatch.' + email, JSON.stringify(draft));
}

export function clearDraft(email) {
  try {
    sessionStorage.removeItem('control.dispatch.' + email);
  } catch {
    // Storage may be disabled. Still finish logout or acknowledge a successful command.
  }
}

// Profile directories and clip IDs belong to one machine. Overrides belong
// to a single scenario (including its pool revision), even if keys coincide.
export function retarget(draft, { device = draft.device, scenario, pool = null }) {
  const sameDevice = device === draft.device;
  const sameScenario = scenario === draft.scenario && pool?.id === draft.pool?.id &&
    pool?.revision === draft.pool?.revision;
  return {
    ...draft, device, scenario, pool,
    profile: sameDevice ? draft.profile : '',
    fields: sameDevice && sameScenario ? draft.fields : {},
    clips: sameDevice && sameScenario ? draft.clips : {},
  };
}

export function openDispatch(email, draft) {
  try {
    saveDraft(email, draft);
    location.assign('/devices?draft=1');
  } catch {
    toast.error('Không lưu được bản nháp. Hãy cho phép lưu trữ trong tab này.');
  }
}

// The browser can restore a page with stale forms after a successful send or logout.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});
