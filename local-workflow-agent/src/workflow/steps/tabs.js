function updateTabs(s, body) {
  if (s.currentStep.action === 'closeTab') {
    const closedTabId = s.openedTabIds.pop();
    if (s.tabId === closedTabId) {
      s.tabId = null;
      s.currentUrl = '';
    }
  } else if (Number.isInteger(body.tabId)) {
    s.tabId = body.tabId;
    if (s.currentStep.action === 'openUrl') s.openedTabIds.push(body.tabId);
  }
  if (typeof body.pageUrl === 'string' && /^https?:\/\//.test(body.pageUrl)) s.currentUrl = body.pageUrl;
  else if (s.currentStep.action === 'openUrl') s.currentUrl = s.currentStep.url;
}

module.exports = { updateTabs };
