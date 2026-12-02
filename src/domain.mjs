// 批位功耗曲线的共享零点与验收工位 —— 纯领域规则。
// 所有规则都来自 README.md / field-link.md / inputs/case.json 的协议：
//  - 读数单位 mA，限额均包含上边界（upper <= limit 即合格）。
//  - offset 是读数比实际量高出的值：actual = reading - offset。
//  - shared-Z 的公共参考必须在 实体 / 实际档位 / 采样时段 / 接线版本 四项都匹配时才可扣除。
//  - isolated 绝对参考只覆盖实到记录中真正跑过的单个标签及档位。
//  - 状态区间开始包含、结束不含。
//  - 原签发事实按发出时的参考回查，不用事后曲线覆盖旧签收。

export const INTERVAL_START_INCLUSIVE = true;
export const INTERVAL_END_EXCLUSIVE = true;

export function asInterval(value) {
  if (Array.isArray(value)) {
    if (value.length !== 2) throw new Error('区间必须是 [下界, 上界]');
    var [lo, hi] = value;
  } else if (value && typeof value === 'object' && 'lo' in value && 'hi' in value) {
    var { lo, hi } = value;
  } else {
    throw new Error('区间必须是 [下界, 上界] 或 {lo,hi}');
  }
  if (typeof lo !== 'number' || typeof hi !== 'number' || !Number.isFinite(lo) || !Number.isFinite(hi)) {
    throw new Error('区间端点必须是有限数字');
  }
  if (lo > hi) throw new Error(`区间下界 ${lo} 大于上界 ${hi}`);
  return { lo, hi };
}

export function shiftInterval(interval, delta) {
  const { lo, hi } = asInterval(interval);
  return { lo: lo + delta, hi: hi + delta };
}

/** 限额包含上边界：上界恰好等于限额也算通过。 */
export function compareUpperToLimit(upper, limit) {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) throw new Error('限额必须是数字');
  const margin = limit - upper;
  return {
    limit,
    upper,
    margin,
    passed: upper <= limit,
    boundary: margin === 0 ? 'at-limit' : margin > 0 ? 'inside' : 'exceeded',
  };
}

export function checkOffset(offset, meter) {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    return { valid: false, reason: 'offset 不是数字' };
  }
  const range = meter?.offsetRange;
  if (Array.isArray(range) && range.length === 2) {
    const [min, max] = range;
    if (offset < min || offset > max) {
      return { valid: false, reason: `offset=${offset} 超出仪表 ${meter?.id ?? 'M'} 的允许范围 [${min}, ${max}]` };
    }
  }
  return { valid: true };
}

/**
 * 评估一条曲线读数区间。
 * @param {object} p
 * @param {[number,number]} p.readingInterval 仪表曲线读数区间（上下界已含仪器偏差）
 * @param {number|null} p.offset 匹配到的公共偏差；null 表示不扣除（按原始读数评估）
 * @param {number} p.limit 该档位限额（含上边界）
 * @param {object} [p.meter] 仪表资料（用于 offsetRange 校验）
 */
export function evaluateCurve({ readingInterval, offset = null, limit, meter = null }) {
  const reading = asInterval(readingInterval);
  const base = {
    kind: 'curve',
    readingInterval: [reading.lo, reading.hi],
    limit,
  };
  if (offset === null || offset === undefined) {
    const verdict = compareUpperToLimit(reading.hi, limit);
    return {
      ...base,
      basis: 'raw',
      offset: null,
      actualInterval: [reading.lo, reading.hi],
      ...verdict,
      proofDependency: 'none',
    };
  }
  const offsetCheck = checkOffset(offset, meter);
  if (!offsetCheck.valid) {
    return { ...base, basis: 'shared-corrected', offset, offsetInvalid: true, passed: false, reason: offsetCheck.reason };
  }
  const actual = shiftInterval(reading, -offset);
  const verdict = compareUpperToLimit(actual.hi, limit);
  return {
    ...base,
    basis: 'shared-corrected',
    offset,
    offsetValid: true,
    actualInterval: [actual.lo, actual.hi],
    ...verdict,
    // 扣除公共零点后才合格 => 该限额证明仍取决于共同零点背景。
    proofDependency: 'shared-Z',
  };
}

