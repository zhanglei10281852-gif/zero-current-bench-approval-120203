// 业务工作流：资料导入 → 提交真实试测/安装安排 → 收集现场实到 → 签验收
// → 工程状态矩阵 → 公共证据追踪 → 旧编号安装台回查 → 断线恢复定位。
// 本模块不主动制造现场报告：安排来自业务操作，观察只来自设备事件。
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Ledger } from './ledger.mjs';
import { FieldDeviceClient, BootGenerationError } from './device-client.mjs';
import {
  evaluateAbsolute,
  evaluateCurve,
  matchSharedReference,
  deriveWireState,
  assessLegacyAttach,
  buildSharedTrace,
  planSlots,
  decisionSummary,
} from './domain.mjs';

export const MODE_CODE = { light: 'L', combo: 'C' };

export async function openWorkspace(dir) {
  return Ledger.open(dir, { create: true });
}

export function clientFor(ws, deviceKey, explicitUrl = null) {
  const envName = deviceKey === 'meter' ? 'BENCH_METER_URL' : 'BENCH_MOUNT_URL';
  const url = explicitUrl ?? process.env[envName] ?? ws.data.devices[deviceKey]?.url ?? null;
  if (!url) throw new Error(`缺少 ${deviceKey} 设备地址：请用 --${deviceKey}-url 或环境变量 ${envName} 指定，或先运行 drill`);
  return new FieldDeviceClient(url);
}

export async function writeJsonArtifact(dir, name, value) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
  return path;
}

