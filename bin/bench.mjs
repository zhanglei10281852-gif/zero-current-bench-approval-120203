#!/usr/bin/env node
// 验收工作台 CLI：读曲线 / 提交试测安排 / 收集实到 / 签验收 / 状态与追踪 / 旧票回查 / 断线恢复。
//
// 用法示例：
//   node bin/bench.mjs init --dir records
//   node bin/bench.mjs curves
//   node bin/bench.mjs arrange meter calibrate wire-21 --id calibrate-wire-21 --purpose 公共校准
//   node bin/bench.mjs collect all --meter-url http://127.0.0.1:PORT --mount-url http://127.0.0.1:PORT
//   node bin/bench.mjs sign
//   node bin/bench.mjs status
//   node bin/bench.mjs trace
//   node bin/bench.mjs install-check --ticket old-S
//   node bin/bench.mjs recover --request calibrate-wire-21 --device meter
//   node bin/bench.mjs panel meter run --command calibrate-wire-21   # 演练面板操作
import { loadInputs } from '../src/inputs.mjs';
import {
  openWorkspace,
  clientFor,
  importInputs,
  registerDevice,
  submitArrangement,
  collectDevice,
  signAll,
  linkInstallationFacts,
  buildStatusModel,
  installCheck,
  recoverRequest,
  writeJsonArtifact,
  writeTicketArtifacts,
} from '../src/workflow.mjs';
import { renderReport } from '../src/report.mjs';
import { FieldDeviceClient } from '../src/device-client.mjs';
import { join } from 'node:path';

const DEFAULT_DIR = 'records';

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      const inline = eq >= 0 ? token.slice(eq + 1) : null;
      if (inline !== null) flags[name] = inline;
      else if (['json', 'help', 'keep'].includes(name)) flags[name] = true;
      else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          flags[name] = true;
        } else {
          flags[name] = next;
          i += 1;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { command: positionals[0] ?? null, positionals: positionals.slice(1), flags };
}

function out(value, asJson) {
  if (asJson) {
    process.stdout.write(JSON.stringify(value, null, 2) + '\n');
  } else {
    return value;
  }
}

// 设备地址旗标：规范名 --meter-url / --mounting-url，兼容 --mount-url 简写。
function urlFlag(flags, key) {
  const short = key === 'mounting' ? 'mount' : key;
  return flags[`${key}-url`] ?? flags[`${short}-url`] ?? null;
}

function printHuman(title, body) {
  process.stdout.write(`\n== ${title} ==\n${body}\n`);
}

