// "hop run <script>": a tunnel and an npm script that live and end together.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { startTunnel } from './index.js';
import { tunnelOptions } from './settings.js';

const windows = process.platform === 'win32';
const exec = promisify(execFile);
const GRACE = 5000;

/** The nearest folder with a package.json, like npm looks for it. */
export function projectDir(from = process.cwd()) {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    if (dir === path.dirname(dir)) throw new Error('there is no package.json here. Run this inside a project, or use: hop start <port> <subdomain>');
  }
}

function checkScript(dir, script) {
  const { scripts = {} } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (Object.hasOwn(scripts, script)) return;
  const known = Object.keys(scripts);
  throw new Error(`package.json has no script "${script}"${known.length ? `. It has: ${known.join(', ')}` : ''}`);
}

const answers = (port, host) => new Promise(resolve => {
  const s = net.connect({ port, host, timeout: 1000 });
  const end = result => { s.destroy(); resolve(result); };
  s.on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
});

export const portInUse = async port => (await Promise.all([answers(port, '127.0.0.1'), answers(port, '::1')])).some(Boolean);

function npm(args, options) {
  if (!windows) return spawn('npm', args, options);
  // npm.cmd needs a shell, which would read special characters in arguments as commands.
  const cli = [path.dirname(process.execPath), ...(process.env.PATH ?? '').split(path.delimiter)]
    .filter(d => path.isAbsolute(d)).map(d => path.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js')).find(f => fs.existsSync(f));
  if (!cli) throw new Error('cannot find npm. It is normally installed together with Node.js');
  return spawn(process.execPath, [cli, ...args], options);
}

/** End a process and everything it started. A dev server is usually a grandchild. */
async function killTree(pid) {
  if (windows) return exec('taskkill', ['/pid', `${pid}`, '/T', '/F']).catch(() => {});
  const { stdout } = await exec('ps', ['-A', '-o', 'pid=,ppid=']).catch(() => ({ stdout: '' }));
  const rows = stdout.trim().split('\n').map(l => l.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (const p of tree) tree.push(...rows.filter(([, parent]) => parent === p).map(([child]) => child));
  for (const p of tree) try { process.kill(p, 'SIGTERM'); } catch { /* already gone */ }
}

/**
 * Open the tunnel, then run the script. Resolves with the exit code for hop.
 * options are those of startTunnel, with server and key; stops is an EventEmitter of signals (process).
 */
export async function runScript({ dir, script, args = [], options, log = console.log, stops = process }) {
  checkScript(dir, script);
  tunnelOptions(options); // report mistakes before anything starts
  if (await portInUse(options.port)) {
    throw new Error(`port ${options.port} is already in use, so hop could share the wrong app. Stop what is using it, or change the port`);
  }
  const stop = new AbortController();
  let onStop = () => {};
  let stopping = false;
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    stops.on(s, () => {
      if (stopping) return onStop('now');
      stopping = true;
      stop.abort();
      onStop(s);
    });
  }
  const tunnel = await startTunnel({ ...options, log, signal: stop.signal });
  let failure;
  try {
    if (stopping) return 130;
    const child = npm(['run', script, ...(args.length ? ['--', ...args] : [])], { cwd: dir, stdio: 'inherit', env: { ...process.env, HOP_URL: tunnel.url } });
    const exited = new Promise((resolve, reject) => {
      child.on('error', err => reject(new Error(`cannot run npm: ${err.message}`)));
      child.on('exit', (code, signal) => resolve(code ?? 128 + (os.constants.signals[signal] ?? 0)));
    });
    let timer;
    onStop = signal => {
      // The terminal sends Ctrl+C to the script too; give it time to end by itself.
      if (signal === 'SIGINT') timer = setTimeout(() => killTree(child.pid), GRACE);
      else killTree(child.pid);
    };
    tunnel.closed.then(err => {
      failure = err;
      if (err) killTree(child.pid);
    });
    const code = await exited;
    clearTimeout(timer);
    if (failure) throw failure;
    return stopping ? 130 : code;
  } finally {
    await tunnel.close();
  }
}
