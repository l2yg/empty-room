window.RoomMessageQueue = ({ input, send, getRun, onError }) => {
  const U = window.RoomUI, root = document.getElementById('message-queue');
  const storageKey = 'empty-room.message-queue.v1';
  let entries = [], active = null, dragging = null;
  const dispatchedRounds = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) entries = saved.filter(item => typeof item.id === 'string' && typeof item.runId === 'string' && typeof item.text === 'string' && Array.isArray(item.attachments));
  } catch (error) { onError(new Error('저장된 전송 대기 요청을 불러오지 못했습니다.')); }
  function save() { localStorage.setItem(storageKey, JSON.stringify(entries)); }
  function change(next) {
    const previous = entries; entries = next;
    try { save(); } catch (error) { entries = previous; throw new Error('대기열을 저장하지 못했습니다. 저장 공간을 확인해주세요.'); }
    render();
  }
  function act(work) { try { work(); } catch (error) { onError(error); } }
  function move(id, offset) {
    const run = getRun(), local = entries.filter(item => item.runId === run?.id), index = local.findIndex(item => item.id === id);
    const target = local[index + offset]; if (!target || active) return;
    const next = [...entries], from = next.findIndex(item => item.id === id), to = next.indexOf(target);
    next.splice(to, 0, next.splice(from, 1)[0]); change(next);
  }
  async function deliver(item, automatic = false) {
    if (active) return;
    const run = getRun();
    if (run?.id === item.runId && ['completed', 'failed', 'stopped', 'blocked'].includes(run.status)) dispatchedRounds.set(run.id, run.round || 0);
    active = item.id; item.error = ''; render();
    try {
      await send(item);
      change(entries.filter(entry => entry.id !== item.id));
    } catch (error) {
      item.error = error.message || String(error);
      try { save(); } catch (storageError) { onError(storageError); }
      if (!automatic) onError(error);
    } finally { active = null; render(); }
  }
  function render() {
    const run = getRun(), local = entries.filter(item => item.runId === run?.id);
    root.hidden = !local.length; root.replaceChildren();
    if (!local.length) return;
    const title = U.node('div', 'room-queue-heading'); title.append(U.icon('terminal'), U.node('span', '', '다음 요청 · ' + local.length));
    root.append(title);
    for (const [index, item] of local.entries()) {
      const row = U.node('article', 'room-queue-item'); row.dataset.id = item.id;
      const preview = U.button({ text: item.text || '첨부 ' + item.attachments.length + '개', variant: 'ghost', onClick: () => {
        const content = U.node('div'); content.append(U.node('pre', 'room-detail-output', item.text || '첨부 자료'), U.attachmentList(item.attachments));
        U.bottomSheet({ title: '대기 중인 요청', content }).open();
      } });
      preview.classList.add('room-queue-preview'); preview.title = item.text;
      const order = U.node('span', 'room-queue-order', String(index + 1));
      order.draggable = !active; order.title = '드래그하여 순서 변경';
      order.addEventListener('dragstart', event => { dragging = item.id; event.dataTransfer.setData('text/plain', item.id); event.dataTransfer.effectAllowed = 'move'; });
      order.addEventListener('dragend', () => { dragging = null; });
      row.addEventListener('dragover', event => { if (dragging && !active) event.preventDefault(); });
      row.addEventListener('drop', event => { event.preventDefault(); if (!dragging || active) return; act(() => move(dragging, index - local.findIndex(entry => entry.id === dragging))); dragging = null; });
      const actions = U.node('div', 'room-queue-actions');
      const button = options => U.button({ variant: 'ghost', size: 'sm', disabled: !!active, ...options });
      actions.append(button({ text: '↑', label: '위로 이동', disabled: !!active || index === 0, onClick: () => act(() => move(item.id, -1)) }), button({ text: '↓', label: '아래로 이동', disabled: !!active || index === local.length - 1, onClick: () => act(() => move(item.id, 1)) }),
        button({ icon: 'arrow_forward', label: '지금 전달', onClick: () => deliver(item) }),
        button({ icon: 'content_copy', label: '입력창에서 수정', onClick: () => act(() => {
          const draft = input.getDraft();
          if (draft.text.trim() || draft.attachments.length || draft.pending) throw new Error('작성 중인 내용을 먼저 보내거나 비워주세요.');
          change(entries.filter(entry => entry.id !== item.id));
          input.setDraft({ text: item.text, attachments: item.attachments, pending: 0 }); input.textarea.focus();
        }) }), button({ icon: 'close', label: '대기 요청 삭제', onClick: () => act(() => change(entries.filter(entry => entry.id !== item.id))) }));
      row.append(order, preview, actions);
      if (item.attachments.length) row.append(U.node('small', 'room-queue-note', '첨부 ' + item.attachments.length + '개'));
      if (item.error || active === item.id) row.append(U.node('small', 'room-queue-note', active === item.id ? '전달 중…' : '전달 실패 · ' + item.error + ' · 지금 전달로 재시도'));
      root.append(row);
    }
  }
  return {
    render,
    enqueue(runId, payload) {
      if (entries.filter(item => item.runId === runId).length >= 128) throw new Error('전송 대기는 작업실당 128개까지 가능합니다. 기존 요청을 먼저 처리해주세요.');
      change([...entries, { id: crypto.randomUUID(), runId, text: payload.text.trim(), attachments: payload.attachments.map(item => ({ ...item })) }]);
      const run = getRun();
      if (run?.id === runId && ['failed', 'stopped', 'blocked'].includes(run.status)) {
        const first = entries.find(item => item.runId === runId); if (first) deliver(first);
      }
    },
    update(run) {
      const confirmed = new Set((run?.messages || []).map(message => message.clientOperationId).filter(Boolean));
      if (entries.some(item => item.runId === run?.id && confirmed.has(item.id) && item.id !== active)) {
        act(() => change(entries.filter(item => item.runId !== run.id || !confirmed.has(item.id) || item.id === active)));
      }
      render();
      if (!run || run.status !== 'completed' || active) return;
      const item = entries.find(entry => entry.runId === run.id);
      const round = run.round || 0;
      if (!item || item.error || dispatchedRounds.get(run.id) === round) return;
      dispatchedRounds.set(run.id, round);
      deliver(item, true);
    }
  };
};
