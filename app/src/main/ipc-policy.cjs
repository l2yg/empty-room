const methods = new Set(['runtime.handshake', 'cli.connect', 'cli.status', 'cli.setup-status', 'cli.login', 'mcp.status', 'mcp.reload', 'run.start', 'run.configure', 'run.list', 'run.get', 'run.stop', 'run.message', 'approval.resolve']);
const terminalActions = new Set(['list', 'attach', 'detach', 'write', 'resize', 'close', 'ack', 'resume']);
const workspaceMethods=new Set(['workspace.snapshot','workspace.agent.save','workspace.conversation.create','workspace.conversation.get','workspace.conversation.update','workspace.message.send','workspace.message.react','workspace.search','workspace.provider.status','workspace.provider.login','workspace.execution.stop','workspace.approval.resolve']);
for(const method of ['workspace.open','workspace.legacy.open','workspace.link.open'])workspaceMethods.add(method);
for(const method of ['workspace.provider.logout','workspace.provider.login.cancel'])workspaceMethods.add(method);
workspaceMethods.add('workspace.provider.recover');
for(const method of ['workspace.rules.list','workspace.rules.save','workspace.rules.history'])workspaceMethods.add(method);
workspaceMethods.add('workspace.rules.reload');
workspaceMethods.add('workspace.spreadsheet.read');
workspaceMethods.add('workspace.officeText.read');
for(const action of ['read','download'])workspaceMethods.add('workspace.officeEdit.'+action);
for(const action of ['get','save','list','discard'])workspaceMethods.add('workspace.officeEdit.draft.'+action);
for(const action of ['proposals','proposal.get','proposal.resolve'])workspaceMethods.add('workspace.officeEdit.'+action);
workspaceMethods.add('workspace.officeEdit.review');
workspaceMethods.add('workspace.pdfText.read');
workspaceMethods.add('workspace.spreadsheet.download');
for(const action of ['read','download','draft.get','draft.save','draft.list','draft.export','draft.import','proposals','proposal.get','proposal.resolve'])workspaceMethods.add('workspace.presentation.'+action);
workspaceMethods.add('workspace.artifact.relink');
for(const action of ['list','restore','discard'])workspaceMethods.add('workspace.artifact.outbox.'+action);
workspaceMethods.add('workspace.tool.files.read');
for(const action of ['get','save','list','export','import'])workspaceMethods.add('workspace.spreadsheet.draft.'+action);
for(const method of ['workspace.terminalHistory.list','workspace.terminalHistory.read'])workspaceMethods.add(method);
workspaceMethods.add('workspace.terminalHistory.document');
for(const method of ['workspace.migration.sources','workspace.migration.import'])workspaceMethods.add(method);
for(const action of ['delete','restore'])workspaceMethods.add('workspace.agent.'+action);
workspaceMethods.add('workspace.library');
workspaceMethods.add('workspace.library.page');
for(const action of ['status','transcribe','cancel'])workspaceMethods.add('workspace.speech.'+action);
for(const action of ['get','save','list','discard','review'])workspaceMethods.add('workspace.speech.draft.'+action);
for(const action of ['select','segment','release'])workspaceMethods.add('workspace.speech.wav.'+action);
workspaceMethods.add('workspace.library.pin');
workspaceMethods.add('workspace.table.download');
workspaceMethods.add('workspace.webhook.rotate');
workspaceMethods.add('workspace.webhook.receipts');
for(const action of ['status','start','stop'])workspaceMethods.add('workspace.webhook.'+action);
for(const action of ['status','save','remove'])workspaceMethods.add('workspace.webhook.signer.'+action);
for(const method of ['workspace.document.pin','workspace.document.download','workspace.file.download'])workspaceMethods.add(method);
workspaceMethods.add('workspace.message.retry');
workspaceMethods.add('workspace.message.receipt');
workspaceMethods.add('workspace.conversation.page');
for(const action of ['get','save','inspect'])workspaceMethods.add('workspace.composer.'+action);
for(const action of ['list','get','reassign'])workspaceMethods.add('workspace.verification.'+action);
for(const method of ['workspace.template.list','workspace.template.save','workspace.template.delete','workspace.template.export','workspace.template.import','workspace.template.download','workspace.template.builtins'])workspaceMethods.add(method);
for(const action of ['list','page','get','history','save','delete','search','proposals','proposal','resolve'])workspaceMethods.add('workspace.document.'+action);
workspaceMethods.add('workspace.approval.list');
workspaceMethods.add('workspace.approval.open');
for(const method of ['workspace.routine.list','workspace.routine.save','workspace.routine.run','workspace.routine.delete'])workspaceMethods.add(method);
workspaceMethods.add('workspace.routine.retry');
workspaceMethods.add('workspace.routine.history');
for(const action of ['inspect','download','cancel'])workspaceMethods.add('workspace.audio.'+action);
for(const action of ['inspect','download','cancel'])workspaceMethods.add('workspace.video.'+action);
workspaceMethods.add('workspace.document.shares');
workspaceMethods.add('workspace.document.share');
workspaceMethods.add('workspace.document.share-history');
for(const action of ['shares','share','share-history'])workspaceMethods.add('workspace.library.'+action);
for(const action of ['list','save','delete'])workspaceMethods.add('workspace.vault.'+action);
workspaceMethods.add('workspace.vault.use');
workspaceMethods.add('workspace.vault.history');
workspaceMethods.add('workspace.vault.scope');
workspaceMethods.add('workspace.vault.lock.recover');
for(const action of ['status','retry'])workspaceMethods.add('workspace.vault.team-audit.'+action);
workspaceMethods.add('workspace.external_action.list');
workspaceMethods.add('workspace.external_action.get');
workspaceMethods.add('workspace.external_action.resolve');
workspaceMethods.add('workspace.external_action.execute');
for(const action of ['list','save','member.save','member.issue','share','audit','audit.page'])workspaceMethods.add('workspace.team.'+action);
for(const action of ['status','start','stop','cleanup'])workspaceMethods.add('workspace.remote.'+action);
for(const action of ['list','save'])workspaceMethods.add('workspace.mcp.config.'+action);
workspaceMethods.add('workspace.routine.calendars');
workspaceMethods.add('workspace.skill.demonstration.get');
for(const action of ['get','save'])workspaceMethods.add('workspace.skill.editor.'+action);
for(const action of ['list','get','delete'])workspaceMethods.add('workspace.skill.editor.history.'+action);
for(const action of ['list','delete'])workspaceMethods.add('workspace.skill.demonstration.'+action);
for(const method of ['workspace.skill.list','workspace.skill.save','workspace.skill.delete','workspace.skill.demonstration'])workspaceMethods.add(method);
for(const method of ['workspace.proposal.list','workspace.proposal.resolve','workspace.proposal.page'])workspaceMethods.add(method);
for(const method of ['workspace.memory.search','workspace.memory.read','workspace.memory.remember','workspace.memory.forget'])workspaceMethods.add(method);
workspaceMethods.add('workspace.execution.list');
workspaceMethods.add('workspace.provider.models');
workspaceMethods.add('workspace.migration.status');
for(const method of ['workspace.mcp.list','workspace.mcp.login','workspace.mcp.reload'])workspaceMethods.add(method);

function validateMethod(method) {
  if (!methods.has(method)&&!workspaceMethods.has(method)) throw new Error('허용되지 않은 메서드입니다.');
}

function validateTerminalRequest(action, params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('터미널 요청을 확인해주세요.');
  if (action === 'create') return;
  if (!terminalActions.has(action)) throw new Error('허용되지 않은 터미널 요청입니다.');
  if (action !== 'list' && (typeof params.id !== 'string' || params.id.length > 80)) throw new Error('터미널 ID를 확인해주세요.');
  if (action === 'write' && (typeof params.data !== 'string' || params.data.length > 1048576)) throw new Error('터미널 입력이 너무 큽니다.');
  if (action === 'ack' && (!Number.isSafeInteger(params.sequence) || params.sequence < 0)) throw new Error('터미널 출력 순서를 확인해주세요.');
  if (action === 'resize' && (![params.cols, params.rows].every(Number.isInteger) || params.cols < 2 || params.cols > 500 || params.rows < 1 || params.rows > 300)) throw new Error('터미널 크기를 확인해주세요.');
}

function externalUrl(raw, hosts, message) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password) throw new Error(message);
  return url.href;
}

module.exports = { validateMethod, validateTerminalRequest, externalUrl };
