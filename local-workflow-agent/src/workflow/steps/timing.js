// Timeouts for one step. Defaults match the values the extension and content script already used.
function stepTimeouts(step) {
  const findMs = step.timeoutMs || 10000, navigationMs = step.navigationTimeoutMs ?? 30000;
  const completionMs = step.completion ? Number(step.completion.timeoutMs) || navigationMs : 0;
  return { findMs, navigationMs, completionMs };
}
function stepRetry(step) {
  const retry = step.retry && typeof step.retry === 'object' ? step.retry : {};
  return { attempts: Math.min(5, Math.max(0, Math.trunc(Number(retry.attempts)) || 0)), delayMs: Math.min(720000, Math.max(0, Number(retry.delayMs ?? 1000) || 0)) };
}
// Single source of truth for how long the agent waits for the extension. The extension receives it as
// `budgetMs` and stops itself 10 s earlier, so the two layers cannot disagree about the deadline.
function stepBudget(step) {
  const { findMs, navigationMs, completionMs } = stepTimeouts(step);
  const { attempts, delayMs } = stepRetry(step);
  const perAttempt = findMs * 3 + navigationMs * 2 + (step.waitAfterMs || 0) + 2500 +
    (step.times || 1) * (step.intervalMs || 2500) + completionMs;
  return perAttempt * (attempts + 1) + delayMs * attempts + 30000;
}

module.exports = { stepBudget, stepRetry, stepTimeouts };