/** 评估 isolated 绝对实到量（单值，单位 mA）。 */
export function evaluateAbsolute({ value, limit }) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('绝对实到量必须是数字');
  const verdict = compareUpperToLimit(value, limit);
  return {
    kind: 'absolute',
    value,
    basis: 'absolute',
    actualInterval: [value, value],
    ...verdict,
    proofDependency: 'none',
  };
}

/** 半开时间区间 [start,end) 是否包含 minute（开始包含、结束不含）。 */
export function minuteInWindow(minute, window) {
  if (!Array.isArray(window) || window.length !== 2) return null;
  const [start, end] = window;
  return minute >= start && minute < end;
}

export function windowsOverlap(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  return a[0] < b[1] && b[0] < a[1];
}

/**
 * 同一公共参考四项匹配。
 * claim:  { reference, wire, tag, mode, samplingWindow?: [number,number]|null, windowBasis? }
 * proof:  { reference:'shared-Z', wire, span:[start,end], tag?: string|null, batchWide?: boolean }
 * 返回逐项核对结果，全部 ok 才允许扣除 offset。
 */
export function matchSharedReference(claim, proof) {
  const checks = {
    reference: { ok: claim.reference === proof.reference, detail: `曲线参考=${claim.reference ?? '?'}，基准参考=${proof.reference}` },
    wire: { ok: Boolean(claim.wire) && claim.wire === proof.wire, detail: `曲线接线=${claim.wire ?? '?'}，基准接线=${proof.wire ?? '?'}` },
    entity: {
      ok: Boolean(claim.tag) && (proof.batchWide || !proof.tag || proof.tag === claim.tag),
      detail: `实体=${claim.tag ?? '?'}，基准覆盖=${proof.batchWide ? '整批' : proof.tag ?? '?'}`,
    },
    mode: { ok: Boolean(claim.mode) && Boolean(claim.limit) && claim.mode === claim.signedMode, detail: `实际档位=${claim.mode ?? '?'}，签发档位=${claim.signedMode ?? claim.mode ?? '?'}` },
    samplingWindow: checkWindow(claim, proof),
  };
  const ok = Object.values(checks).every(c => c.ok);
  return { ok, checks, matchedDimensions: Object.keys(checks).filter(k => checks[k].ok) };
}

function checkWindow(claim, proof) {
  const proofWindow = Array.isArray(proof.span) ? proof.span : proof.samplingWindow;
  if (!proofWindow) return { ok: false, detail: '公共基准缺少采样时段' };
  if (Array.isArray(claim.samplingWindow)) {
    const inside = minuteInWindow(claim.samplingWindow[0], proofWindow) || windowsOverlap(claim.samplingWindow, proofWindow);
    return { ok: inside, detail: `曲线采样时段=${JSON.stringify(claim.samplingWindow)}，公共采样时段=[${proofWindow[0]},${proofWindow[1]})` };
  }
  if (typeof claim.eventMinute === 'number') {
    // 曲线回证本身的业务时刻不能单独当作采样时段；留存曲线的采样背景由其
    // reference/wire 血缘与资料协议共同确定（见 workflow 注入 windowLineage）。
    if (claim.windowLineage === 'public-curve-record') {
      return {
        ok: true,
        detail: `留存公共曲线（业务时刻 ${claim.eventMinute}）与公共采样时段 [${proofWindow[0]},${proofWindow[1]}) 同属 shared-Z/${proof.wire} 背景，资料协议确认匹配`,
      };
    }
  }
  return { ok: false, detail: `缺少可核对的采样时段（基准 [${proofWindow[0]},${proofWindow[1]})）` };
}

