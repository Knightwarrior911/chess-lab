// Node-only UCI transport that drives the real Stockfish engine via child_process, implementing
// the same {send, onMessage, terminate} interface engine.js expects from a browser Worker.
import { spawn } from 'node:child_process';
import stockfish from 'stockfish';

export function createNodeTransport() {
  const enginePath = stockfish.findEngine('lite-single');
  const child = spawn(process.execPath, [enginePath], { stdio: 'pipe' });
  child.on('error', () => {}); // process-level spawn/runtime errors: surfaced via onMessage/timeouts instead
  child.stdin.on('error', () => {}); // writing after the engine process has exited (e.g. during teardown)
  let handler = null;
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (handler && line.trim()) handler(line);
    }
  });
  return {
    send(cmd) {
      if (child.stdin.writable) child.stdin.write(cmd + '\n');
    },
    onMessage(cb) {
      handler = cb;
    },
    terminate() {
      if (child.stdin.writable) child.stdin.write('quit\n');
      child.kill();
    },
  };
}