/** 把每张签单导出为独立 JSON 签单文件（领取方持单/查档用）。 */
export async function writeTicketArtifacts(ws, dir) {
  const ticketDir = join(dir, 'tickets');
  await mkdir(ticketDir, { recursive: true });
  const paths = [];
  for (const ticket of ws.data.tickets) {
    const safe = String(ticket.ticket).replace(/[^A-Za-z0-9_.-]/g, '-');
    const path = join(ticketDir, `${safe}.json`);
    await writeFile(path, JSON.stringify({ ...ticket, exportedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8');
    paths.push(path);
  }
  return paths;
}

// ---------------------------------------------------------------------------
// 资料导入：case.history 的既有事实 + consumer.prior 旧样例 → 台账与旧票登记
// ---------------------------------------------------------------------------

export function importInputs(ws, inputs) {
  const { case: c, consumer } = inputs;
  ws.data.consumer = { contract: consumer.contract, readback: consumer.readback, prior: consumer.prior };
  ws.data.caseControls = c.controls ?? null;
  ws.data.orders = c.orders ?? null;
  ws.data.limits = c.limits;
  ws.data.curveCatalog = c.tags;
  ws.data.slots = c.slots;

  for (const row of c.history ?? []) {
    const [seq, kind, a, b, e] = row;
    if (kind === 'accepted') {
      const [ticket, tag, mode] = [e, a, b];
      ws.upsertLegacyFact({ uid: `case-history:${seq}`, source: 'inputs/case.json#history', seq, kind: 'accepted-ticket', ticket, tag, mode, status: 'accepted' });
      const prior = consumer.prior && consumer.prior.ticket === ticket ? consumer.prior : null;
      ws.upsertTicket({
        ticket,
        tag,
        mode,
        status: 'legacy-preserved',
        legacy: true,
        basis: 'legacy',
        passed: true,
        proofDependency: 'legacy-issuance',
        source: 'case.history',
        issuedAtSimSeq: seq,
        bindings: {
          meterId: c.meters ? Object.keys(c.meters)[0] : 'M',
          meterAdoption: findAdoption(c.history) ?? null,
          referenceUsed: 'shared-Z',
          wireRevision: prior?.wireRevision ?? 'wire-21',
          wireRevisionSource: prior ? 'inputs/consumer.json#prior' : '同一上午 shared-Z 批次采用版本（case.history#adopted）',
          litInterval: c.tags?.[tag]?.[mode] ? { reading: c.tags[tag][mode], actual: null, note: '上午交付曲线区间' } : null,
        },
        evaluation: { basis: 'legacy-issued', note: '上午已验收并在 case.history 留 accepted 事实；原签发事实保留' },
        evidence: { uids: [`case-history:${seq}`], keys: [], commandIds: [] },
        uses: [{ kind: 'batch-light-replacement', tag, mode, target: `上午低档批次 ${tag}`, usableNow: true }],
        restrictions: [
          `旧编号 ${ticket} 的合格范围冻结为 ${tag}/${mode}；按发出时参考回查，不用事后曲线覆盖`,
          '其零点背景为 shared-Z/wire-21；参考线脱开后不得在新接线版本下复用同一扣除背景做新签',
        ],
      });
    } else if (kind === 'adopted') {
      const [meter, wire, reference] = [a, b, e];
      ws.upsertLegacyFact({ uid: `case-history:${seq}`, source: 'inputs/case.json#history', seq, kind: 'meter-adoption', meter, wire, reference });
    }
  }

  if (consumer.prior) {
    const p = consumer.prior;
    ws.upsertLegacyFact({
      uid: 'consumer:prior', source: 'inputs/consumer.json', kind: 'consumer-prior-sample',
      ticket: p.ticket, tag: p.tag, mode: p.mode, wireRevision: p.wireRevision,
    });
    const existing = ws.getTicket(p.ticket);
    if (existing) {
      ws.upsertTicket({
        ticket: p.ticket,
        bindings: { ...existing.bindings, wireRevision: p.wireRevision, wireRevisionSource: 'inputs/consumer.json#prior' },
        consumerReadback: { fields: consumer.readback ?? ['ticket', 'tag', 'mode', 'wireRevision'] },
      });
    }
  }
  return ws.data;
}

function findAdoption(history) {
  const row = (history ?? []).find(r => r[1] === 'adopted');
  if (!row) return null;
  const [seq, , meter, wire, reference] = row;
  return { seq, meter, wire, reference };
}

// ---------------------------------------------------------------------------
// 安排：计量员/领取方提交真正的试测或安装动作请求
// ---------------------------------------------------------------------------

export async function registerDevice(ws, key, client) {
  const info = await client.device();
  const dev = ws.device(key);
  Object.assign(dev, { source: info.source, role: info.role, wire: info.wire, boot: info.boot, knownBoot: info.boot, url: client.baseUrl });
  return info;
}

export async function submitArrangement(ws, client, spec) {
  const { id, device, verb, subject, purpose = '', plannedMinute = null, plannedWindow = null } = spec;
  if (!id || !verb || !subject) throw new Error('安排必须包含 id/verb/subject');
  const before = ws.getArrangement(id);
  const result = await client.postCommand({ id, verb, subject });
  const rec = result.record;
  const arr = ws.upsertArrangement({
    id,
    device,
    commandId: id, // 本工作台用稳定业务 id 作为设备请求号
    verb,
    subject,
    purpose,
    plannedMinute,
    plannedWindow,
    requestStatus: result.status,
    phase: rec.phase,
    receipt: rec.receipt ?? null,
    signature: rec.signature ?? null,
    retry: Boolean(before),
  });
  await ws.save();
  return { arrangement: arr, deviceStatus: result.status, record: rec };
}

// ---------------------------------------------------------------------------
// 收集：从设备事件与命令记录摄取现场实到（幂等；跨 boot 代次）
// ---------------------------------------------------------------------------

export async function collectDevice(ws, key, client) {
  const dev = ws.device(key);
  const info = await client.device();
  Object.assign(dev, { source: info.source, role: info.role, wire: info.wire, boot: info.boot, url: client.baseUrl });

  const pages = await client.allEvents({ boot: info.boot, after: 0 });
  const added = [];
  for (const row of pages.records) {
    const uid = `${info.source}:boot${info.boot}:seq${row.seq}`;
    const { record, added: isNew } = ws.addObservation({
      uid,
      device: key,
      source: info.source,
      boot: info.boot,
      seq: row.seq,
      key: row.key,
      minute: row.minute,
      kind: row.kind,
      payload: row.payload,
      wireFormat: info.wire,
    });
    if (isNew) added.push(record);
  }
  dev.knownBoot = info.boot;
  dev.tail = info.tail ?? pages.records.length;

  // 同步设备侧命令阶段（accepted/observed + receipt 键）。
  const deviceRecords = await client.commands();
  const syncedCommands = [];
  for (const rec of deviceRecords) {
    const arr = ws.data.arrangements.find(a => a.commandId === rec.id || a.id === rec.id);
    if (arr) {
      ws.upsertArrangement({ id: arr.id, phase: rec.phase, receipt: rec.receipt ?? null, signature: rec.signature ?? arr.signature });
      syncedCommands.push({ id: rec.id, phase: rec.phase, receipt: rec.receipt });
    } else {
      syncedCommands.push({ id: rec.id, phase: rec.phase, receipt: rec.receipt, external: true });
    }
  }
  await ws.save();
  return { device: key, boot: info.boot, wire: info.wire, totalRows: pages.records.length, added, commands: syncedCommands };
}

// ---------------------------------------------------------------------------
// 接线状态
// ---------------------------------------------------------------------------

export function recomputeWireState(ws) {
  const adoptions = ws.data.legacyFacts.filter(f => f.kind === 'meter-adoption').map(f => ({ seq: f.seq, meter: f.meter, wire: f.wire, reference: f.reference }));
  const wireObservations = ws.observationsFor('meter').filter(o => o.kind === 'referenceDisconnected' || o.payload?.kind === 'refDisconnected');
  const state = deriveWireState({ adoptions, wireObservations });
  ws.data.wireState = state;
  return state;
}

// ---------------------------------------------------------------------------
// 签验收：依据台账中的真实观察 + 曲线目录 + 协议匹配规则签单
// ---------------------------------------------------------------------------

export async function signAll(ws, inputs) {
  const c = inputs.case;
  const meter = c.meters ? c.meters.M : null;
  const issued = [];

  // 1) isolated 绝对实到：记录里列出的每个 modes 档位都真正跑过，逐档签。
  for (const obs of ws.observationsFor('meter').filter(o => o.kind === 'absoluteMeasured')) {
    const p = obs.payload;
    const modes = p.modes ?? (p.mode ? { [p.mode]: p.value } : {});
    for (const [mode, value] of Object.entries(modes)) {
      const limit = c.limits?.[mode];
      if (limit === undefined) continue;
      const evaluation = evaluateAbsolute({ value, limit });
      const ticketId = `ACC-${p.tag}-${MODE_CODE[mode] ?? mode.toUpperCase()}-ISO`;
      const adoption = findAdoption(c.history ?? []);
      const ticket = ws.upsertTicket({
        ticket: ticketId,
        tag: p.tag,
        mode,
        status: evaluation.passed ? 'issued' : 'rejected',
        passed: evaluation.passed,
        basis: 'absolute',
        proofDependency: 'none',
        source: 'workflow-sign:absoluteMeasured',
        issuedAtSimMinute: obs.minute,
        evaluation,
        bindings: {
          meterId: 'M',
          meter: { id: meter?.id ?? 'M', supported: meter?.supported ?? ['shared-Z', 'isolated'], offsetRange: meter?.offsetRange ?? null },
          meterAdoption: adoption,
          deviceGeneration: { source: obs.source, boot: obs.boot, seq: obs.seq, key: obs.key },
          referenceUsed: 'isolated',
          wireRevision: p.wire ?? 'isolated',
          litInterval: { reading: [value, value], actual: [value, value], unit: 'mA', note: '脱离公共参考的绝对实到量' },
        },
        evidence: { uids: [obs.uid], keys: [obs.key], commandIds: [p.command ?? null].filter(Boolean) },
        matchChecks: null,
        sharedAnchorId: null,
        uses: [{
          kind: 'new-cabinet-acceptance', tag: p.tag, mode,
          target: `新展柜订单 installation（${p.tag}，截止 minute ${c.orders?.installation?.deadline ?? '?'}）`,
          usableNow: evaluation.passed,
        }],
        restrictions: evaluation.passed
          ? ['绝对量证据只对本记录真正跑过的标签与档位成立；不得外推到其它标签/档位']
          : [`绝对实到 ${value}mA 超过限额 ${limit}mA（含上边界），不予签收`],
      });
      issued.push(ticket);
    }
  }

  // 2) shared-Z 公共曲线 + 公共基准校准：四项匹配后扣除同一 offset。
  const calibrations = ws.observationsFor('meter').filter(o => o.kind === 'referenceMeasured');
  const curves = ws.observationsFor('meter').filter(o => o.kind === 'curve');
  for (const curve of curves) {
    const p = curve.payload;
    const mode = p.mode;
    const limit = c.limits?.[mode];
    if (limit === undefined || !Array.isArray(p.values)) continue;
    for (const cal of calibrations) {
      const cp = cal.payload;
      const claim = {
        reference: p.reference ?? 'shared-Z',
        wire: p.wire,
        tag: p.tag,
        mode,
        signedMode: mode,
        limit,
        eventMinute: curve.minute,
        windowLineage: 'public-curve-record',
        samplingWindow: p.samplingWindow ?? null,
      };
      const proof = { reference: 'shared-Z', wire: cp.wire, span: cp.span ?? null, batchWide: true };
      const match = matchSharedReference(claim, proof);
      if (!match.ok) continue;
      const evaluation = evaluateCurve({ readingInterval: p.values, offset: cp.offset, limit, meter });
      const catalogInterval = c.tags?.[p.tag]?.[mode] ?? null;
      const ticketId = `ACC-${p.tag}-${MODE_CODE[mode] ?? mode.toUpperCase()}-SZ`;
      const adoption = findAdoption(c.history ?? []);
      const restrictions = [
        `该档限额证明依赖 shared-Z 共同零点：读数区间 ${JSON.stringify(p.values)} 扣除 offset=${cp.offset} 后实际上界 ${evaluation.actualInterval?.[1]}mA 对限额 ${limit}mA`,
        '公共参考仅在实体/档位/采样时段/接线版本四项匹配时可扣除；参考线脱开或换线无采用回证后，不能对当前接线重复此扣除',
      ];
      if (evaluation.boundary === 'at-limit') restrictions.push(`校正后上界恰好等于限额 ${limit}mA（限额含上边界，判定合格但无裕量）`);
      const ticket = ws.upsertTicket({
        ticket: ticketId,
        tag: p.tag,
        mode,
        status: evaluation.passed ? 'issued' : 'rejected',
        passed: evaluation.passed,
        basis: 'shared-corrected',
        proofDependency: 'shared-Z',
        source: 'workflow-sign:curve+referenceMeasured',
        issuedAtSimMinute: Math.max(curve.minute ?? 0, cal.minute ?? 0),
        evaluation,
        matchChecks: match.checks,
        sharedAnchorId: `shared-Z:${cp.wire}:${cal.key}`,
        bindings: {
          meterId: 'M',
          meter: { id: meter?.id ?? 'M', supported: meter?.supported ?? ['shared-Z', 'isolated'], offsetRange: meter?.offsetRange ?? null },
          meterAdoption: adoption,
          deviceGeneration: { source: cal.source, boot: cal.boot, seq: cal.seq, key: cal.key },
          referenceUsed: 'shared-Z',
          wireRevision: cp.wire,
          calibrationSpan: cp.span ?? null,
          offset: cp.offset,
          litInterval: { reading: p.values, actual: evaluation.actualInterval ?? null, catalog: catalogInterval, unit: 'mA', note: '读数区间上下界含仪器偏差；actual=reading-offset' },
        },
        evidence: { uids: [curve.uid, cal.uid], keys: [curve.key, cal.key], commandIds: [p.command ?? null, cp.command ?? null].filter(Boolean) },
        uses: [{
          kind: 'repair-scope-extension', tag: p.tag, mode,
          target: `维修组订单 repair（${p.tag} 偏好 ${c.orders?.repair?.prefers ?? 'combo'}，接受 ${c.orders?.repair?.accepts ?? 'light'}）的组合档扩展`,
          usableNow: evaluation.passed,
        }],
        restrictions,
      });
      issued.push(ticket);
    }
  }

  await ws.save();
  return issued;
}

/** 把安装台的真实采用/实装/旧编号回查关联到签单。 */
export function linkInstallationFacts(ws) {
  const links = [];
  for (const obs of ws.observationsFor('mounting')) {
    const p = obs.payload ?? {};
    if (obs.kind === 'configurationAdopted') {
      const ticket = ws.data.tickets.find(t => t.tag === p.tag && t.mode === p.mode && t.status !== 'legacy-preserved');
      if (ticket) {
        ws.upsertTicket({
          ticket: ticket.ticket,
          installationLink: {
            device: 'mounting', uid: obs.uid, boot: obs.boot, seq: obs.seq, key: obs.key, minute: obs.minute,
            kind: obs.kind, payload: p, commandId: p.command ?? null,
            note: '安装台按签单采用该标签/档位配置；安装侧记录的接线戳为 payload.wire',
          },
        });
        links.push({ ticket: ticket.ticket, kind: obs.kind, key: obs.key });
      }
    } else if (obs.kind === 'fixtureAttached') {
      const ticket = ws.data.tickets.find(t => t.tag === p.tag && t.mode === p.mode && t.status !== 'legacy-preserved');
      if (ticket) {
        ws.upsertTicket({
          ticket: ticket.ticket,
          installationLink: {
            device: 'mounting', uid: obs.uid, boot: obs.boot, seq: obs.seq, key: obs.key, minute: obs.minute,
            kind: obs.kind, payload: p, commandId: p.command ?? null, installProof: p.proof ?? null,
            note: '领取方持签单实装，安装台回传真实装入证明',
          },
        });
        links.push({ ticket: ticket.ticket, kind: obs.kind, key: obs.key, installProof: p.proof });
      }
    } else if (obs.kind === 'historicInstall' && p.ticket) {
      const ticket = ws.getTicket(p.ticket);
      if (ticket) {
        ws.upsertTicket({
          ticket: p.ticket,
          mountingReadback: { kind: obs.kind, uid: obs.uid, boot: obs.boot, seq: obs.seq, key: obs.key, minute: obs.minute, payload: p },
        });
        links.push({ ticket: p.ticket, kind: obs.kind, key: obs.key });
      }
    }
  }
  return links;
}

// ---------------------------------------------------------------------------
// 状态矩阵 / 追踪 / 回查 / 恢复
// ---------------------------------------------------------------------------

export function buildProofMatrix(ws, inputs) {
  const c = inputs.case;
  const wireState = ws.data.wireState ?? recomputeWireState(ws);
  const cal = ws.observationsFor('meter').find(o => o.kind === 'referenceMeasured');
  const offset = cal?.payload?.offset ?? c.controls?.sharedProof?.offset ?? null;
  const proofWire = cal?.payload?.wire ?? c.controls?.sharedProof?.wire ?? 'wire-21';
  const meter = c.meters?.M ?? null;
  const matrix = [];
  for (const [tag, modes] of Object.entries(c.tags ?? {})) {
    for (const [mode, interval] of Object.entries(modes)) {
      const limit = c.limits?.[mode];
      if (limit === undefined) continue;
      const raw = evaluateCurve({ readingInterval: interval, offset: null, limit });
      const corrected = offset !== null
        ? evaluateCurve({ readingInterval: interval, offset, limit, meter })
        : null;
      const absolute = ws.observationsFor('meter')
        .filter(o => o.kind === 'absoluteMeasured' && o.payload?.tag === tag)
        .map(o => ({ uid: o.uid, minute: o.minute, value: o.payload.modes?.[mode] ?? o.payload.value, wire: o.payload.wire }))
        .find(a => typeof a.value === 'number') ?? null;
      const ticket = ws.data.tickets.find(t => t.tag === tag && t.mode === mode && t.passed) ?? null;
      let proven = false;
      let basis = 'unproven';
      if (ticket) { proven = true; basis = ticket.basis; }
      else if (absolute && evaluateAbsolute({ value: absolute.value, limit }).passed) { proven = true; basis = 'absolute'; }
      else if (corrected?.passed && wireState.sharedCoverage !== 'lost') { basis = 'shared-corrected-available'; }
      else if (raw.passed) { basis = 'raw-within-limit'; }
      matrix.push({
        tag, mode, limit,
        readingInterval: interval,
        raw: { upper: raw.upper, margin: raw.margin, passed: raw.passed, boundary: raw.boundary },
        sharedCorrected: corrected ? {
          offset, proofWire, actualInterval: corrected.actualInterval, upper: corrected.upper,
          margin: corrected.margin, passed: corrected.passed, boundary: corrected.boundary,
        } : null,
        absolute: absolute ? { ...absolute, verdict: evaluateAbsolute({ value: absolute.value, limit }) } : null,
        ticket: ticket?.ticket ?? null,
        proven,
        basis,
        dependsOnSharedZero: basis === 'shared-corrected' || basis === 'shared-corrected-available' || (ticket?.proofDependency === 'shared-Z'),
      });
    }
  }
  return matrix;
}

export function buildStatusModel(ws, inputs) {
  const wireState = recomputeWireState(ws);
  const matrix = buildProofMatrix(ws, inputs);
  const slotPlan = planSlots({
    slots: inputs.case.slots ?? [],
    arrangements: ws.data.arrangements.filter(a => a.device === 'meter'),
    observations: ws.observationsFor('meter'),
  });
  const decisions = decisionSummary({ tickets: ws.data.tickets, wireState, orders: inputs.case.orders, slotPlan });
  const trace = buildSharedTrace({ tickets: ws.data.tickets, observations: ws.data.observations, wireState });
  const openArrangements = ws.data.arrangements.filter(a => a.phase !== 'observed');
  const unresolved = [];
  if (wireState.sharedCoverage === 'lost') {
    unresolved.push(`公共参考覆盖已失去：${wireState.lastAdoptedReference?.wire} 在 minute ${wireState.disconnectAtMinute} 脱开为 ${wireState.currentWireRevision}，新接线无采用/校准回证；新的 shared-Z 扣除与组合档扩展必须重新试测`);
  }
  for (const a of openArrangements) {
    unresolved.push(`安排 ${a.id}（${a.device}/${a.verb} ${a.subject}）当前阶段=${a.phase ?? 'unknown'}${a.receipt ? `，回证=${a.receipt}` : '，尚无现场回证'}`);
  }
  for (const t of ws.data.tickets.filter(t => t.passed && t.proofDependency === 'shared-Z')) {
    if (t.evaluation?.boundary === 'at-limit') unresolved.push(`签单 ${t.ticket}（${t.tag}/${t.mode}）校正后上界恰为限额，零裕量且依赖共同零点`);
  }
  return {
    generatedAt: new Date().toISOString(),
    inputsDir: inputs.inputsDir,
    caseControls: inputs.case.controls ?? null,
    devices: ws.data.devices,
    timeline: [...ws.data.observations].sort((a, b) => (a.minute ?? 0) - (b.minute ?? 0) || (a.boot - b.boot) || a.seq - b.seq)
      .map(o => ({ minute: o.minute, device: o.device, boot: o.boot, seq: o.seq, key: o.key, kind: o.kind, uid: o.uid })),
    wireState,
    proofMatrix: matrix,
    tickets: ws.data.tickets,
    decisions,
    slotPlan,
    trace,
    unresolved,
    consumer: ws.data.consumer ?? inputs.consumer,
  };
}

export async function installCheck(ws, mountingClient, ticketId) {
  const ticket = ws.getTicket(ticketId);
  if (!ticket) throw new Error(`台账中没有验收编号 ${ticketId}（先运行 init/sign 导入旧票或签发新票）`);
  const info = await mountingClient.device();
  const pages = await mountingClient.allEvents({ boot: info.boot, after: 0 });
  const record = pages.records.map(r => ({ ...r, uid: `${info.source}:boot${info.boot}:seq${r.seq}`, device: 'mounting', source: info.source }))
    .find(r => r.payload?.ticket === ticketId) ?? null;
  const commands = await mountingClient.commands();
  const wireState = recomputeWireState(ws);
  const result = assessLegacyAttach({
    ticket,
    mountingRecord: record,
    wireState,
    consumer: ws.data.consumer ?? null,
  });
  result.liveDevice = { source: info.source, role: info.role, boot: info.boot, wire: info.wire, url: mountingClient.baseUrl };
  result.mountingCommands = commands.map(c => ({ id: c.id, verb: c.verb, subject: c.subject, phase: c.phase, receipt: c.receipt }));
  ws.addCheck({ name: 'install-check', scope: ticketId, result });
  await ws.save();
  return result;
}

/**
 * 断线重连后定位一个请求走到的物理动作：
 * 设备命令记录（持久化，重启不丢）+ receipt 键 + 当前/历史事件行。
 */
export async function recoverRequest(ws, deviceKey, commandId, client) {
  const info = await client.device();
  const commands = await client.commands();
  const rec = commands.find(c => c.id === commandId) ?? null;
  const currentPages = await client.allEvents({ boot: info.boot, after: 0 });
  const currentRows = currentPages.records.map(r => ({ ...r, uid: `${info.source}:boot${info.boot}:seq${r.seq}` }));
  const cachedRows = ws.observationsFor(deviceKey).filter(o => o.payload?.command === commandId || (rec?.receipt && o.key === rec.receipt));

  let physicalAction = null;
  if (rec?.receipt) {
    physicalAction = currentRows.find(r => r.key === rec.receipt)
      ?? cachedRows.find(o => o.key === rec.receipt)
      ?? cachedRows[0]
      ?? null;
  } else {
    physicalAction = cachedRows.find(o => o.payload?.command === commandId) ?? null;
  }

  let reached;
  if (!rec) reached = 'not-found-on-device';
  else if (rec.phase === 'observed' && rec.receipt) reached = 'observed-physical-action';
  else if (rec.phase === 'accepted') reached = 'accepted-only';
  else reached = rec.phase;

  const result = {
    requestId: commandId,
    device: deviceKey,
    liveDevice: { source: info.source, role: info.role, boot: info.boot, wire: info.wire, url: client.baseUrl },
    commandRecord: rec ? { id: rec.id, verb: rec.verb, subject: rec.subject, phase: rec.phase, receipt: rec.receipt } : null,
    reached,
    physicalAction: physicalAction ? {
      uid: physicalAction.uid ?? null,
      boot: physicalAction.boot ?? info.boot,
      seq: physicalAction.seq,
      key: physicalAction.key,
      minute: physicalAction.minute,
      kind: physicalAction.kind,
      payload: physicalAction.payload,
    } : null,
    localArrangement: ws.getArrangement(commandId) ? {
      id: commandId, phase: ws.getArrangement(commandId).phase, receipt: ws.getArrangement(commandId).receipt, purpose: ws.getArrangement(commandId).purpose,
    } : null,
    interpretation: interpretRecovery(reached, physicalAction),
    reconnectNote: '命令记录与回证绑定在设备状态文件中持久化；进程结束/重启后仍可查询。事件日志按 boot 代次重写，旧代物理行以工作台此前摄取的台账证据为准。',
  };
  ws.addCheck({ name: 'recover', scope: commandId, result });
  await ws.save();
  return result;
}

function interpretRecovery(reached, action) {
  switch (reached) {
    case 'observed-physical-action':
      return `请求已被接受且面板回证 ${action?.key ?? ''} 已到达：物理动作是 ${action?.kind ?? '?'}（minute ${action?.minute ?? '?'}，seq ${action?.seq ?? '?'}），可据此继续签收/核对`;
    case 'accepted-only':
      return '请求停在 accepted：设备已接受安排，但对应的现场报告/物理动作尚未上报（可能断线发生在回证前）。请求号幂等，重连后可原样重试或等待面板回证，无需新建请求';
    case 'not-found-on-device':
      return '设备当前命令记录中没有该请求号：确认设备地址/代次是否正确，或该请求是否提交到了另一台设备';
    default:
      return `请求阶段为 ${reached}`;
  }
}

export { BootGenerationError };