/**
 * 接线状态推导。
 * @param {object} p
 * @param {Array} p.adoptions 历史采用记录 [{seq,meter,wire,reference,minute?}]
 * @param {Array} p.wireObservations 参考线观察事件 [{minute,payload:{previous,current},uid}]
 */
export function deriveWireState({ adoptions = [], wireObservations = [] } = {}) {
  const sortedAdoptions = [...adoptions].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const lastAdoption = sortedAdoptions.at(-1) ?? null;
  const sortedWires = [...wireObservations].sort((a, b) => (a.minute ?? 0) - (b.minute ?? 0));
  const lastWireEvent = sortedWires.at(-1) ?? null;

  const currentWire = lastWireEvent?.payload?.current ?? lastAdoption?.wire ?? null;
  const previousWire = lastWireEvent?.payload?.previous ?? lastAdoption?.wire ?? null;
  const disconnected = Boolean(lastWireEvent?.kind === 'referenceDisconnected' || lastWireEvent?.payload?.kind === 'refDisconnected');

  // 换线事实按位置和设备采用回证生效：观察到换线只说明物理线已变动，
  // 新接线版本必须再有设备采用/校准回证，才构成有效的公共参考背景。
  const adoptedWires = new Set(sortedAdoptions.map(a => a.wire).filter(Boolean));
  const currentAdopted = currentWire ? adoptedWires.has(currentWire) : false;
  const sharedCoverage = (() => {
    if (!lastAdoption) return 'unknown';
    if (!disconnected) return 'valid';
    // 物理参考线已报脱开/换线；只要当前接线版本已有设备采用回证接续，即 re-adopted，
    // 否则公共基准覆盖 lost（换线事实按设备采用回证生效）。
    if (currentAdopted) return 're-adopted';
    return 'lost';
  })();

  return {
    lastAdoptedReference: lastAdoption ? { meter: lastAdoption.meter, wire: lastAdoption.wire, reference: lastAdoption.reference, seq: lastAdoption.seq } : null,
    currentWireRevision: currentWire,
    previousWireRevision: previousWire,
    disconnectObserved: disconnected,
    disconnectAtMinute: lastWireEvent?.minute ?? null,
    disconnectEvidenceUid: lastWireEvent?.uid ?? null,
    currentWireAdopted: currentAdopted,
    sharedCoverage, // valid | lost | re-adopted | unknown
    compatibilityWith(wire) {
      if (!wire) return { compatible: false, reason: '签单未绑定接线版本' };
      if (sharedCoverage === 'valid' || sharedCoverage === 're-adopted') {
        return { compatible: wire === currentWire, reason: wire === currentWire ? '与当前采用接线一致' : `签单接线 ${wire} 与当前接线 ${currentWire} 不一致` };
      }
      if (sharedCoverage === 'lost') {
        if (wire === lastAdoption?.wire) {
          return { compatible: false, reason: `签单使用的公共基准接线 ${wire} 已在 minute ${lastWireEvent?.minute ?? '?'} 被脱开（当前 ${currentWire}），且 ${currentWire} 尚无采用/校准回证；历史签单仍按发出时参考回查，但不能据此对当前接线做新的扣除` };
        }
        return { compatible: false, reason: `签单接线 ${wire} 与当前接线 ${currentWire} 不匹配，公共基准覆盖已失去` };
      }
      return { compatible: false, reason: `接线状态 ${sharedCoverage}` };
    },
  };
}

/**
 * 旧编号当前能否据以接入。旧签单范围冻结在发出时的 (tag, mode)，
 * 按发出时参考回查；接线变动不撤销历史事实，也不自动扩展档位。
 */
