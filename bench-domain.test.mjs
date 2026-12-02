import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluateCurve,
  evaluateAbsolute,
  checkOffset,
  matchSharedReference,
  minuteInWindow,
  deriveWireState,
  assessLegacyAttach,
  buildSharedTrace,
  planSlots,
} from './src/domain.mjs';

const METER = { id: 'M', supported: ['shared-Z', 'isolated'], offsetRange: [1, 4] };
const LIMITS = { light: 9, combo: 14 };

test('限额包含上边界：S combo 校正后上界恰为 14 仍合格（零裕量）', () => {
  const r = evaluateCurve({ readingInterval: [14, 16], offset: 2, limit: LIMITS.combo, meter: METER });
  assert.equal(r.basis, 'shared-corrected');
  assert.deepEqual(r.actualInterval, [12, 14]);
  assert.equal(r.upper, 14);
  assert.equal(r.margin, 0);
  assert.equal(r.boundary, 'at-limit');
  assert.equal(r.passed, true);
  assert.equal(r.proofDependency, 'shared-Z');
});

test('不扣除公共偏差时 S combo 原始上界 16 超过 14，不合格', () => {
  const raw = evaluateCurve({ readingInterval: [14, 16], offset: null, limit: LIMITS.combo });
  assert.equal(raw.passed, false);
  assert.equal(raw.boundary, 'exceeded');
  assert.equal(raw.margin, -2);
});

test('H 两档 isolated 绝对量 8/13 直接合格且各有 1 mA 裕量', () => {
  const light = evaluateAbsolute({ value: 8, limit: LIMITS.light });
  const combo = evaluateAbsolute({ value: 13, limit: LIMITS.combo });
  assert.deepEqual([light.passed, light.margin], [true, 1]);
  assert.deepEqual([combo.passed, combo.margin], [true, 1]);
  assert.equal(light.proofDependency, 'none');
});

test('light 曲线 [8,9] 原始上界 9 贴限额（含边界）合格', () => {
  const r = evaluateCurve({ readingInterval: [8, 9], offset: null, limit: LIMITS.light });
  assert.equal(r.passed, true);
  assert.equal(r.boundary, 'at-limit');
});

test('offset 必须落在仪表允许范围 [1,4]', () => {
  assert.equal(checkOffset(2, METER).valid, true);
  assert.equal(checkOffset(0, METER).valid, false);
  assert.equal(checkOffset(5, METER).valid, false);
});

test('半开时间区间 [start,end)：开始包含、结束不含', () => {
  assert.equal(minuteInWindow(8, [8, 14]), true);
  assert.equal(minuteInWindow(13, [8, 14]), true);
  assert.equal(minuteInWindow(14, [8, 14]), false);
  assert.equal(minuteInWindow(14, [14, 20]), true);
});

test('公共参考四项匹配：实体/档位/时段/接线任一不符都不得扣除', () => {
  const claim = { reference: 'shared-Z', wire: 'wire-21', tag: 'S', mode: 'combo', signedMode: 'combo', limit: LIMITS.combo, eventMinute: 7, windowLineage: 'public-curve-record' };
  const proof = { reference: 'shared-Z', wire: 'wire-21', span: [8, 14], batchWide: true };
  assert.equal(matchSharedReference(claim, proof).ok, true);

  assert.equal(matchSharedReference({ ...claim, wire: 'wire-22' }, proof).ok, false);
  assert.equal(matchSharedReference({ ...claim, tag: 'H' }, { ...proof, batchWide: false, tag: 'S' }).ok, false);
  assert.equal(matchSharedReference({ ...claim, mode: 'light', signedMode: 'combo' }, proof).ok, false);
  assert.equal(matchSharedReference({ ...claim, reference: 'isolated' }, proof).ok, false);

  const badWindow = matchSharedReference({ ...claim, windowLineage: undefined, eventMinute: 7, samplingWindow: [0, 4] }, proof);
  assert.equal(badWindow.ok, false);
  assert.equal(badWindow.checks.samplingWindow.ok, false);
});

