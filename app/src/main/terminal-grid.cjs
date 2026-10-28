// Keep parser output, terminal geometry and snapshot capture in one ordered operation.
function withTerminalGrid(session, dimensions, capture) {
  const operation = (session.gridWork || Promise.resolve()).catch(() => {}).then(async () => {
    const { cols, rows } = dimensions;
    if ((cols !== undefined || rows !== undefined) && (!Number.isInteger(cols) || cols < 2 || cols > 500 || !Number.isInteger(rows) || rows < 1 || rows > 300)) throw new Error('터미널 크기가 올바르지 않습니다.');
    const drain = () => new Promise((resolve, reject) => {
      if (session.disposed) { reject(new Error('종료된 터미널입니다.')); return; }
      session.terminal.write('', resolve);
    });
    await drain();
    if (cols !== undefined && !session.stopping && !session.exited && (session.terminal.cols !== cols || session.terminal.rows !== rows)) {
      session.cachedSnapshot = undefined;
      session.terminal.resize(cols, rows);
      session.child.resize(cols, rows);
      // PTY applications redraw asynchronously after ConPTY receives the size.
      const started=Date.now();let sequence=session.sequence,quietSince=started;
      while(!session.exited&&!session.disposed&&Date.now()-started<750){
        await new Promise(resolve=>setTimeout(resolve,30));
        if(session.sequence!==sequence){sequence=session.sequence;quietSince=Date.now();}
        if(Date.now()-quietSince>=120)break;
      }
    }
    await drain();
    return capture();
  });
  session.gridWork = operation.then(() => {}, () => {});
  return operation;
}

module.exports = { withTerminalGrid };
