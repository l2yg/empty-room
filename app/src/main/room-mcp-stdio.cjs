const http = require('node:http');
const readline = require('node:readline');

const endpoint = process.env.EMPTY_ROOM_MCP_ENDPOINT;
const token = process.env.EMPTY_ROOM_MCP_TOKEN;
if (!endpoint || !token || !/^http:\/\/127\.0\.0\.1:\d+\/bridge$/.test(endpoint)) process.exit(1);
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function forward(message) {
  const body = JSON.stringify(message);
  return new Promise((resolve, reject) => {
    const request = http.request(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, response => {
      let data = ''; response.setEncoding('utf8');
      response.on('data', chunk => { data += chunk; if (data.length > 2 * 1024 * 1024) request.destroy(new Error('MCP 응답이 너무 큽니다.')); });
      response.on('end', () => { try { if (response.statusCode !== 200) throw new Error('MCP 브리지 연결이 종료되었습니다.'); resolve(JSON.parse(data)); } catch (error) { reject(error); } });
    });
    request.setTimeout(60000, () => request.destroy(new Error('MCP 응답 시간 초과')));
    request.on('error', reject); request.end(body);
  });
}
async function handleLine(line) {
  let message;
  let responded = false;
  try {
    if (Buffer.byteLength(line) > 1024 * 1024) throw new Error('MCP 요청이 너무 큽니다.');
    message = JSON.parse(line);
    if (message.id === undefined) return;
    const result = await forward(message);
    await new Promise((resolve, reject) => process.stdout.write(JSON.stringify(result) + '\n', error => error ? reject(error) : resolve()));
    responded = true;
    if (result.result?._meta?.completionReceipt) {
      const delivery = await forward({ jsonrpc: '2.0', id: 'delivered-' + message.id, method: 'room/completionDelivered', params: { receipt: result.result._meta.completionReceipt } });
      if (delivery.error) throw new Error(delivery.error.message);
    }
  } catch (error) {
    if (!responded && message?.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: error.message } }) + '\n');
    else process.stderr.write(error.message + '\n');
  }
}
let requests = Promise.resolve();
lines.on('line', line => { requests = requests.then(() => handleLine(line)); });
