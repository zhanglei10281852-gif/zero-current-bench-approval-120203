import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { SimDevice, stationConfig } from './src/sim-harness.mjs';
import { FieldDeviceClient, BootGenerationError } from './src/device-client.mjs';
import { openWorkspace, registerDevice, collectDevice, recoverRequest } from './src/workflow.mjs';

const REPO = fileURLToPath(new URL('./', import.meta.url));
const BENCH = join(REPO, 'bin', 'bench.mjs');
const DRILL = join(REPO, 'scripts', 'run-drill.mjs');

async function tempDir(t, prefix = 'bench-it-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

function runNode(args, { cwd = REPO, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`命令超时：${args.join(' ')}\n${stderr}`)); }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', reject);
    child.on('exit', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

async function startSim(t, config, stateFile, label) {
  const sim = new SimDevice({ configFile: stationConfig(config), stateFile, label });
  await sim.start();
  t.after(async () => { await sim.stop(); });
  return sim;
}

test('设备客户端：lines 解析、命令幂等/409、boot 代次 409 与重启后恢复定位', async t => {
  const dir = await tempDir(t);
  const mountSim = await startSim(t, 'station-b.json', join(dir, 'mount.json'), 'mounting');
  const meterSim = await startSim(t, 'station-a.json', join(dir, 'meter.json'), 'meter');
  const mount = new FieldDeviceClient(mountSim.url);
  const meter = new FieldDeviceClient(meterSim.url);

  // lines 来件：安装台 prior 历史记录可按 NDJSON 解析。
  const prior = await mount.panelReport({ key: 'prior' });
  assert.equal(prior.status, 201);
  const mountPage = await mount.events({ boot: 1, after: 0, limit: 16 });
  assert.equal(mountPage.wire, 'lines');
  assert.equal(mountPage.records[0].key, 'prior');
  assert.equal(mountPage.records[0].payload.ticket, 'old-S');

  // 命令幂等与同 id 异签名 409。
  const first = await meter.postCommand({ id: 'rt-1', verb: 'test-isolated', subject: 'H' });
  assert.equal(first.status, 202);
  assert.equal(first.record.phase, 'accepted');
  const retry = await meter.postCommand({ id: 'rt-1', verb: 'test-isolated', subject: 'H' });
  assert.equal(retry.status, 200);
  assert.equal(retry.record.phase, 'accepted');
  await assert.rejects(
    meter.postCommand({ id: 'rt-1', verb: 'calibrate', subject: 'wire-21' }),
    (error) => error.status === 409,
  );

  // 旧 boot 事件请求得到 409 + 新 boot；面板重启开启第二代。
  await assert.rejects(meter.events({ boot: 99, after: 0 }), error => error instanceof BootGenerationError && error.currentBoot === 1);
  const reboot = await meter.panelReboot();
  assert.equal(reboot.boot, 2);
  await assert.rejects(meter.events({ boot: 1, after: 0 }), error => error instanceof BootGenerationError && error.currentBoot === 2);

  // 断线（进程结束）并用同一状态文件接回：命令记录持久化，仍停在 accepted。
  const ws = await openWorkspace(join(dir, 'ws'));
  await meterSim.dropConnection();
  await meterSim.start();
  meter.setBaseUrl(meterSim.url);
  await registerDevice(ws, 'meter', meter);
  const before = await recoverRequest(ws, 'meter', 'rt-1', meter);
  assert.equal(before.reached, 'accepted-only');
  assert.equal(before.commandRecord.phase, 'accepted');

  // 接回后面板补送物理回证（同一请求号绑定），工作台能查到物理动作。
  const reported = await meter.panelReport({ key: 'iso-h', command: 'rt-1' });
  assert.equal(reported.status, 201);
  await collectDevice(ws, 'meter', meter);
  const after = await recoverRequest(ws, 'meter', 'rt-1', meter);
  assert.equal(after.reached, 'observed-physical-action');
  assert.equal(after.physicalAction.kind, 'absoluteMeasured');
  assert.deepEqual(after.physicalAction.payload.modes, { light: 8, combo: 13 });
});

test('CLI 全流程：init/arrange/panel/collect/sign/status/install-check/recover 对接真机模拟器', async t => {
  const dir = await tempDir(t);
  const meterSim = await startSim(t, 'station-a.json', join(dir, 'meter.json'), 'meter');
  const mountSim = await startSim(t, 'station-b.json', join(dir, 'mount.json'), 'mounting');
  const meterUrl = meterSim.url;
  const mountUrl = mountSim.url;
  const wsDir = join(dir, 'bench-ws');
  const cli = (args) => runNode([BENCH, ...args]);

  let r = await cli(['init', '--dir', wsDir, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const initJson = JSON.parse(r.stdout);
  assert.deepEqual(initJson.imported.tags, ['L', 'H', 'S']);

  r = await cli(['arrange', 'meter', 'test-isolated', 'H', '--id', 'cli-iso-H', '--dir', wsDir, '--meter-url', meterUrl]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /已提交/);

  r = await cli(['arrange', 'mounting', 'adopt', 'H', '--id', 'cli-adopt-H', '--dir', wsDir, '--mount-url', mountUrl]);
  assert.equal(r.code, 0, r.stderr);

  // 测试充当演练面板：通过 CLI 的 panel 入口送达与已接受动作匹配的现场报告。
  r = await cli(['panel', 'meter', 'iso-h', '--command', 'cli-iso-H', '--dir', wsDir, '--meter-url', meterUrl]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /HTTP 201/);
  r = await cli(['panel', 'mounting', 'prior', '--dir', wsDir, '--mount-url', mountUrl]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /HTTP 201/);
  r = await cli(['panel', 'mounting', 'run', '--command', 'cli-adopt-H', '--dir', wsDir, '--mount-url', mountUrl]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /HTTP 201/);
  // 直接客户端仅用于随后的状态核对。
  const meter = new FieldDeviceClient(meterUrl);
  const mounting = new FieldDeviceClient(mountUrl);
  assert.ok(meter && mounting);

  r = await cli(['collect', 'all', '--dir', wsDir, '--meter-url', meterUrl, '--mount-url', mountUrl]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /新摄取=1/); // meter iso-h
  assert.match(r.stdout, /新摄取=2/); // mounting prior + run

  r = await cli(['sign', '--dir', wsDir, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const signed = JSON.parse(r.stdout);
  const hCombo = signed.find(x => x.ticket === 'ACC-H-C-ISO');
  assert.ok(hCombo && hCombo.passed === true && hCombo.margin === 1);
  assert.ok(signed.find(x => x.ticket === 'ACC-H-L-ISO' && x.passed));

  r = await cli(['link', '--dir', wsDir, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const links = JSON.parse(r.stdout);
  assert.ok(links.some(l => l.ticket === 'ACC-H-C-ISO' && l.kind === 'configurationAdopted' && l.key === 'run'), JSON.stringify(links));
  assert.ok(links.some(l => l.ticket === 'old-S' && l.kind === 'historicInstall'));

  r = await cli(['status', '--dir', wsDir]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /ACC-H-C-ISO/);
  const report = await readFile(join(wsDir, 'report.md'), 'utf8');
  assert.match(report, /isolated 绝对实到/);
  assert.match(report, /old-S/);
  const ticketFile = await readFile(join(wsDir, 'tickets', 'ACC-H-C-ISO.json'), 'utf8');
  assert.match(ticketFile, /"basis": "absolute"/);

  r = await cli(['ticket', 'ACC-H-C-ISO', '--dir', wsDir, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const ticketDetail = JSON.parse(r.stdout);
  assert.equal(ticketDetail.tag, 'H');
  assert.equal(ticketDetail.evaluation.value, 13);
  assert.equal(ticketDetail.bindings.wireRevision, 'isolated');

  r = await cli(['install-check', '--ticket', 'old-S', '--dir', wsDir, '--mount-url', mountUrl, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const check = JSON.parse(r.stdout);
  assert.equal(check.attachableNow, true);
  assert.equal(check.mountingRecord.kind, 'historicInstall');
  assert.equal(check.scope.mode, 'light');

  r = await cli(['recover', '--request', 'cli-iso-H', '--device', 'meter', '--dir', wsDir, '--meter-url', meterUrl, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const rec = JSON.parse(r.stdout);
  assert.equal(rec.reached, 'observed-physical-action');
  assert.equal(rec.physicalAction.payload.modes.combo, 13);

  r = await cli(['curves']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /标签 S/);
  assert.match(r.stdout, /combo: 读数区间 \[14, 16\]/);
});

test('npm run drill 等价脚本一键跑通并产出全部验收产物', async t => {
  const dir = await tempDir(t, 'bench-drill-');
  const out = join(dir, 'records');
  const r = await runNode([DRILL, '--out', out], { timeoutMs: 120_000 });
  assert.equal(r.code, 0, `drill 退出码 ${r.code}\n${r.stdout}\n${r.stderr}`);

  const selfcheck = JSON.parse(await readFile(join(out, 'selfcheck.json'), 'utf8'));
  assert.ok(selfcheck.total >= 30);
  assert.equal(selfcheck.passed, selfcheck.total);
  assert.deepEqual(selfcheck.checks.filter(c => !c.ok), []);

  const report = await readFile(join(out, 'report.md'), 'utf8');
  for (const needle of [
    'ACC-H-L-ISO', 'ACC-H-C-ISO', 'ACC-S-C-SZ', 'old-L', 'old-S',
    'wire-21', 'wire-22', 'referenceDisconnected', 'install-S22',
    '16−2=**14**', 'shared-Z:wire-21', '可凭 `old-S`',
  ]) {
    assert.ok(report.includes(needle), `报告缺少关键内容：${needle}`);
  }

  const trace = JSON.parse(await readFile(join(out, 'trace-shared.json'), 'utf8'));
  const traced = trace.groups.flatMap(g => g.uses.map(u => u.ticket));
  assert.deepEqual(traced.sort(), ['ACC-S-C-SZ', 'old-L', 'old-S']);

  const install = JSON.parse(await readFile(join(out, 'install-check-old-S.json'), 'utf8'));
  assert.equal(install.attachableNow, true);
  assert.equal(install.sameNumberOnBench, true);

  const calRec = JSON.parse(await readFile(join(out, 'recover-cal.json'), 'utf8'));
  assert.equal(calRec.reached, 'observed-physical-action');
  assert.equal(calRec.physicalAction.payload.offset, 2);

  const retest = JSON.parse(await readFile(join(out, 'recover-retest-wire22.json'), 'utf8'));
  assert.equal(retest.reached, 'accepted-only');

  const sTicket = JSON.parse(await readFile(join(out, 'tickets', 'ACC-S-C-SZ.json'), 'utf8'));
  assert.equal(sTicket.basis, 'shared-corrected');
  assert.equal(sTicket.evaluation.actualInterval[1], 14);
  assert.equal(sTicket.matchChecks.samplingWindow.ok, true);
  const oldSTicket = JSON.parse(await readFile(join(out, 'tickets', 'old-S.json'), 'utf8'));
  assert.equal(oldSTicket.status, 'legacy-preserved');
  assert.equal(oldSTicket.bindings.wireRevision, 'wire-21');

  const files = await readdir(out);
  for (const name of ['ledger.json', 'status.json', 'endpoints.json', 'report.md']) {
    assert.ok(files.includes(name), `缺少产物 ${name}`);
  }
});