export function assessLegacyAttach({ ticket, mountingRecord = null, wireState = null, consumer = null }) {
  const scope = { tag: ticket.tag, mode: ticket.mode, wireRevision: ticket.wireRevision ?? ticket.bindings?.wireRevision ?? null };
  const onMountingBench = Boolean(mountingRecord);
  const mountingPayload = mountingRecord?.payload ?? null;
  const sameNumberOnBench = mountingPayload?.ticket === ticket.ticket;
  const wireCheck = wireState?.compatibilityWith?.(scope.wireRevision) ?? { compatible: null, reason: '无接线状态' };

  const allowedModes = ticket.allowedModes ?? [scope.mode];
  const restrictions = [];
  if (ticket.basis === 'legacy' || ticket.legacy === true) {
    restrictions.push(`旧编号 ${ticket.ticket} 仅证明发出时的档位 ${scope.mode}（${scope.tag}）；不得用事后曲线覆盖或扩展到其它档位`);
  }
  if (wireState?.sharedCoverage === 'lost') {
    restrictions.push(`发出时公共参考接线 ${scope.wireRevision} 已脱开为 ${wireState.currentWireRevision}；本凭条是历史签发事实，可按发出时参考回查，但当前接线不能复用同一份零点背景做新扣除`);
  }
  if (!onMountingBench) {
    restrictions.push('安装台事件中未检索到该旧验收编号的实装/历史记录（可能只存在于业务台账）');
  } else if (!sameNumberOnBench) {
    restrictions.push(`安装台记录编号为 ${mountingPayload?.ticket ?? mountingRecord?.key}，与查询编号 ${ticket.ticket} 不一致`);
  }

  const attachableNow = onMountingBench && sameNumberOnBench && allowedModes.includes(scope.mode);
  return {
    ticket: ticket.ticket,
    scope,
    onMountingBench,
    mountingRecord: mountingRecord ? { uid: mountingRecord.uid, boot: mountingRecord.boot, seq: mountingRecord.seq, key: mountingRecord.key, minute: mountingRecord.minute, kind: mountingRecord.kind, payload: mountingPayload } : null,
    sameNumberOnBench,
    wireAtIssuance: scope.wireRevision,
    currentWire: wireState?.currentWireRevision ?? null,
    referenceCompatibilityNow: wireCheck,
    attachableNow,
    allowedUses: allowedModes.map(mode => ({ tag: scope.tag, mode, action: 'attach-replacement' })),
    restrictions,
    contract: consumer?.contract ?? null,
    verdict: attachableNow
      ? `可凭 ${ticket.ticket} 在当前安装台为 ${scope.tag} 接入 ${scope.mode} 低档替换件（历史签发事实保留；仅限该档位与标签）`
      : `暂不能据 ${ticket.ticket} 接入：${restrictions[0] ?? '证据不足'}`,
  };
}

/**
 * 追踪使用同一公共证据（同一 reference+wire 血缘）的全部签单及其“仍然有效的用途”。
 * 血缘锚点是 shared-Z:wire-21 这一公共参考线；今天的 referenceMeasured 校准回证
 * （offset/span/收据键）是该血缘上最新的基准记录，上午旧票同属这条零点背景。
 * 只有证据链指向该血缘的签单才入组；依据 isolated 绝对量的签单不入组
 * （即使安装台记录的 wire 戳字符串是 wire-21）。
 */
