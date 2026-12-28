const { randomUUID } = require('crypto');

function createConfirmations({ session, persist, stop, status, sharesConfirmations }) {
  function confirm(s, issue) {
    const signal = s.controller.signal;
    const timed = ['download', 'stepError'].includes(issue.kind);
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      let timer;
      const clean = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); s.confirmation = null; s.decide = null; };
      const abort = () => { clean(); reject(new Error('Đã dừng tác vụ đang chờ xác nhận')); };
      s.confirmation = { ...issue, id: randomUUID(), executionId: s.executionId, step: s.index + 1 };
      if (timed) s.confirmation.expiresAt = Date.now() + 30000;
      s.decide = choice => {
        if (issue.kind === 'stepError') s.localPending = true;
        clean(); resolve(choice);
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        persist(s);
        if (timed) {
          const { id, expiresAt } = s.confirmation;
          // A remote decision recorded before the deadline can arrive on the next device poll.
          timer = setTimeout(() => {
            try { resolveConfirmation(s.profile, s.executionId, id, issue.kind === 'download', 'timeout'); }
            catch (error) { clean(); reject(error); }
          }, Math.max(0, expiresAt - Date.now()) + (s.remote || sharesConfirmations(s.profile, s.scenarioName) ? 4000 : 0));
          if (issue.kind === 'stepError') timer.unref?.();
        }
      } catch (error) { clean(); reject(error); }
    });
  }
  function resolveConfirmation(profile, executionId, id, proceed, source = 'local') {
    const s = session(profile);
    if (!s.running || s.executionId !== executionId || !s.confirmation || s.confirmation.id !== id || (typeof proceed !== 'boolean' && !(s.confirmation.kind === 'stepError' && proceed === 'retry'))) throw new Error('Xác nhận đã hết hiệu lực. Làm mới trạng thái.');
    if (source === 'local' && s.confirmation.expiresAt <= Date.now()) throw new Error('Đã hết thời gian xác nhận.');
    if (s.confirmation.kind === 'stepError' && (proceed === true ||
        (proceed === 'retry' && !['retry', 'inspect'].includes(s.confirmation.recoveryMode)))) {
      throw new Error('Không thể bỏ qua hoặc lặp lại bước chưa xác minh.');
    }
    s.steps[s.index].decisions ||= [];
    s.steps[s.index].decisions.push({ ...structuredClone(s.confirmation), proceed, source, at: new Date().toISOString() });
    persist(s);
    if (proceed) s.decide(proceed); else stop(profile);
    return status(profile);
  }
  return { confirm, resolveConfirmation };
}

module.exports = { createConfirmations };
