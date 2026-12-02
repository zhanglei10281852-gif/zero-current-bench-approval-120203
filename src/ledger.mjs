// 工作台台账：把安排、现场观察、签单、接线事实与核查结论持久化到一个 JSON 台账。
// 写入采用 临时文件 + rename 原子替换；所有摄取按稳定 uid 幂等。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const LEDGER_VERSION = 1;

export function emptyLedger({ inputsDir = null, caseLabel = 'inputs/case.json' } = {}) {
  return {
    version: LEDGER_VERSION,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    inputsDir,
    caseLabel,
    devices: {
      meter: { key: 'meter', source: 'meter', url: null, wire: null, boot: null, knownBoot: 1, ingestedUids: [] },
      mounting: { key: 'mounting', source: 'mounting', url: null, wire: null, boot: null, knownBoot: 1, ingestedUids: [] },
    },
    // 业务安排（我方提交给设备的动作请求），按我方 arrangement id 索引。
    arrangements: [],
    // 设备事件转化来的现场观察，uid = source:boot:seq。
    observations: [],
    // 输入资料携带的既有现场事实（上午批次、采用记录、旧凭条）。
    legacyFacts: [],
    // 验收签单（含上午旧票的保留登记）。
    tickets: [],
    // 接线状态派生结果缓存（每次 collect/trace 重算）。
    wireState: null,
    // 核查结论（install-check / recover / selfcheck 等）。
    checks: [],
  };
}

export class Ledger {
  constructor(path, data) {
    this.path = path;
    this.data = data;
  }

  static async open(dir, { create = true } = {}) {
    const path = join(dir, 'ledger.json');
    try {
      const raw = await readFile(path, 'utf8');
      const data = JSON.parse(raw);
      if (data.version !== LEDGER_VERSION) throw new Error(`台账版本不支持：${data.version}`);
      return new Ledger(path, data);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!create) throw new Error(`台账不存在：${path}`);
      await mkdir(dir, { recursive: true });
      const ledger = new Ledger(path, emptyLedger());
      await ledger.save();
      return ledger;
    }
  }

  static async loadOrInit(dir, init = {}) {
    return Ledger.open(dir, { create: true }).then(async ledger => {
      if (!ledger.data.caseLabel) Object.assign(ledger.data, emptyLedger(init));
      return ledger;
    });
  }

  async save() {
    this.data.updatedAt = new Date().toISOString();
    await mkdir(join(this.path, '..'), { recursive: true });
    const tmp = this.path + '.writing';
    await writeFile(tmp, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
    await rename(tmp, this.path);
  }

  device(key) {
    if (!this.data.devices[key]) throw new Error(`未知设备台账键：${key}`);
    return this.data.devices[key];
  }

  upsertArrangement(arr) {
    const idx = this.data.arrangements.findIndex(a => a.id === arr.id);
    if (idx >= 0) {
      this.data.arrangements[idx] = { ...this.data.arrangements[idx], ...arr, updatedAt: new Date().toISOString() };
      return this.data.arrangements[idx];
    }
    const record = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...arr };
    this.data.arrangements.push(record);
    return record;
  }

  getArrangement(id) {
    return this.data.arrangements.find(a => a.id === id) ?? null;
  }

  /** 幂等加入一条观察；返回 {record, added}。 */
  addObservation(obs) {
    const existing = this.data.observations.find(o => o.uid === obs.uid);
    if (existing) return { record: existing, added: false };
    this.data.observations.push({ ingestedAt: new Date().toISOString(), ...obs });
    const dev = this.device(obs.device);
    if (!dev.ingestedUids.includes(obs.uid)) dev.ingestedUids.push(obs.uid);
    return { record: this.data.observations[this.data.observations.length - 1], added: true };
  }

  observationsFor(deviceKey) {
    return this.data.observations.filter(o => o.device === deviceKey).sort((a, b) =>
      (a.boot - b.boot) || (a.seq - b.seq));
  }

  upsertLegacyFact(fact) {
    const idx = this.data.legacyFacts.findIndex(f => f.uid === fact.uid);
    if (idx >= 0) {
      this.data.legacyFacts[idx] = { ...this.data.legacyFacts[idx], ...fact };
      return this.data.legacyFacts[idx];
    }
    this.data.legacyFacts.push(fact);
    return fact;
  }

  upsertTicket(ticket) {
    const idx = this.data.tickets.findIndex(t => t.ticket === ticket.ticket);
    if (idx >= 0) {
      this.data.tickets[idx] = { ...this.data.tickets[idx], ...ticket, updatedAt: new Date().toISOString() };
      return this.data.tickets[idx];
    }
    this.data.tickets.push({ issuedAt: new Date().toISOString(), ...ticket });
    return this.data.tickets[this.data.tickets.length - 1];
  }

  getTicket(ticketId) {
    return this.data.tickets.find(t => t.ticket === ticketId) ?? null;
  }

  addCheck(check) {
    const record = { at: new Date().toISOString(), ...check };
    const idx = this.data.checks.findIndex(c => c.name === check.name && c.scope === check.scope);
    if (idx >= 0) this.data.checks[idx] = record;
    else this.data.checks.push(record);
    return record;
  }

  /** 导出一份纯 JSON 快照（供 status.json / trace 等产物）。 */
  snapshot() {
    return structuredClone(this.data);
  }
}
