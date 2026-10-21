(() => {
  const root = document.getElementById('samples-view');
  const workspace = root.querySelector('.sample-workspace');
  const main = root.querySelector('.sample-room-main');
  const conversation = root.querySelector('.sample-conversation');
  const form = root.querySelector('#sample-message-form');
  function fold(title, content) {
    const details = document.createElement('details');
    details.className = 'sample-fold';
    const summary = document.createElement('summary');
    summary.textContent = title;
    details.append(summary, content);
    return details;
  }
  const coordinator = root.querySelector('.sample-coordinator');
  coordinator.querySelector('h3').textContent = '화면과 실행 연결을 만들고 있어요';
  coordinator.querySelector(':scope > p').remove();
  main.prepend(fold('코디네이터 · 전체 진행', coordinator));
  const result = root.querySelector('.sample-deliverables').closest('section');
  main.append(fold('작업 결과 · 1개 완료', result));
  const approval = root.querySelector('.sample-approval');
  main.append(fold('확인 요청 · 1건', approval));
  conversation.querySelector('header').remove();
  form.querySelector('label').textContent = '작업실에 한마디';
  main.append(fold('대화 기록', conversation), form);
  root.querySelector('.sample-room-aside').remove();
  root.querySelector('.sample-run-meta').remove();
  root.querySelector('.samples-heading').hidden = true;
  root.querySelector('.sample-workspace-heading .eyebrow').textContent = '나의 작업실 · 샘플';
  root.querySelector('.sample-workspace-heading p').remove();
  root.querySelector('.sample-workers-section > header > span').remove();
  workspace.classList.add('sample-simple');
  const pause = root.querySelector('#sample-pause');
  pause.addEventListener('click', () => {
    const paused = root.classList.toggle('sample-is-paused');
    pause.textContent = paused ? '계속하기' : '일시 정지';
    root.querySelector('#sample-run-state').textContent = paused ? '일시 정지' : '진행 중';
  });
  root.querySelectorAll('.sample-worker-toggle input').forEach(input => {
    input.addEventListener('change', () => {
      input.closest('.sample-worker').classList.toggle('sample-worker-off', !input.checked);
      input.parentElement.lastChild.textContent = input.checked ? '워커 켜짐' : '워커 꺼짐';
    });
  });
  root.querySelectorAll('[data-sample-decision]').forEach(button => {
    button.addEventListener('click', () => {
      root.querySelector('#sample-approval-status').textContent = '샘플 요청을 ' + button.dataset.sampleDecision + '했습니다.';
      root.querySelector('.sample-approval header .badge').textContent = '처리 완료';
      root.querySelectorAll('[data-sample-decision]').forEach(action => { action.disabled = true; });
    });
  });
  window.RoomUI.chatInput({ element: form, textarea: root.querySelector('#sample-message'), submit: form.querySelector('button[type=submit]'), label: '샘플 메시지', onSubmit: async payload => {
    const item = document.createElement('li');
    const sender = document.createElement('span');
    sender.textContent = '나 → 코디네이터';
    const body = document.createElement('p');
    body.textContent = payload.text.trim();
    item.append(sender, body);
    if (payload.attachments.length) item.append(window.RoomUI.attachmentList(payload.attachments));
    const chat = root.querySelector('#sample-chat');
    chat.append(item);
    chat.scrollTop = chat.scrollHeight;
  } });
})();