async function main() {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  if (!command || flags.help || flags.h) {
    process.stdout.write(USAGE);
    return;
  }
  const dir = flags.dir ?? process.env.BENCH_WORKDIR ?? DEFAULT_DIR;
  const inputsDir = flags.inputs ?? undefined;
  const asJson = Boolean(flags.json);

  switch (command) {
    case 'init': {
      const inputs = await loadInputs(inputsDir);
      const ws = await openWorkspace(dir);
      importInputs(ws, inputs);
      await ws.save();
      if (!asJson) printHuman('初始化台账', `目录 ${dir}\n已导入 case.json：${Object.keys(inputs.case.tags).length} 个标签曲线、${inputs.case.history.length} 条既有事实、consumer 旧票 ${inputs.consumer.prior?.ticket}`);
      else out({ dir, ledger: ws.path, imported: { tags: Object.keys(inputs.case.tags), history: inputs.case.history.length, prior: inputs.consumer.prior } }, true);
      return;
    }

    case 'curves': {
      const inputs = await loadInputs(inputsDir);
      const c = inputs.case;
      if (asJson) {
        out({ meters: c.meters, limits: c.limits, tags: c.tags, slots: c.slots, history: c.history, orders: c.orders }, true);
        return;
      }
      const lines = ['仪表曲线读入（单位 mA，限额含上边界）', ''];
      lines.push(`仪表：${Object.entries(c.meters).map(([id, m]) => `${id} 支持 ${m.supported.join('/')}，offsetRange [${m.offsetRange}]`).join('；')}`);
      lines.push(`限额：${Object.entries(c.limits).map(([k, v]) => `${k}≤${v}`).join('，')}`);
      lines.push(`剩余时段：${c.slots.map(w => `[${w[0]},${w[1]})`).join('、')}（开始含、结束不含）`);
      lines.push('');
      for (const [tag, modes] of Object.entries(c.tags)) {
        lines.push(`标签 ${tag}：`);
        for (const [mode, interval] of Object.entries(modes)) lines.push(`  - ${mode}: 读数区间 [${interval[0]}, ${interval[1]}]，限额 ${c.limits[mode]}`);
      }
      lines.push('');
      lines.push('既有事实：');
      for (const row of c.history) lines.push(`  seq ${row[0]} ${row[1]} ${row.slice(2).join(' / ')}`);
      lines.push('');
      lines.push(`订单：installation=${JSON.stringify(c.orders.installation)}；repair=${JSON.stringify(c.orders.repair)}`);
      printHuman('仪表曲线', lines.join('\n'));
      return;
    }

    case 'arrange': {
      const [device, verb, subject] = positionals;
      if (!device || !verb || !subject) throw new Error('用法：arrange <meter|mounting> <verb> <subject> [--id ID] [--purpose P] [--minute N]');
      const ws = await openWorkspace(dir);
      const client = clientFor(ws, device, urlFlag(flags, device));
      const id = flags.id ?? `req-${device}-${verb}-${subject}`.replace(/[^A-Za-z0-9_.:-]/g, '-');
      await registerDevice(ws, device, client);
      const result = await submitArrangement(ws, client, {
        id, device, verb, subject,
        purpose: flags.purpose ?? '',
        plannedMinute: flags.minute === undefined ? null : Number(flags.minute),
      });
      if (asJson) out(result, true);
      else printHuman('安排已提交', `${device} ${verb} ${subject}\n请求号 ${id} → HTTP ${result.deviceStatus}，阶段 ${result.arrangement.phase}${result.arrangement.receipt ? `，回证 ${result.arrangement.receipt}` : '（等待面板现场回证）'}`);
      return;
    }

    case 'collect': {
      const target = positionals[0] ?? 'all';
      const ws = await openWorkspace(dir);
      const keys = target === 'all' ? ['meter', 'mounting'] : [target];
      const summaries = [];
      for (const key of keys) {
        const client = clientFor(ws, key, urlFlag(flags, key));
        const summary = await collectDevice(ws, key, client);
        summaries.push(summary);
      }
      if (asJson) out(summaries, true);
      else for (const s of summaries) {
        printHuman(`收集 ${s.device}`, `boot=${s.boot} wire=${s.wire} 日志行=${s.totalRows} 新摄取=${s.added.length}\n` + s.added.map(o => `  + seq${o.seq} ${o.kind} key=${o.key} minute=${o.minute}`).join('\n') +
          '\n命令阶段：' + s.commands.map(c => `${c.id}=${c.phase}${c.receipt ? `(${c.receipt})` : ''}${c.external ? '[外部]' : ''}`).join('，'));
      }
      return;
    }

    case 'sign': {
      const inputs = await loadInputs(inputsDir);
      const ws = await openWorkspace(dir);
      importInputs(ws, inputs); // 幂等：确保旧票/资料绑定在
      const tickets = await signAll(ws, inputs);
      await ws.save();
      await writeTicketArtifacts(ws, dir);
      if (asJson) out(tickets.map(t => ({ ticket: t.ticket, tag: t.tag, mode: t.mode, basis: t.basis, passed: t.passed, margin: t.evaluation?.margin ?? null })), true);
      else printHuman('签验收', (tickets.length ? tickets.map(t => `${t.ticket} ${t.tag}/${t.mode} [${t.basis}] ${t.passed ? '通过' : '不通过'} 余量=${t.evaluation?.margin ?? '—'}`).join('\n') : '本次没有可据以新签的完整证据（先 collect 现场实到）') + `\n签单文件目录：${join(dir, 'tickets')}（台账共 ${ws.data.tickets.length} 张，含旧票保留登记）`);
      return;
    }

    case 'link': {
      const ws = await openWorkspace(dir);
      const links = linkInstallationFacts(ws);
      await ws.save();
      if (asJson) out(links, true);
      else printHuman('安装台事实关联', links.length ? links.map(l => `${l.ticket} ← ${l.kind}(${l.key})${l.installProof ? ` proof=${l.installProof}` : ''}`).join('\n') : '暂无可关联的安装台记录（先 collect mounting）');
      return;
    }

    case 'status': {
      const inputs = await loadInputs(inputsDir);
      const ws = await openWorkspace(dir);
      importInputs(ws, inputs);
      linkInstallationFacts(ws);
      const model = buildStatusModel(ws, inputs);
      await writeJsonArtifact(dir, 'status.json', model);
      const report = renderReport(model);
      const reportPath = join(dir, 'report.md');
      const { writeFile } = await import('node:fs/promises');
      await writeFile(reportPath, report, 'utf8');
      await writeTicketArtifacts(ws, dir);
      await ws.save();
      if (asJson) out(model, true);
      else process.stdout.write(report + `\n[产物] ${reportPath}、${join(dir, 'status.json')} 与 ${join(dir, 'tickets')}/\n`);
      return;
    }

    case 'ticket': {
      const ticketId = flags.id ?? positionals[0];
      if (!ticketId) throw new Error('用法：ticket <验收编号> [--dir D] [--json]');
      const ws = await openWorkspace(dir);
      const ticket = ws.getTicket(ticketId);
      if (!ticket) throw new Error(`台账中没有验收编号 ${ticketId}（先 init/sign）`);
      if (asJson) out(ticket, true);
      else {
        printHuman(`签单 ${ticket.ticket}`, [
          `标签/档位：${ticket.tag}/${ticket.mode}；状态：${ticket.status}；依据：${ticket.basis}；合格：${ticket.passed}`,
          `仪表绑定：${JSON.stringify(ticket.bindings?.meterAdoption ?? null)}；参考/接线：${ticket.bindings?.referenceUsed} / ${ticket.bindings?.wireRevision}`,
          `点亮区间：${JSON.stringify(ticket.bindings?.litInterval ?? null)}`,
          `评估：${JSON.stringify({ basis: ticket.evaluation?.basis, actualInterval: ticket.evaluation?.actualInterval, value: ticket.evaluation?.value, upper: ticket.evaluation?.upper, limit: ticket.evaluation?.limit, margin: ticket.evaluation?.margin, boundary: ticket.evaluation?.boundary, passed: ticket.evaluation?.passed })}`,
          `证据 uid：${(ticket.evidence?.uids ?? []).join(', ')}`,
          ...(ticket.uses ?? []).map(u => `用途：${u.target ?? u.kind}（${u.tag}/${u.mode}，可用=${u.usableNow !== false}）`),
          ...(ticket.restrictions ?? []).map(r => `限制：${r}`),
        ].join('\n'));
      }
      return;
    }

    case 'trace': {
      const inputs = await loadInputs(inputsDir);
      const ws = await openWorkspace(dir);
      const model = buildStatusModel(ws, inputs);
      await writeJsonArtifact(dir, 'trace-shared.json', model.trace);
      if (asJson) out(model.trace, true);
      else {
        const lines = ['公共证据追踪（参考线脱开后）', ''];
        for (const g of model.trace.groups) {
          lines.push(`锚点 ${g.anchor.anchorId} offset=${g.anchor.offset}`);
          for (const u of g.uses) lines.push(`  - ${u.ticket} ${u.tag}/${u.mode} [${u.basis}] ${u.status}；有效用途：${u.stillValidUses.map(x => `${x.tag}/${x.mode}`).join(', ')}`);
        }
        for (const e of model.trace.excluded ?? []) lines.push(`不入组 ${e.ticket}：${e.reason}`);
        printHuman('trace', lines.join('\n'));
      }
      return;
    }

    case 'install-check': {
      const ticketId = flags.ticket ?? positionals[0];
      if (!ticketId) throw new Error('用法：install-check --ticket <验收编号>');
      const ws = await openWorkspace(dir);
      const client = clientFor(ws, 'mounting', urlFlag(flags, 'mounting'));
      const result = await installCheck(ws, client, ticketId);
      await writeJsonArtifact(dir, `install-check-${ticketId}.json`, result);
      if (asJson) out(result, true);
      else {
        printHuman(`安装台回查 ${ticketId}`, [
          `安装台：${result.liveDevice.source} boot=${result.liveDevice.boot} wire=${result.liveDevice.wire} @ ${result.liveDevice.url}`,
          `命中旧编号记录：${result.mountingRecord ? `${result.mountingRecord.kind} key=${result.mountingRecord.key} minute=${result.mountingRecord.minute} payload=${JSON.stringify(result.mountingRecord.payload)}` : '未命中'}`,
          `签发范围：${result.scope.tag}/${result.scope.mode} wire=${result.scope.wireRevision}；当前接线：${result.currentWire}`,
          `此刻可接入：${result.attachableNow ? '是' : '否'}`,
          `判定：${result.verdict}`,
          ...result.restrictions.map(r => `限制：${r}`),
        ].join('\n'));
      }
      return;
    }

    case 'recover': {
      const requestId = flags.request ?? positionals[0];
      const deviceKey = flags.device ?? 'meter';
      if (!requestId) throw new Error('用法：recover --request <请求号> [--device meter|mounting]');
      const ws = await openWorkspace(dir);
      const client = clientFor(ws, deviceKey, urlFlag(flags, deviceKey));
      const result = await recoverRequest(ws, deviceKey, requestId, client);
      await writeJsonArtifact(dir, `recover-${requestId}.json`, result);
      if (asJson) out(result, true);
      else {
        printHuman(`断线恢复定位 ${deviceKey}/${requestId}`, [
          `设备：${result.liveDevice.source} boot=${result.liveDevice.boot} @ ${result.liveDevice.url}`,
          `命令记录：${result.commandRecord ? `${result.commandRecord.verb} ${result.commandRecord.subject} phase=${result.commandRecord.phase} receipt=${result.commandRecord.receipt ?? '—'}` : '无'}`,
          `到达阶段：${result.reached}`,
          result.physicalAction ? `物理动作：${result.physicalAction.kind} key=${result.physicalAction.key} minute=${result.physicalAction.minute} seq=${result.physicalAction.seq} payload=${JSON.stringify(result.physicalAction.payload)}` : '物理动作：尚未上报',
          `解读：${result.interpretation}`,
        ].join('\n'));
      }
      return;
    }

    case 'panel': {
      // 演练面板操作（field-link.md 规定的演练输入）：业务工具之外的面板代发入口。
      const [deviceKey, key] = positionals;
      if (!deviceKey || !key) throw new Error('用法：panel <meter|mounting> <reportKey> [--command <请求号>]');
      const ws = await openWorkspace(dir);
      const client = clientFor(ws, deviceKey, urlFlag(flags, deviceKey));
      const result = await client.panelReport({ key, command: flags.command ?? undefined });
      if (asJson) out(result, true);
      else printHuman(`面板报告 ${deviceKey}`, `HTTP ${result.status} → seq=${result.row?.seq} key=${result.row?.key} kind=${result.row?.kind} minute=${result.row?.minute}`);
      return;
    }

    case 'help':
    default:
      if (command) {
        process.stderr.write(`未知命令：${command}\n\n${USAGE}`);
        process.exitCode = 2;
        return;
      }
      process.stdout.write(USAGE);
  }
}

