const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');
const { withTerminalGrid } = require('../app/src/main/terminal-grid.cjs');

const write = (terminal, value) => new Promise(resolve => terminal.write(value, resolve));
const contents = terminal => ({
  lines: Array.from({ length: terminal.buffer.active.length }, (_, index) => {
    const line = terminal.buffer.active.getLine(index);
    return [line.translateToString(true), line.isWrapped];
  }),
  cursor: [terminal.buffer.active.cursorX, terminal.buffer.active.cursorY]
});

test('queued output is parsed at its original width before hidden worker resize', async t => {
  const terminal = new Terminal({ cols: 100, rows: 30, allowProposedApi: true });
  const reference = new Terminal({ cols: 100, rows: 30, allowProposedApi: true });
  const unsynchronized = new Terminal({ cols: 100, rows: 30, allowProposedApi: true });
  t.after(() => { terminal.dispose(); reference.dispose(); unsynchronized.dispose(); });
  const output = '\x1b[2J\x1b[H' + 'A'.repeat(90) + '\r\n\x1b[3;85Hworker result\r\nnext line';
  await write(reference, output);
  reference.resize(60, 24);
  unsynchronized.write(output);
  unsynchronized.resize(60, 24);
  await write(unsynchronized, '');
  assert.notDeepEqual(contents(unsynchronized), contents(reference));
  let resizeCount = 0;
  const session = { terminal, child: { resize(cols, rows) {
    resizeCount++;
    assert.equal(terminal.cols, cols);
    assert.equal(terminal.rows, rows);
  } } };
  terminal.write(output);
  const snapshot = await withTerminalGrid(session, { cols: 60, rows: 24 }, () => contents(terminal));
  assert.equal(resizeCount, 1);
  assert.deepEqual(snapshot, contents(reference));
});

test('captured resized snapshot replays with the same cells and cursor', async t => {
  const terminal = new Terminal({ cols: 100, rows: 30, allowProposedApi: true });
  const addon = new SerializeAddon(); terminal.loadAddon(addon);
  const session = { terminal, child: { resize() {} } };
  t.after(() => terminal.dispose());
  terminal.write('\x1b[2J\x1b[Hone\r\n\x1b[10Ctwo\r\nworker output');
  const snapshot = await withTerminalGrid(session, { cols: 80, rows: 26 }, () => ({ cols: terminal.cols, rows: terminal.rows, data: addon.serialize() }));
  const replay = new Terminal({ cols: snapshot.cols, rows: snapshot.rows, allowProposedApi: true });
  t.after(() => replay.dispose());
  await write(replay, snapshot.data);
  assert.deepEqual(contents(replay), contents(terminal));
});

test('overlapping layout changes serialize capture in request order', async t => {
  const terminal = new Terminal({ cols: 100, rows: 30, allowProposedApi: true });
  t.after(() => terminal.dispose());
  const operations = [];
  const session = { terminal, child: { resize(cols) { operations.push(cols); } } };
  const first = withTerminalGrid(session, { cols: 80, rows: 24 }, () => terminal.cols);
  const second = withTerminalGrid(session, { cols: 60, rows: 20 }, () => terminal.cols);
  assert.deepEqual(await Promise.all([first, second]), [80, 60]);
  assert.deepEqual(operations, [80, 60]);
});

test('exited or stopping native grids are preserved', async t => {
  const terminal = new Terminal({ cols: 100, rows: 30 });
  t.after(() => terminal.dispose());
  const session = { terminal, exited: true, child: { resize() { assert.fail('must not resize exited CLI'); } } };
  assert.equal(await withTerminalGrid(session, { cols: 80, rows: 24 }, () => terminal.cols), 100);
  session.exited = false; session.stopping = true;
  assert.equal(await withTerminalGrid(session, { cols: 80, rows: 24 }, () => terminal.cols), 100);
});

test('invalid geometry fails without blocking the next valid attachment', async t => {
  const terminal = new Terminal({ cols: 100, rows: 30 });
  t.after(() => terminal.dispose());
  const session = { terminal, child: { resize() {} } };
  await assert.rejects(withTerminalGrid(session, { cols: 0, rows: 24 }, () => {}), /크기/);
  assert.equal(await withTerminalGrid(session, { cols: 80, rows: 24 }, () => terminal.cols), 80);
});
