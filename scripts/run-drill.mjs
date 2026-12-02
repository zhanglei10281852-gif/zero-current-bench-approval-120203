#!/usr/bin/env node
// 完整工作日演练：启动两台准备好的现场模拟器（独立状态文件），
// 依次完成：资料导入 → 提交真实安排 → 面板送达现场报告（演练方）→
// 断线/重启恢复定位 → 收集 → 签验收 → 安装台关联 → 参考线脱开追踪 →
// 旧编号安装台回查 → 脱开后复测请求恢复 → 生成报告与自检产物。
//
// 注意：面板 /panel/report 是 field-link.md 规定的演练输入操作；
// 业务安排（/commands）与现场接收（/events 摄取）始终由工作台流程分别处理。
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadInputs, BUNDLED_INPUTS } from '../src/inputs.mjs';
import { SimDevice, stationConfig } from '../src/sim-harness.mjs';
import { FieldDeviceClient } from '../src/device-client.mjs';
import {
  openWorkspace,
  importInputs,
  registerDevice,
  submitArrangement,
  collectDevice,
  signAll,
  linkInstallationFacts,
  buildStatusModel,
  installCheck,
  recoverRequest,
  recomputeWireState,
  writeJsonArtifact,
  writeTicketArtifacts,
} from '../src/workflow.mjs';
import { renderReport } from '../src/report.mjs';

