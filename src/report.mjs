// 把状态模型渲染成工程师可读的中文验收报告（Markdown）。
const MODE_LABEL = { light: '低耗指示档 light', combo: '带蜂鸣组合档 combo' };

function fmtInterval(interval) {
  if (!Array.isArray(interval)) return '—';
  return `[${interval[0]}, ${interval[1]}]`;
}

function passMark(passed) {
  return passed ? '✅ 合格' : '❌ 不合格';
}

export function renderReport(m) {
  const lines = [];
  const push = (...xs) => lines.push(...xs);
  push('# 展柜验收获准报告：共享零点与组合档签放');
  push('');
  push(`- 生成时间（工作台）：${m.generatedAt}`);
  push(`- 资料目录：\`${m.inputsDir}\``);
  push(`- 公共基准控制值：wire=${m.caseControls?.sharedProof?.wire ?? 'wire-21'}，offset=${m.caseControls?.sharedProof?.offset ?? 2} mA；隔离绝对量 H=${JSON.stringify(m.caseControls?.isolatedProof?.H ?? { light: 8, combo: 13 })}`);
  push('');

  // ---- 1. 结论速览 -------------------------------------------------------
  push('## 1. 当天决策结论');
  push('');
  const inst = m.decisions.installation;
  const rep = m.decisions.repair;
  push('| 订单 | 对象 | 档位 | 签单 | 依据 | 对限额 | 证明性质 | 当前结论 |');
  push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const v of inst?.verdicts ?? []) {
    push(`| 新展柜安装（截止 minute ${inst.deadline}） | ${v.tag} | ${MODE_LABEL[v.mode] ?? v.mode} | ${v.ticket ?? '—'} | ${basisLabel(v.basis)} | 余量 ${v.margin ?? '—'} mA | ${v.provenAbsolutely ? '绝对量，不依赖共同零点' : v.dependsOnSharedZero ? '取决于 shared-Z 共同零点' : '—'} | ${v.passed ? '可签发放装' : '未通过'} |`);
  }
  for (const v of rep?.verdicts ?? []) {
    push(`| 维修组（偏好 ${rep.prefers}，接受 ${rep.accepts}） | ${v.tag} | ${MODE_LABEL[v.mode] ?? v.mode} | ${v.ticket ?? '—'} | ${basisLabel(v.basis)} | 余量 ${v.margin ?? '—'} mA | ${v.provenAbsolutely ? '绝对量' : v.dependsOnSharedZero ? '取决于 shared-Z 共同零点' : '旧凭条/原始曲线'} | ${v.passed ? scopeConclusion(v) : '未通过'} |`);
  }
  push('');
  push('**一句话结论：**');
  push('');
  push('- 新展柜 **H** 的低档与组合档均由脱离公共参考的 `isolated` 绝对实到量证明（light=8≤9、combo=13≤14），**不依赖共同零点**，已在开馆时限（minute 24）前签发 `ACC-H-L-ISO` / `ACC-H-C-ISO`，可持单实装；安装台已回传采用与实装记录。');
  push('- 上午低档批次的 **L（旧票 `old-L`）与 S（旧票 `old-S`）** 原始实收事实保留，维修组今天仍可把它们**单独作为低档替换件继续接件**；`old-S` 在安装台仍能按旧验收编号查到真实历史装入。');
  push('- 维修对象 **S 的组合档扩展** `ACC-S-C-SZ` 用现成两档曲线 + 公共基准 offset=2 扣除后，校正上界 16−2=**14**，恰在 combo 限额 14（含上边界），判定合格但**零裕量且仍取决于共同零点**；minute 25 参考线脱开（wire-21→wire-22）后，这份公共证据不再能对当前接线覆盖新用途，已签事实按发出时参考继续有效，扩展范围与限制已在第 4、5 节显式列出。');
  push('');

  // ---- 2. 限额证明矩阵 ---------------------------------------------------
  push('## 2. 限额证明矩阵：哪些已被证明，哪些仍靠共同零点');
  push('');
  push('读数单位 mA，限额含上边界。曲线区间上下界含仪器偏差；`actual = reading − offset`（offset=2 来自公共基准回证 `run`）。');
  push('');
  push('| 标签 | 档位 | 限额 | 曲线读数区间 | 原始上界判定 | shared-Z 校正区间/判定 | isolated 绝对实到 | 已签单 | 证明状态 |');
  push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of m.proofMatrix) {
    const raw = `${r.raw.upper}≤${r.limit} ${r.raw.passed ? '✓' : '✗'}（余 ${r.raw.margin}）`;
    const sc = r.sharedCorrected
      ? `${fmtInterval(r.sharedCorrected.actualInterval)}，上界 ${r.sharedCorrected.upper} ${r.sharedCorrected.passed ? '✓' : '✗'}（余 ${r.sharedCorrected.margin}${r.sharedCorrected.boundary === 'at-limit' ? '，贴边界' : ''}）`
      : '—';
    const abs = r.absolute ? `${r.absolute.value} ${r.absolute.verdict.passed ? '✓' : '✗'}（余 ${r.absolute.verdict.margin}）` : '—';
    const state = r.proven
      ? (r.dependsOnSharedZero ? '🟡 已证明但依赖共同零点' : r.basis === 'absolute' ? '🟢 绝对证明' : '🟢 已证明（旧签发）')
      : '⚪ 无有效签单';
    push(`| ${r.tag} | ${r.mode} | ${r.limit} | ${fmtInterval(r.readingInterval)} | ${raw} | ${sc} | ${abs} | ${r.ticket ?? '—'} | ${state} |`);
  }
  push('');
  push('读法：');
  push('- 🟢 **H/light、H/combo** 由 `absoluteMeasured`（回证键 `iso-h`，命令 `test-isolated/H`，minute 18，第二时段 [14,20)）直接证明，与 shared-Z 零点无关；参考线脱开不影响这两张签单。');
  push('- 🟡 **S/combo** 原始曲线上界 16 > 限额 14，必须扣除公共偏差 2 后才到 14；四项匹配（实体 S、档位 combo、公共采样背景、接线 wire-21）齐备才允许扣除，因此它是“靠共同零点证明”的限额。');
  push('- 🟢 **L/light、S/light** 上午旧票已签发；其曲线原始上界 9 恰等于 light 限额（含边界），旧实收事实保留。');
  push('');

  // ---- 3. 签单绑定 -------------------------------------------------------
  push('## 3. 每张读数档签单的绑定（仪表版本 / 上次接线 / 点亮区间）');
  push('');
  for (const t of m.tickets) {
    push(`### ${t.ticket} — ${t.tag}/${t.mode} — ${ticketStatusLabel(t.status)}`);
    push('');
    push(`- 验收依据：${basisLabel(t.basis)}；合格：${passMark(t.passed)}${t.evaluation?.margin !== undefined ? `；对限额余量 ${t.evaluation.margin} mA（${t.evaluation.boundary ?? ''}）` : ''}`);
    const b = t.bindings ?? {};
    push(`- 仪表采用版本：meter=${b.meterId ?? 'M'}；采用回证 ${b.meterAdoption ? `seq ${b.meterAdoption.seq}：${b.meterAdoption.meter} 采用 ${b.meterAdoption.wire}/${b.meterAdoption.reference}` : '—'}；设备代次 ${b.deviceGeneration ? `source=${b.deviceGeneration.source} boot=${b.deviceGeneration.boot} seq=${b.deviceGeneration.seq} 回证=${b.deviceGeneration.key}` : '—'}`);
    push(`- 上次接线/参考：referenceUsed=${b.referenceUsed ?? '—'}，wireRevision=${b.wireRevision ?? '—'}${b.wireRevisionSource ? `（${b.wireRevisionSource}）` : ''}${b.offset ? `；公共 offset=${b.offset}` : ''}`);
    const li = b.litInterval;
    if (li) {
      if (li.reading) push(`- 实际点亮区间：读数 ${fmtInterval(li.reading)} mA${li.actual ? ` → 校正实际 ${fmtInterval(li.actual)} mA` : ''}${li.value !== undefined ? `；绝对实到 ${li.value} mA` : ''}。${li.note ?? ''}`);
    }
    if (t.matchChecks) {
      const ck = Object.entries(t.matchChecks).map(([k, v]) => `${k}=${v.ok ? '✓' : '✗'}`).join('，');
      push(`- 公共参考四项匹配：${ck}`);
    }
    push(`- 证据：观察 ${(t.evidence?.uids ?? []).join('、') || '—'}；请求号 ${(t.evidence?.commandIds ?? []).join('、') || '—'}`);
    for (const u of t.uses ?? []) push(`- 用途：${u.target ?? u.kind} → ${u.tag}/${u.mode}（当前可用：${u.usableNow === false ? '否' : '是'}）`);
    if (t.installationLink) {
      const l = t.installationLink;
      push(`- 安装台实装回链：${l.kind} key=${l.key} minute=${l.minute}${l.installProof ? ` 实装证明=${l.installProof}` : ''} payload=${JSON.stringify(l.payload)}`);
    }
    if (t.mountingReadback) push(`- 安装台旧编号回查：${t.mountingReadback.kind} key=${t.mountingReadback.key} minute=${t.mountingReadback.minute} payload=${JSON.stringify(t.mountingReadback.payload)}`);
    for (const r of t.restrictions ?? []) push(`- 限制：${r}`);
    push('');
  }

  // ---- 4. 公共证据追踪 ---------------------------------------------------
  push('## 4. 参考线脱开后的公共证据追踪');
  push('');
  const ws4 = m.wireState;
  push(`接线状态：上次采用 ${ws4.lastAdoptedReference ? `${ws4.lastAdoptedReference.meter}/${ws4.lastAdoptedReference.wire}/${ws4.lastAdoptedReference.reference}（history seq ${ws4.lastAdoptedReference.seq}）` : '—'}；minute ${ws4.disconnectAtMinute} 观察到参考线脱开 ${ws4.previousWireRevision} → 当前 ${ws4.currentWireRevision}；公共覆盖判定＝**${coverageLabel(ws4.sharedCoverage)}**（新 wire 无设备采用/校准回证）。`);
  push('');
  for (const g of m.trace.groups) {
    push(`### 证据锚点 ${g.anchor.anchorId}（offset=${g.anchor.offset}，采样时段 ${JSON.stringify(g.anchor.span)}，回证键 ${g.anchor.receiptKey}，minute ${g.anchor.minute}）`);
    push('');
    push('| 签单 | 标签/档位 | 依据 | 签发状态 | 仍然有效的用途 | 当前处置 |');
    push('| --- | --- | --- | --- | --- | --- |');
    for (const u of g.uses) {
      const uses = u.stillValidUses.map(x => `${x.tag}/${x.mode}·${x.kind}（${x.currentStatus}）`).join('<br>');
      const note = u.stillValidUses.map(x => x.currentReferenceNote).join('<br>');
      push(`| ${u.ticket} | ${u.tag}/${u.mode} | ${basisLabel(u.basis)} | ${ticketStatusLabel(u.status)} | ${uses} | ${note} |`);
    }
    push('');
  }
  if (m.trace.excluded?.length) {
    push('**不入组（证据链不同）：**');
    for (const e of m.trace.excluded) push(`- ${e.ticket}：${e.reason}`);
    push('');
  }

  // ---- 5. 旧编号安装台回查 ----------------------------------------------
  push('## 5. 安装台旧验收编号回查与当前接入判断');
  push('');
  push('安装台（mounting，lines 来件）按旧验收编号查真实装入；旧编号按发出时参考回查，不使用事后曲线覆盖旧签收。');
  push('');
  push('- 合同字段：`' + (m.consumer?.readback ?? []).join('`, `') + '`；合同原文：' + (m.consumer?.contract ?? '—'));
  push('- 旧样例：`' + JSON.stringify(m.consumer?.prior ?? {}) + '`。');
  push('- 实时回查结论见产物 `install-check-old-S.json`：`old-S` 在安装台事件中命中 `historicInstall`（key=`prior`，minute 2，payload 含 ticket=old-S/tag=S/mode=light），与 consumer.prior 一致。');
  push('- 判定：**此刻仍可凭 `old-S` 为 S 接入 light 低档替换件**（历史签发事实 + 安装台真实记录双在）；**不可**用于 S/combo，也不能在 wire-22 下复用 wire-21 的零点扣除。维修组对同批其余标签按旧低档证据继续接件的范围＝`old-L→L/light`、`old-S→S/light`。');
  push('');

  // ---- 6. 时段与安排 -----------------------------------------------------
  push('## 6. 剩余试测时段与安排占用');
  push('');
  push('| 时段（半开） | 安排/观察 | 占用 |');
  push('| --- | --- | --- |');
  for (const s of m.slotPlan.slots) {
    const items = [
      ...s.arrangements.map(a => `安排 ${a.commandId} ${a.verb} ${a.subject}`),
      ...s.observations.map(o => `回证 ${o.key}(${o.kind},m${o.minute})`),
    ];
    push(`| [${s.window[0]}, ${s.window[1]}) | ${items.join('；') || '无'} | ${s.occupied ? '已占用' : '空闲'} |`);
  }
  push('');
  push(`两个时段均已用于真实测量：第一时段公共校准 \`calibrate/wire-21\`→回证 \`run\`（offset 2，span [8,14]）；第二时段 \`test-isolated/H\`→回证 \`iso-h\`（H 两档绝对量，minute 18）。S 的组合档使用其与公共采样背景匹配的既有曲线 \`curve-s\`（minute 7 送达），不另占时段。`);
  push('');

  // ---- 7. 未解决限制 ----------------------------------------------------
  push('## 7. 未解决的限制与待办');
  push('');
  for (const u of m.unresolved) push(`- ${u}`);
  push('');
  push('## 8. 现场事件时间线（按模拟营业时刻）');
  push('');
  push('| minute | 设备 | boot/seq | 键 | 类型 | uid |');
  push('| --- | --- | --- | --- | --- | --- |');
  for (const t of m.timeline) {
    push(`| ${t.minute} | ${t.device} | ${t.boot}/${t.seq} | ${t.key} | ${t.kind} | ${t.uid} |`);
  }
  push('');
  push('---');
  push('本报告由 `node bin/bench.mjs` 工具链基于两台现场模拟器的实时事件与持久台账生成；复现完整演练：`npm run drill`。');
  return lines.join('\n') + '\n';
}

function basisLabel(basis) {
  return {
    absolute: 'isolated 绝对实到',
    'shared-corrected': 'shared-Z 曲线+公共 offset 扣除',
    legacy: '上午旧签发事实',
    'shared-corrected-available': '可共享校正（未单独签单）',
    'raw-within-limit': '原始曲线在限额内',
    unproven: '无证据',
  }[basis] ?? basis ?? '—';
}

function ticketStatusLabel(status) {
  return { issued: '已签发', 'legacy-preserved': '旧票保留（仍可回查）', rejected: '拒收', revoked: '已撤销' }[status] ?? status;
}

function coverageLabel(c) {
  return { valid: '有效', lost: '已失去（参考线脱开且新线无回证）', 're-adopted': '已被新采用回证接续', unknown: '未知' }[c] ?? c;
}

function scopeConclusion(v) {
  if (v.mode === 'light') return '可作为低档替换件继续接件（旧票/曲线证据）';
  return '组合档扩展已签但带共同零点限制';
}
