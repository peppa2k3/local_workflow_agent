window.workflowStudioHandoff = {
  save(value) {
    sessionStorage.setItem('workflow-studio-handoff', JSON.stringify(value));
  },
  take() {
    const raw = sessionStorage.getItem('workflow-studio-handoff');
    sessionStorage.removeItem('workflow-studio-handoff');
    if (!raw) return null;
    try {
      const value = JSON.parse(raw);
      if (!value || !['video', 'file'].includes(value.type) || typeof value.value !== 'string' || !value.value) return null;
      return value;
    } catch { return null; }
  }
};