function cliArgs() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { out: { type: 'string', default: 'records' }, inputs: { type: 'string', default: BUNDLED_INPUTS }, keep: { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  return values;
}

async function main() {
  const args = cliArgs();
  const outDir = resolve(args.out);
  await mkdir(outDir, { recursive: true });
  await mkdir(resolve(outDir, 'sim-state'), { recursive: true });

  const inputs = await loadInputs(args.inputs);
  const meterSim = new SimDevice({
    configFile: stationConfig('station-a.json'),
    stateFile: resolve(outDir, 'sim-state', 'meter-state.json'),
    label: 'meter',
  });
  const mountSim = new SimDevice({
    configFile: stationConfig('station-b.json'),
    stateFile: resolve(outDir, 'sim-state', 'mounting-state.json'),
    label: 'mounting',
  });
  const sims = [meterSim, mountSim];
  const cleanup = async () => {
    if (!args.keep) await Promise.all(sims.map(s => s.stop().catch(() => {})));
  };
  process.once('SIGINT', async () => { await cleanup(); process.exit(130); });
  process.once('SIGTERM', async () => { await cleanup(); process.exit(143); });

  const selfcheck = [];
  const expect = (name, condition, detail) => {
    selfcheck.push({ name, ok: Boolean(condition), detail: detail ?? null });
    if (!condition) throw new Error(`自检失败：${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  };

  try {
    await meterSim.start();
    await mountSim.start();
    const meter = new FieldDeviceClient(meterSim.url);
    const mounting = new FieldDeviceClient(mountSim.url);
    await writeJsonArtifact(outDir, 'endpoints.json', {
      startedAt: new Date().toISOString(),
      meter: { url: meterSim.url, source: meterSim.source, stateFile: meterSim.stateFile },
      mounting: { url: mountSim.url, source: mountSim.source, stateFile: mountSim.stateFile },
      keepRunning: args.keep,
    });

    const ws = await openWorkspace(outDir);
    importInputs(ws, inputs);
    await ws.save();
    await registerDevice(ws, 'meter', meter);
    await registerDevice(ws, 'mounting', mounting);

    // ---- 1) 计量员/领取方提交真正的试测与安装安排（稳定请求号，幂等） ----
    const arrangements = [
      { id: 'arr-cal-wire21', device: 'meter', client: meter, verb: 'calibrate', subject: 'wire-21', purpose: '公共基准校准：转接线补一条覆盖整批的公共基准，占第一时段 [8,14)', plannedMinute: 14, plannedWindow: [8, 14] },
      { id: 'arr-iso-H', device: 'meter', client: meter, verb: 'test-isolated', subject: 'H', purpose: '新展柜 H 脱离公共参考的实到状态试测，占第二时段 [14,20)，一次记录两档', plannedMinute: 18, plannedWindow: [14, 20] },
      { id: 'arr-adopt-H', device: 'mounting', client: mounting, verb: 'adopt', subject: 'H', purpose: '安装台/领取方采用新展柜 H 配置（installerAtDesk minute20）', plannedMinute: 20 },
      { id: 'arr-attach-S', device: 'mounting', client: mounting, verb: 'attach', subject: 'S', purpose: '维修组 S 组合档实装请求（requestInstall minute22）', plannedMinute: 22 },
    ];
    for (const a of arrangements) {
      const r = await submitArrangement(ws, a.client, a);
      expect(`安排接受 ${a.id}`, r.deviceStatus === 202 && r.arrangement.phase === 'accepted', r.record);
    }

    // ---- 2) S 的既有公共曲线先送达（minute 7 的曲线回证，无动作绑定） ----
    const curvePost = await meter.panelReport({ key: 'curve-s' });
    expect('面板送达 curve-s 返回 201', curvePost.status === 201 && curvePost.row.key === 'curve-s', curvePost);
    const collectCurve = await collectDevice(ws, 'meter', meter);
    expect('curve-s 被摄取', collectCurve.added.some(o => o.key === 'curve-s'));

    // ---- 3) 断线恢复演练：校准请求已接受 → 测台进程结束（断线）→ 同状态接回 ----
    await meterSim.dropConnection();
    await meterSim.start(); // 同一状态文件；端口可能变化
    meter.setBaseUrl(meterSim.url);
    await registerDevice(ws, 'meter', meter);

    const recBefore = await recoverRequest(ws, 'meter', 'arr-cal-wire21', meter);
    await writeJsonArtifact(outDir, 'recover-cal-before-report.json', recBefore);
    expect('断线重连后校准请求仍为 accepted（状态持久化）', recBefore.reached === 'accepted-only' && recBefore.commandRecord?.phase === 'accepted', recBefore);

    // 接回后面板补送校准物理回证
    const runPost = await meter.panelReport({ key: 'run', command: 'arr-cal-wire21' });
    expect('校准回证 run 与已接受动作匹配返回 201', runPost.status === 201 && runPost.row.kind === 'referenceMeasured', runPost);
    await collectDevice(ws, 'meter', meter);
    const recCal = await recoverRequest(ws, 'meter', 'arr-cal-wire21', meter);
    await writeJsonArtifact(outDir, 'recover-cal.json', recCal);
    expect('恢复后查到校准物理动作', recCal.reached === 'observed-physical-action' && recCal.physicalAction?.kind === 'referenceMeasured', recCal.physicalAction);
    expect('公共基准控制值 offset=2 / wire-21 / span=[8,14]',
      recCal.physicalAction.payload.offset === 2 &&
      recCal.physicalAction.payload.wire === 'wire-21' &&
      JSON.stringify(recCal.physicalAction.payload.span) === '[8,14]',
      recCal.physicalAction.payload);

    // ---- 4) 第二时段：H 隔离绝对试测回证 ----
    const isoPost = await meter.panelReport({ key: 'iso-h', command: 'arr-iso-H' });
    expect('隔离试测回证 iso-h 返回 201', isoPost.status === 201 && isoPost.row.kind === 'absoluteMeasured', isoPost);
    await collectDevice(ws, 'meter', meter);
    const recIso = await recoverRequest(ws, 'meter', 'arr-iso-H', meter);
    await writeJsonArtifact(outDir, 'recover-iso-H.json', recIso);
    expect('H 隔离物理动作含 light=8 combo=13',
      recIso.physicalAction?.payload?.modes?.light === 8 && recIso.physicalAction?.payload?.modes?.combo === 13,
      recIso.physicalAction?.payload);

    // ---- 5) 安装台：旧票历史记录、H 配置采用、S 真实装入 ----
    const priorPost = await mounting.panelReport({ key: 'prior' });
    expect('安装台送达 prior(old-S) 201', priorPost.status === 201, priorPost);
    const adoptPost = await mounting.panelReport({ key: 'run', command: 'arr-adopt-H' });
    expect('安装台采用 H 配置回证 201', adoptPost.status === 201 && adoptPost.row.kind === 'configurationAdopted', adoptPost);
    const attachPost = await mounting.panelReport({ key: 'actual-s', command: 'arr-attach-S' });
    expect('安装台 S 实装回证 201', attachPost.status === 201 && attachPost.row.kind === 'fixtureAttached', attachPost);
    const mountCollect = await collectDevice(ws, 'mounting', mounting);
    expect('安装台三条事件全部摄取', mountCollect.added.length === 3, mountCollect.added.map(o => o.key));

    // ---- 6) 签验收（在 minute25 脱开观察之前，按剧情时序先签） ----
    const tickets = await signAll(ws, inputs);
    linkInstallationFacts(ws);
    await ws.save();
    const byId = Object.fromEntries(ws.data.tickets.map(t => [t.ticket, t]));
    expect('签发 H/light 绝对签单 ACC-H-L-ISO', byId['ACC-H-L-ISO']?.passed && byId['ACC-H-L-ISO'].evaluation.value === 8 && byId['ACC-H-L-ISO'].basis === 'absolute', byId['ACC-H-L-ISO']);
    expect('签发 H/combo 绝对签单 ACC-H-C-ISO（13≤14）', byId['ACC-H-C-ISO']?.passed && byId['ACC-H-C-ISO'].evaluation.value === 13 && byId['ACC-H-C-ISO'].evaluation.margin === 1, byId['ACC-H-C-ISO']?.evaluation);
    const sCombo = byId['ACC-S-C-SZ'];
    expect('签发 S/combo 共享零点签单', sCombo?.passed && sCombo.basis === 'shared-corrected', sCombo);
    expect('S/combo 校正区间 [12,14] 且贴限额边界（零裕量）',
      JSON.stringify(sCombo.evaluation.actualInterval) === '[12,14]' && sCombo.evaluation.upper === 14 && sCombo.evaluation.boundary === 'at-limit',
      sCombo.evaluation);
    expect('S 共享匹配四项全过', Object.values(sCombo.matchChecks).every(c => c.ok), sCombo.matchChecks);
    expect('旧票 old-S / old-L 保留登记', byId['old-S']?.status === 'legacy-preserved' && byId['old-L']?.status === 'legacy-preserved', Object.keys(byId));
    expect('H 签单关联安装台采用记录', byId['ACC-H-C-ISO']?.installationLink?.kind === 'configurationAdopted', byId['ACC-H-C-ISO']?.installationLink);
    expect('S combo 签单关联真实装入证明 install-S22', byId['ACC-S-C-SZ']?.installationLink?.installProof === 'install-S22', byId['ACC-S-C-SZ']?.installationLink);
    expect('old-S 关联安装台 historicInstall 回查', byId['old-S']?.mountingReadback?.payload?.ticket === 'old-S', byId['old-S']?.mountingReadback);

    // ---- 7) minute25 参考线脱开观察 → 接线状态重算 ----
    const wirePost = await meter.panelReport({ key: 'wire-off' });
    expect('参考线脱开报告 wire-off 201', wirePost.status === 201 && wirePost.row.kind === 'referenceDisconnected', wirePost);
    await collectDevice(ws, 'meter', meter);
    const wireState = recomputeWireState(ws);
    expect('接线状态判定公共覆盖 lost，当前 wire-22', wireState.sharedCoverage === 'lost' && wireState.currentWireRevision === 'wire-22' && wireState.previousWireRevision === 'wire-21', wireState);

    // ---- 8) 全量状态模型 + 公共证据追踪 ----
    const model = buildStatusModel(ws, inputs);
    await writeJsonArtifact(outDir, 'status.json', model);
    await writeJsonArtifact(outDir, 'trace-shared.json', model.trace);
    const traceTicketIds = model.trace.groups.flatMap(g => g.uses.map(u => u.ticket));
    expect('公共证据组追踪到 old-L / old-S / ACC-S-C-SZ',
      ['old-L', 'old-S', 'ACC-S-C-SZ'].every(id => traceTicketIds.includes(id)), traceTicketIds);
    expect('H 两张绝对签单不入共享组（证据链不同）',
      model.trace.excluded.some(e => e.ticket === 'ACC-H-L-ISO') && model.trace.excluded.some(e => e.ticket === 'ACC-H-C-ISO'),
      model.trace.excluded);
    const oldSUse = model.trace.groups.flatMap(g => g.uses).find(u => u.ticket === 'old-S');
    expect('old-S 追踪到仍有效用途 S/light 替换', oldSUse?.stillValidUses.some(u => u.tag === 'S' && u.mode === 'light' && u.usableNow), oldSUse);

    // ---- 9) 安装台实时旧编号回查 + 当前接入判定 ----
    const oldSCheck = await installCheck(ws, mounting, 'old-S');
    await writeJsonArtifact(outDir, 'install-check-old-S.json', oldSCheck);
    expect('安装台命中 old-S 真实历史记录', oldSCheck.onMountingBench && oldSCheck.sameNumberOnBench && oldSCheck.mountingRecord.kind === 'historicInstall', oldSCheck);
    expect('此刻 old-S 可接入 S/light', oldSCheck.attachableNow === true && oldSCheck.scope.mode === 'light', oldSCheck.verdict);
    expect('old-S 不覆盖 combo', oldSCheck.allowedUses.every(u => u.mode === 'light'), oldSCheck.allowedUses);

    // ---- 10) 脱开后的复测请求：接受即断线，接回后定位 ----
    const retestId = 'arr-retest-wire22';
    await submitArrangement(ws, meter, {
      id: retestId, device: 'meter', client: meter, verb: 'calibrate', subject: 'wire-22',
      purpose: '参考线脱开后拟在 wire-22 上重新公共校准的复测安排（尚无面板回证）', plannedMinute: 26,
    });
    await meterSim.dropConnection();
    await meterSim.start();
    meter.setBaseUrl(meterSim.url);
    await registerDevice(ws, 'meter', meter);
    const recRetest = await recoverRequest(ws, 'meter', retestId, meter);
    await writeJsonArtifact(outDir, 'recover-retest-wire22.json', recRetest);
    expect('复测请求断线接回后定位为 accepted-only（物理动作尚未上报）', recRetest.reached === 'accepted-only', recRetest);
    const recCalAgain = await recoverRequest(ws, 'meter', 'arr-cal-wire21', meter);
    expect('再次重连后历史校准物理动作仍可查到', recCalAgain.reached === 'observed-physical-action' && recCalAgain.physicalAction?.kind === 'referenceMeasured', recCalAgain);

    // ---- 11) 渲染报告 + 导出独立签单 + 自检产物 ----
    const report = renderReport(model);
    // model 在第 8 步生成时不含第 10 步新安排；重新生成一次以纳入未决安排。
    const finalModel = buildStatusModel(ws, inputs);
    await writeJsonArtifact(outDir, 'status.json', finalModel);
    await writeFile(resolve(outDir, 'report.md'), renderReport(finalModel), 'utf8');
    const ticketFiles = await writeTicketArtifacts(ws, outDir);
    await writeJsonArtifact(outDir, 'selfcheck.json', { generatedAt: new Date().toISOString(), total: selfcheck.length, passed: selfcheck.filter(c => c.ok).length, checks: selfcheck });

    process.stdout.write(`\n演练完成：${selfcheck.filter(c => c.ok).length}/${selfcheck.length} 项自检通过\n`);
    process.stdout.write(`产物目录：${outDir}\n  - report.md（工程师验收报告）\n  - status.json / trace-shared.json\n  - tickets/（${ticketFiles.length} 张独立签单 JSON）\n  - install-check-old-S.json\n  - recover-cal.json / recover-iso-H.json / recover-retest-wire22.json\n  - ledger.json（持久台账）\n  - selfcheck.json\n`);
    if (args.keep) process.stdout.write(`模拟器仍在运行：meter=${meterSim.url} mounting=${mountSim.url}\n`);
  } catch (error) {
    await writeJsonArtifact(outDir, 'selfcheck.json', { generatedAt: new Date().toISOString(), total: selfcheck.length, passed: selfcheck.filter(c => c.ok).length, checks: selfcheck, fatal: error.message }).catch(() => {});
    console.error('\n[drill] 演练失败：', error);
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main();