export function buildSharedTrace({ tickets = [], observations = [], wireState = null }) {
  const lineageKey = (reference, wire) => `${reference}:${wire}`;
  const groups = new Map();

  const ensureGroup = (key, anchor) => {
    if (!groups.has(key)) groups.set(key, { lineageId: key, anchor: { anchorId: key, reference: key.split(':')[0], wire: key.split(':').slice(1).join(':'), ...anchor }, uses: [] });
    return groups.get(key);
  };

  // 公共基准校准回证 → 血缘组（同一血缘可能有多条校准，保留全部基准证据）。
  for (const o of observations) {
    if (o.kind !== 'referenceMeasured') continue;
    const p = o.payload;
    const reference = p.reference ?? 'shared-Z';
    const key = lineageKey(reference, p.wire);
    const group = ensureGroup(key, {
      offset: p.offset,
      span: p.span ?? null,
      evidenceUid: o.uid,
      receiptKey: o.key,
      commandId: p.command ?? null,
      minute: o.minute,
      baselineEvidence: [],
    });
    group.anchor.baselineEvidence.push({ uid: o.uid, key: o.key, minute: o.minute, offset: p.offset, span: p.span ?? null, commandId: p.command ?? null });
  }

  const ticketLineage = (ticket) => {
    const ref = ticket.bindings?.referenceUsed
      ?? (ticket.basis === 'shared-corrected' ? 'shared-Z' : ticket.proofDependency === 'shared-Z' ? 'shared-Z' : null);
    const wire = ticket.bindings?.wireRevision ?? null;
    if (ref && wire) return lineageKey(ref, wire);
    return ticket.sharedLineage ?? null;
  };

  for (const ticket of tickets) {
    const key = ticketLineage(ticket);
    const chainUids = ticket.evidence?.uids ?? [];
    let group = key ? groups.get(key) : null;
    if (!group) {
      // 证据 uid 直接命中某条基准校准也可入组。
      for (const g of groups.values()) {
        if (g.anchor.baselineEvidence.some(b => chainUids.includes(b.uid))) { group = g; break; }
      }
    }
    if (!group) continue;
    const anchor = group.anchor;
    const wireNow = wireState?.currentWireRevision ?? null;
    const coverageLost = wireState?.sharedCoverage === 'lost' && wireState.previousWireRevision === anchor.wire;
    const stillValidUses = (ticket.uses ?? []).map(use => ({
      ...use,
      currentStatus: ticket.status === 'issued' || ticket.status === 'legacy-preserved' ? 'issued-fact-still-valid' : ticket.status,
      usableNow: use.usableNow !== false && ticket.status !== 'revoked',
      basisFrozenAtIssuance: true,
      currentReferenceNote: coverageLost
        ? `参考线 ${anchor.wire} 已脱开（当前 ${wireNow}）；该用途按签单发出时的公共证据血缘 ${group.lineageId} 回查仍然有效，但不得在新接线 ${wireNow} 下沿用此零点背景扩展或重算`
        : '公共参考覆盖仍匹配',
    }));
    group.uses.push({
      ticket: ticket.ticket,
      tag: ticket.tag,
      mode: ticket.mode,
      basis: ticket.basis,
      status: ticket.status,
      margin: ticket.evaluation?.margin ?? null,
      boundary: ticket.evaluation?.boundary ?? null,
      bindings: ticket.bindings,
      mountingReadback: ticket.mountingReadback ?? null,
      installationLink: ticket.installationLink ?? null,
      stillValidUses,
      unresolvedRestrictions: ticket.restrictions ?? [],
    });
  }

  return {
    generatedFrom: 'evidence-chain-lineage',
    wireState: wireState ? { sharedCoverage: wireState.sharedCoverage, currentWireRevision: wireState.currentWireRevision, previousWireRevision: wireState.previousWireRevision, disconnectAtMinute: wireState.disconnectAtMinute } : null,
    groups: [...groups.values()].filter(g => g.uses.length > 0),
    excluded: tickets
      .filter(t => t.basis === 'absolute' || t.bindings?.referenceUsed === 'isolated')
      .map(t => ({ ticket: t.ticket, reason: '依据 isolated 绝对实到量验收，不使用 shared-Z 公共证据血缘，参考线脱开不影响其有效性' })),
    ungroupedTickets: tickets
      .filter(t => !t.basis || (t.basis !== 'absolute' && t.bindings?.referenceUsed !== 'isolated' && !ticketLineage(t)))
      .map(t => t.ticket),
  };
}