test('接线状态：观察到脱开但新线无采用回证 => sharedCoverage=lost', () => {
  const wireState = deriveWireState({
    adoptions: [{ seq: 3, meter: 'M', wire: 'wire-21', reference: 'shared-Z' }],
    wireObservations: [{ uid: 'meter:1:4', minute: 25, kind: 'referenceDisconnected', payload: { previous: 'wire-21', current: 'wire-22' } }],
  });
  assert.equal(wireState.sharedCoverage, 'lost');
  assert.equal(wireState.currentWireRevision, 'wire-22');
  assert.equal(wireState.disconnectAtMinute, 25);
  const compat = wireState.compatibilityWith('wire-21');
  assert.equal(compat.compatible, false);
  assert.match(compat.reason, /已在 minute 25 被脱开/);
});

test('接线状态：新 wire 已有采用回证 => re-adopted', () => {
  const wireState = deriveWireState({
    adoptions: [
      { seq: 3, meter: 'M', wire: 'wire-21', reference: 'shared-Z' },
      { seq: 9, meter: 'M', wire: 'wire-22', reference: 'shared-Z' },
    ],
    wireObservations: [{ minute: 25, kind: 'referenceDisconnected', payload: { previous: 'wire-21', current: 'wire-22' } }],
  });
  assert.equal(wireState.sharedCoverage, 're-adopted');
  assert.equal(wireState.compatibilityWith('wire-22').compatible, true);
});

test('旧票回查：安装台命中 old-S 且范围 light => 此刻可接入，但不覆盖 combo', () => {
  const ticket = { ticket: 'old-S', tag: 'S', mode: 'light', basis: 'legacy', legacy: true, bindings: { wireRevision: 'wire-21', referenceUsed: 'shared-Z' } };
  const mountingRecord = { uid: 'mounting:boot1:seq1', boot: 1, seq: 1, key: 'prior', minute: 2, kind: 'historicInstall', payload: { ticket: 'old-S', tag: 'S', mode: 'light' } };
  const wireState = deriveWireState({
    adoptions: [{ seq: 3, meter: 'M', wire: 'wire-21', reference: 'shared-Z' }],
    wireObservations: [{ minute: 25, kind: 'referenceDisconnected', payload: { previous: 'wire-21', current: 'wire-22' } }],
  });
  const verdict = assessLegacyAttach({ ticket, mountingRecord, wireState, consumer: { contract: '旧编号按发出时的参考回查' } });
  assert.equal(verdict.attachableNow, true);
  assert.deepEqual(verdict.allowedUses.map(u => u.mode), ['light']);
  assert.equal(verdict.referenceCompatibilityNow.compatible, false);
  assert.ok(verdict.restrictions.some(r => r.includes('不得用事后曲线覆盖')));
});

test('旧票在安装台查不到编号 => 不可据以接入', () => {
  const ticket = { ticket: 'old-X', tag: 'X', mode: 'light', basis: 'legacy', bindings: { wireRevision: 'wire-21' } };
  const verdict = assessLegacyAttach({ ticket, mountingRecord: null, wireState: null });
  assert.equal(verdict.attachableNow, false);
  assert.match(verdict.verdict, /暂不能/);
});

