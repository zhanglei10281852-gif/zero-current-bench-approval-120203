// 演练/测试用的现场模拟器进程管理：启动 field-sim.mjs（端口 0 自动分配），
// 读取标准输出首行的回环地址；支持结束后用同一状态文件重启（地址可能变化）。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const SIM_PATH = fileURLToPath(new URL('../field-sim.mjs', import.meta.url));
export const INPUTS_DIR = fileURLToPath(new URL('../inputs/', import.meta.url));

export class SimDevice {
  /**
   * @param {object} opts
   * @param {string} opts.configFile  station-a.json / station-b.json 绝对路径
   * @param {string} opts.stateFile  独立状态文件
   * @param {string} [opts.label]
   */
  constructor({ configFile, stateFile, label = 'device' }) {
    this.configFile = configFile;
    this.stateFile = stateFile;
    this.label = label;
    this.child = null;
    this.url = null;
  }

  async start() {
    this.child = spawn(process.execPath, [SIM_PATH, this.configFile, this.stateFile, '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child.stderr.on('data', chunk => {
      // 模拟器正常不输出 stderr；保留以便排障。
      if (process.env.BENCH_SIM_DEBUG) process.stderr.write(`[sim:${this.label}] ${chunk}`);
    });
    this.exited = false;
    const exitInfo = new Promise(resolve => this.child.once('exit', code => { this.exited = true; resolve({ code }); }));
    const lines = createInterface({ input: this.child.stdout });
    const online = once(lines, 'line');
    const race = await Promise.race([
      online.then(([line]) => ({ line })),
      exitInfo.then(({ code }) => { throw new Error(`模拟设备 ${this.label} 提前退出，code=${code}`); }),
    ]);
    const info = JSON.parse(race.line);
    this.url = info.url;
    this.source = info.source;
    return this;
  }

  async stop() {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) return;
    const down = once(this.child, 'exit');
    this.child.kill('SIGTERM');
    await down;
    this.child = null;
  }

  /** 模拟断线：直接结束进程（状态已持久化），之后可 start() 用同一状态文件接回。 */
  async dropConnection() {
    await this.stop();
    this.url = null;
  }
}

export function stationConfig(name) {
  return join(INPUTS_DIR, name);
}
