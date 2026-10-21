window.RoomComponents = (() => {
  function agentCard(worker, index, labels, { variant, glass } = {}) {
    const node = window.RoomUI.node;
    const card = node('article', 'agent-card');
    card.dataset.worker = worker.id;
    card.dataset.status = worker.status;
    const header = node('div', 'agent-top');
    const name = node('div', 'agent-name', worker.role);
    const coordinator = worker.id === 'coordinator';
    name.append(node('small', '', coordinator ? 'COORDINATOR' : (worker.kind === 'review' ? 'REVIEW ' : 'AGENT ') + String(index + 1).padStart(2, '0')));
    header.append(node('div', 'agent-avatar', coordinator ? 'c' : String(index + 1)), name, node('span', 'agent-status', labels[worker.status] || worker.status));
    card.append(header, node('pre', 'agent-output' + (worker.error ? ' agent-error' : ''), worker.error || worker.output || '맡은 일을 준비하고 있습니다.'));
    return window.RoomUI.appearance(card, { variant, glass });
  }
  return { agentCard };
})();