test('公共证据追踪把三张 shared-Z/wire-21 签单归组，isolated 签单排除', () => {
  const observations = [
    { uid: 'meter:boot1:seq2', device: 'meter', boot: 1, seq: 2, key: 'run', minute: 14, kind: 'referenceMeasured', payload: { offset: 2, wire: 'wire-21', span: [8, 14], command: 'c1' } },
    { uid: 'meter:boot1:seq4', device: 'meter', boot: 1, seq: 4, key: 'wire-off', minute: 25, kind: 'referenceDisconnected', payload: { previous: 'wire-21', current: 'wire-22' } },
  ];
  const tickets = [
    { ticket: 'old-L', tag: 'L', mode: 'light', basis: 'legacy', status: 'legacy-preserved', proofDependency: 'legacy-issuance', bindings: { referenceUsed: 'shared-Z', wireRevision: 'wire-21' }, uses: [{ kind: 'batch-light-replacement', tag: 'L', mode: 'light', usableNow: true }], evidence: { uids: ['case-history:1'] }, restrictions: [] },
    { ticket: 'old-S', tag: 'S', mode: 'light', basis: 'legacy', status: 'legacy-preserved', bindings: { referenceUsed: 'shared-Z', wireRevision: 'wire-21' }, uses: [{ kind: 'batch-light-replacement', tag: 'S', mode: 'light', usableNow: true }], evidence: { uids: ['case-history:2'] }, restrictions: [] },
    { ticket: 'ACC-S-C-SZ', tag: 'S', mode: 'combo', basis: 'shared-corrected', status: 'issued', evaluation: { margin: 0, boundary: 'at-limit' }, bindings: { referenceUsed: 'shared-Z', wireRevision: 'wire-21' }, uses: [{ kind: 'repair-scope-extension', tag: 'S', mode: 'combo', usableNow: true }], evidence: { uids: ['meter:boot1:seq1', 'meter:boot1:seq2'] }, restrictions: [] },
    { ticket: 'ACC-H-C-ISO', tag: 'H', mode: 'combo', basis: 'absolute', status: 'issued', bindings: { referenceUsed: 'isolated', wireRevision: 'isolated' }, uses: [{ kind: 'new-cabinet-acceptance', tag: 'H', mode: 'combo' }], evidence: { uids: ['meter:boot1:seq3'] }, restrictions: [] },
  ];
  const wireState = deriveWireState({
    adoptions: [{ seq: 3, meter: 'M', wire: 'wire-21', reference: 'shared-Z' }],
    wireObservations: [observations[1]],
  });
  const trace = buildSharedTrace({ tickets, observations, wireState });
  assert.equal(trace.groups.length, 1);
  assert.equal(trace.groups[0].lineageId, 'shared-Z:wire-21');
  assert.deepEqual(trace.groups[0].uses.map(u => u.ticket).sort(), ['ACC-S-C-SZ', 'old-L', 'old-S']);
  assert.deepEqual(trace.excluded.map(e => e.ticket), ['ACC-H-C-ISO']);
  const oldS = trace.groups[0].uses.find(u => u.ticket === 'old-S');
  assert.equal(oldS.stillValidUses[0].usableNow, true);
  assert.match(oldS.stillValidUses[0].currentReferenceNote, /血缘 shared-Z:wire-21/);
});

test('时段规划按 span 把 minute=14 的校准归入 [8,14)，iso 归入 [14,20)', () => {
  const plan = planSlots({
    slots: [[8, 14], [14, 20]],
    arrangements: [
      { id: 'a-cal', commandId: 'a-cal', verb: 'calibrate', subject: 'wire-21', device: 'meter', plannedMinute: 14, plannedWindow: [8, 14] },
      { id: 'a-iso', commandId: 'a-iso', verb: 'test-isolated', subject: 'H', device: 'meter', plannedMinute: 18, plannedWindow: [14, 20] },
    ],
    observations: [
      { uid: 'o-curve', device: 'meter', key: 'curve-s', kind: 'curve', minute: 7, payload: {} },
      { uid: 'o-run', device: 'meter', key: 'run', kind: 'referenceMeasured', minute: 14, payload: { span: [8, 14] } },
      { uid: 'o-iso', device: 'meter', key: 'iso-h', kind: 'absoluteMeasured', minute: 18, payload: {} },
      { uid: 'o-wire', device: 'meter', key: 'wire-off', kind: 'referenceDisconnected', minute: 25, payload: {} },
    ],
  });
  assert.equal(plan.slots[0].observations.map(o => o.key).join(','), 'run');
  assert.equal(plan.slots[0].arrangements.map(a => a.commandId).join(','), 'a-cal');
  assert.equal(plan.slots[1].observations.map(o => o.key).join(','), 'iso-h');
  assert.equal(plan.slots[1].arrangements.map(a => a.commandId).join(','), 'a-iso');
  assert.deepEqual(plan.unassigned.observations.map(o => o.key).sort(), ['curve-s', 'wire-off']);
  assert.equal(plan.remainingCount, 0);
});