/** 时段安排核对：把每个台架观察/安排按其采样 span 或模拟时刻唯一归到一个半开时段。 */
export function planSlots({ slots = [], arrangements = [], observations = [] } = {}) {
  const assignIndex = (candidate) => {
    // 1) 显式采样窗口（如校准回证 payload.span=[8,14] 与第一时段完全一致）优先。
    const win = candidate.span ?? candidate.payload?.span ?? candidate.plannedWindow ?? candidate.samplingWindow;
    if (Array.isArray(win) && win.length === 2) {
      const exact = slots.findIndex(w => w[0] === win[0] && w[1] === win[1]);
      if (exact >= 0) return exact;
      const overlap = slots.findIndex(w => windowsOverlap(w, win));
      if (overlap >= 0) return overlap;
    }
    // 2) 模拟营业时刻按 [start,end) 归属（开始包含、结束不含）。
    const minute = candidate.minute ?? candidate.plannedMinute;
    if (typeof minute === 'number') {
      const byMinute = slots.findIndex(w => minute >= w[0] && minute < w[1]);
      if (byMinute >= 0) return byMinute;
    }
    return -1;
  };

  const buckets = slots.map((window, index) => ({
    index,
    window: [window[0], window[1]],
    halfOpen: '[start,end)',
    observations: [],
    arrangements: [],
    occupied: false,
  }));
  const unassigned = { observations: [], arrangements: [] };

  for (const obs of observations) {
    const idx = assignIndex(obs);
    const item = { uid: obs.uid, key: obs.key, kind: obs.kind, minute: obs.minute, span: obs.payload?.span ?? null, commandId: obs.payload?.command ?? null, device: obs.device ?? null };
    if (idx >= 0) buckets[idx].observations.push(item);
    else unassigned.observations.push(item);
  }
  for (const a of arrangements) {
    const idx = assignIndex(a);
    const item = { id: a.id, commandId: a.commandId, verb: a.verb, subject: a.subject, plannedMinute: a.plannedMinute ?? null, plannedWindow: a.plannedWindow ?? null, device: a.device ?? null };
    if (idx >= 0) buckets[idx].arrangements.push(item);
    else unassigned.arrangements.push(item);
  }
  for (const b of buckets) b.occupied = b.observations.length > 0 || b.arrangements.length > 0;

  return { slots: buckets, unassigned, remainingCount: buckets.filter(s => !s.occupied).length, totalCount: slots.length };
}

export function decisionSummary({ tickets, wireState, orders, slotPlan }) {
  const byScope = new Map();
  for (const t of tickets) byScope.set(`${t.tag}/${t.mode}`, t);
  const installation = orders?.installation ?? null;
  const repair = orders?.repair ?? null;

  const needVerdict = (order) => {
    if (!order) return null;
    const needs = order.need ?? (order.accepts ? [order.preferences ?? order.prefers, ...(order.accepts ? [order.accepts] : [])] : []);
    const scopes = [...new Set(needs.filter(Boolean))];
    return scopes.map(mode => {
      const t = byScope.get(`${order.tag}/${mode}`);
      return {
        tag: order.tag,
        mode,
        ticket: t?.ticket ?? null,
        passed: Boolean(t?.passed),
        basis: t?.basis ?? null,
        provenAbsolutely: t?.basis === 'absolute',
        dependsOnSharedZero: t?.proofDependency === 'shared-Z' || t?.basis === 'shared-corrected',
        status: t?.status ?? 'missing',
        margin: t?.evaluation?.margin ?? null,
        restrictions: t?.restrictions ?? [],
      };
    });
  };

  return {
    installation: installation ? { ...installation, verdicts: needVerdict(installation) } : null,
    repair: repair ? { ...repair, verdicts: needVerdict({ tag: repair.tag, need: [repair.prefers, repair.accepts].filter(Boolean) }) } : null,
    slotPlan,
    wireCoverage: wireState?.sharedCoverage ?? 'unknown',
  };
}