const USAGE = `验收工作台 bench —— 批位功耗曲线共享零点与验收工位

命令：
  init [--dir records] [--inputs inputs]        初始化台账并导入 case/consumer 既有事实
  curves [--json]                               读入并展示仪表曲线、限额、时段、历史事实
  arrange <meter|mounting> <verb> <subject>     提交真实试测/安装安排（POST /commands，幂等）
      [--id 请求号] [--purpose 说明] [--minute 模拟时刻] [--meter-url URL|--mounting-url URL]
  collect [meter|mounting|all]                  拉取设备事件与命令阶段，幂等摄入台账
      [--meter-url URL] [--mounting-url URL]（--mount-url 为简写别名）
  sign                                          依据证据执行匹配、校正与签验收
  link                                          关联安装台采用/实装/旧票回查记录
  status [--json]                               生成 report.md 与 status.json（工程师总览），并导出 tickets/<编号>.json
  ticket <验收编号> [--json]                    查看单张签单的绑定、评估、用途与限制（领取方查档）
  trace [--json]                                追踪同一公共证据锚点下各签单的有效用途
  install-check --ticket <编号>                 安装台按旧验收编号回查并判定当前可接入性
  recover --request <请求号> [--device meter|mounting]
                                                断线重连后定位请求到达的物理动作
  panel <meter|mounting> <报告键> [--command 号] 演练面板代发报告（演练输入，非业务受理）

通用选项：--dir <台账目录>（默认 records）  --json  环境变量 BENCH_METER_URL / BENCH_MOUNT_URL
完整演练（自动启停两台模拟器并走完全剧本）：npm run drill
`;

main().catch(error => {
  process.stderr.write(`\n[bench] 失败：${error.message}\n`);
  if (error.status) process.stderr.write(`  HTTP status=${error.status}${error.currentBoot ? ` currentBoot=${error.currentBoot}` : ''}\n`);
  process.exitCode = 1;
});
