# 展柜验收获准报告：共享零点与组合档签放

- 生成时间（工作台）：2026-12-02T17:07:40.133Z
- 资料目录：`/workspace/inputs`
- 公共基准控制值：wire=wire-21，offset=2 mA；隔离绝对量 H={"light":8,"combo":13}

## 1. 当天决策结论

| 订单 | 对象 | 档位 | 签单 | 依据 | 对限额 | 证明性质 | 当前结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 新展柜安装（截止 minute 24） | H | 低耗指示档 light | ACC-H-L-ISO | isolated 绝对实到 | 余量 1 mA | 绝对量，不依赖共同零点 | 可签发放装 |
| 新展柜安装（截止 minute 24） | H | 带蜂鸣组合档 combo | ACC-H-C-ISO | isolated 绝对实到 | 余量 1 mA | 绝对量，不依赖共同零点 | 可签发放装 |
| 维修组（偏好 combo，接受 light） | S | 带蜂鸣组合档 combo | ACC-S-C-SZ | shared-Z 曲线+公共 offset 扣除 | 余量 0 mA | 取决于 shared-Z 共同零点 | 组合档扩展已签但带共同零点限制 |
| 维修组（偏好 combo，接受 light） | S | 低耗指示档 light | old-S | 上午旧签发事实 | 余量 — mA | 旧凭条/原始曲线 | 可作为低档替换件继续接件（旧票/曲线证据） |

**一句话结论：**

- 新展柜 **H** 的低档与组合档均由脱离公共参考的 `isolated` 绝对实到量证明（light=8≤9、combo=13≤14），**不依赖共同零点**，已在开馆时限（minute 24）前签发 `ACC-H-L-ISO` / `ACC-H-C-ISO`，可持单实装；安装台已回传采用与实装记录。
- 上午低档批次的 **L（旧票 `old-L`）与 S（旧票 `old-S`）** 原始实收事实保留，维修组今天仍可把它们**单独作为低档替换件继续接件**；`old-S` 在安装台仍能按旧验收编号查到真实历史装入。
- 维修对象 **S 的组合档扩展** `ACC-S-C-SZ` 用现成两档曲线 + 公共基准 offset=2 扣除后，校正上界 16−2=**14**，恰在 combo 限额 14（含上边界），判定合格但**零裕量且仍取决于共同零点**；minute 25 参考线脱开（wire-21→wire-22）后，这份公共证据不再能对当前接线覆盖新用途，已签事实按发出时参考继续有效，扩展范围与限制已在第 4、5 节显式列出。

## 2. 限额证明矩阵：哪些已被证明，哪些仍靠共同零点

读数单位 mA，限额含上边界。曲线区间上下界含仪器偏差；`actual = reading − offset`（offset=2 来自公共基准回证 `run`）。

| 标签 | 档位 | 限额 | 曲线读数区间 | 原始上界判定 | shared-Z 校正区间/判定 | isolated 绝对实到 | 已签单 | 证明状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L | light | 9 | [8, 9] | 9≤9 ✓（余 0） | [6, 7]，上界 7 ✓（余 2） | — | old-L | 🟢 已证明（旧签发） |
| L | combo | 14 | [12, 15] | 15≤14 ✗（余 -1） | [10, 13]，上界 13 ✓（余 1） | — | — | ⚪ 无有效签单 |
| H | light | 9 | [9, 10] | 10≤9 ✗（余 -1） | [7, 8]，上界 8 ✓（余 1） | 8 ✓（余 1） | ACC-H-L-ISO | 🟢 绝对证明 |
| H | combo | 14 | [13, 16] | 16≤14 ✗（余 -2） | [11, 14]，上界 14 ✓（余 0，贴边界） | 13 ✓（余 1） | ACC-H-C-ISO | 🟢 绝对证明 |
| S | light | 9 | [8, 9] | 9≤9 ✓（余 0） | [6, 7]，上界 7 ✓（余 2） | — | old-S | 🟢 已证明（旧签发） |
| S | combo | 14 | [14, 16] | 16≤14 ✗（余 -2） | [12, 14]，上界 14 ✓（余 0，贴边界） | — | ACC-S-C-SZ | 🟡 已证明但依赖共同零点 |

读法：
- 🟢 **H/light、H/combo** 由 `absoluteMeasured`（回证键 `iso-h`，命令 `test-isolated/H`，minute 18，第二时段 [14,20)）直接证明，与 shared-Z 零点无关；参考线脱开不影响这两张签单。
- 🟡 **S/combo** 原始曲线上界 16 > 限额 14，必须扣除公共偏差 2 后才到 14；四项匹配（实体 S、档位 combo、公共采样背景、接线 wire-21）齐备才允许扣除，因此它是“靠共同零点证明”的限额。
- 🟢 **L/light、S/light** 上午旧票已签发；其曲线原始上界 9 恰等于 light 限额（含边界），旧实收事实保留。

## 3. 每张读数档签单的绑定（仪表版本 / 上次接线 / 点亮区间）

### old-L — L/light — 旧票保留（仍可回查）

- 验收依据：上午旧签发事实；合格：✅ 合格
- 仪表采用版本：meter=M；采用回证 seq 3：M 采用 wire-21/shared-Z；设备代次 —
- 上次接线/参考：referenceUsed=shared-Z，wireRevision=wire-21（同一上午 shared-Z 批次采用版本（case.history#adopted））
- 实际点亮区间：读数 [8, 9] mA。上午交付曲线区间
- 证据：观察 case-history:1；请求号 —
- 用途：上午低档批次 L → L/light（当前可用：是）
- 限制：旧编号 old-L 的合格范围冻结为 L/light；按发出时参考回查，不用事后曲线覆盖
- 限制：其零点背景为 shared-Z/wire-21；参考线脱开后不得在新接线版本下复用同一扣除背景做新签

### old-S — S/light — 旧票保留（仍可回查）

- 验收依据：上午旧签发事实；合格：✅ 合格
- 仪表采用版本：meter=M；采用回证 seq 3：M 采用 wire-21/shared-Z；设备代次 —
- 上次接线/参考：referenceUsed=shared-Z，wireRevision=wire-21（inputs/consumer.json#prior）
- 实际点亮区间：读数 [8, 9] mA。上午交付曲线区间
- 证据：观察 case-history:2；请求号 —
- 用途：上午低档批次 S → S/light（当前可用：是）
- 安装台旧编号回查：historicInstall key=prior minute=2 payload={"ticket":"old-S","tag":"S","mode":"light"}
- 限制：旧编号 old-S 的合格范围冻结为 S/light；按发出时参考回查，不用事后曲线覆盖
- 限制：其零点背景为 shared-Z/wire-21；参考线脱开后不得在新接线版本下复用同一扣除背景做新签

### ACC-H-L-ISO — H/light — 已签发

- 验收依据：isolated 绝对实到；合格：✅ 合格；对限额余量 1 mA（inside）
- 仪表采用版本：meter=M；采用回证 seq 3：M 采用 wire-21/shared-Z；设备代次 source=meter boot=1 seq=3 回证=iso-h
- 上次接线/参考：referenceUsed=isolated，wireRevision=isolated
- 实际点亮区间：读数 [8, 8] mA → 校正实际 [8, 8] mA。脱离公共参考的绝对实到量
- 证据：观察 meter:boot1:seq3；请求号 arr-iso-H
- 用途：新展柜订单 installation（H，截止 minute 24） → H/light（当前可用：是）
- 限制：绝对量证据只对本记录真正跑过的标签与档位成立；不得外推到其它标签/档位

### ACC-H-C-ISO — H/combo — 已签发

- 验收依据：isolated 绝对实到；合格：✅ 合格；对限额余量 1 mA（inside）
- 仪表采用版本：meter=M；采用回证 seq 3：M 采用 wire-21/shared-Z；设备代次 source=meter boot=1 seq=3 回证=iso-h
- 上次接线/参考：referenceUsed=isolated，wireRevision=isolated
- 实际点亮区间：读数 [13, 13] mA → 校正实际 [13, 13] mA。脱离公共参考的绝对实到量
- 证据：观察 meter:boot1:seq3；请求号 arr-iso-H
- 用途：新展柜订单 installation（H，截止 minute 24） → H/combo（当前可用：是）
- 安装台实装回链：configurationAdopted key=run minute=20 payload={"tag":"H","wire":"wire-21","mode":"combo","command":"arr-adopt-H"}
- 限制：绝对量证据只对本记录真正跑过的标签与档位成立；不得外推到其它标签/档位

### ACC-S-C-SZ — S/combo — 已签发

- 验收依据：shared-Z 曲线+公共 offset 扣除；合格：✅ 合格；对限额余量 0 mA（at-limit）
- 仪表采用版本：meter=M；采用回证 seq 3：M 采用 wire-21/shared-Z；设备代次 source=meter boot=1 seq=2 回证=run
- 上次接线/参考：referenceUsed=shared-Z，wireRevision=wire-21；公共 offset=2
- 实际点亮区间：读数 [14, 16] mA → 校正实际 [12, 14] mA。读数区间上下界含仪器偏差；actual=reading-offset
- 公共参考四项匹配：reference=✓，wire=✓，entity=✓，mode=✓，samplingWindow=✓
- 证据：观察 meter:boot1:seq1、meter:boot1:seq2；请求号 arr-cal-wire21
- 用途：维修组订单 repair（S 偏好 combo，接受 light）的组合档扩展 → S/combo（当前可用：是）
- 安装台实装回链：fixtureAttached key=actual-s minute=22 实装证明=install-S22 payload={"tag":"S","mode":"combo","proof":"install-S22","command":"arr-attach-S"}
- 限制：该档限额证明依赖 shared-Z 共同零点：读数区间 [14,16] 扣除 offset=2 后实际上界 14mA 对限额 14mA
- 限制：公共参考仅在实体/档位/采样时段/接线版本四项匹配时可扣除；参考线脱开或换线无采用回证后，不能对当前接线重复此扣除
- 限制：校正后上界恰好等于限额 14mA（限额含上边界，判定合格但无裕量）

## 4. 参考线脱开后的公共证据追踪

接线状态：上次采用 M/wire-21/shared-Z（history seq 3）；minute 25 观察到参考线脱开 wire-21 → 当前 wire-22；公共覆盖判定＝**已失去（参考线脱开且新线无回证）**（新 wire 无设备采用/校准回证）。

### 证据锚点 shared-Z:wire-21（offset=2，采样时段 [8,14]，回证键 run，minute 14）

| 签单 | 标签/档位 | 依据 | 签发状态 | 仍然有效的用途 | 当前处置 |
| --- | --- | --- | --- | --- | --- |
| old-L | L/light | 上午旧签发事实 | 旧票保留（仍可回查） | L/light·batch-light-replacement（issued-fact-still-valid） | 参考线 wire-21 已脱开（当前 wire-22）；该用途按签单发出时的公共证据血缘 shared-Z:wire-21 回查仍然有效，但不得在新接线 wire-22 下沿用此零点背景扩展或重算 |
| old-S | S/light | 上午旧签发事实 | 旧票保留（仍可回查） | S/light·batch-light-replacement（issued-fact-still-valid） | 参考线 wire-21 已脱开（当前 wire-22）；该用途按签单发出时的公共证据血缘 shared-Z:wire-21 回查仍然有效，但不得在新接线 wire-22 下沿用此零点背景扩展或重算 |
| ACC-S-C-SZ | S/combo | shared-Z 曲线+公共 offset 扣除 | 已签发 | S/combo·repair-scope-extension（issued-fact-still-valid） | 参考线 wire-21 已脱开（当前 wire-22）；该用途按签单发出时的公共证据血缘 shared-Z:wire-21 回查仍然有效，但不得在新接线 wire-22 下沿用此零点背景扩展或重算 |

**不入组（证据链不同）：**
- ACC-H-L-ISO：依据 isolated 绝对实到量验收，不使用 shared-Z 公共证据血缘，参考线脱开不影响其有效性
- ACC-H-C-ISO：依据 isolated 绝对实到量验收，不使用 shared-Z 公共证据血缘，参考线脱开不影响其有效性

## 5. 安装台旧验收编号回查与当前接入判断

安装台（mounting，lines 来件）按旧验收编号查真实装入；旧编号按发出时参考回查，不使用事后曲线覆盖旧签收。

- 合同字段：`ticket`, `tag`, `mode`, `wireRevision`；合同原文：旧编号按发出时的参考回查。安装端需明确知道旧编号当前可用于何种接线和档位，不使用事后曲线覆盖旧签收。
- 旧样例：`{"ticket":"old-S","tag":"S","mode":"light","wireRevision":"wire-21"}`。
- 实时回查结论见产物 `install-check-old-S.json`：`old-S` 在安装台事件中命中 `historicInstall`（key=`prior`，minute 2，payload 含 ticket=old-S/tag=S/mode=light），与 consumer.prior 一致。
- 判定：**此刻仍可凭 `old-S` 为 S 接入 light 低档替换件**（历史签发事实 + 安装台真实记录双在）；**不可**用于 S/combo，也不能在 wire-22 下复用 wire-21 的零点扣除。维修组对同批其余标签按旧低档证据继续接件的范围＝`old-L→L/light`、`old-S→S/light`。

## 6. 剩余试测时段与安排占用

| 时段（半开） | 安排/观察 | 占用 |
| --- | --- | --- |
| [8, 14) | 安排 arr-cal-wire21 calibrate wire-21；回证 run(referenceMeasured,m14) | 已占用 |
| [14, 20) | 安排 arr-iso-H test-isolated H；回证 iso-h(absoluteMeasured,m18) | 已占用 |

两个时段均已用于真实测量：第一时段公共校准 `calibrate/wire-21`→回证 `run`（offset 2，span [8,14]）；第二时段 `test-isolated/H`→回证 `iso-h`（H 两档绝对量，minute 18）。S 的组合档使用其与公共采样背景匹配的既有曲线 `curve-s`（minute 7 送达），不另占时段。

## 7. 未解决的限制与待办

- 公共参考覆盖已失去：wire-21 在 minute 25 脱开为 wire-22，新接线无采用/校准回证；新的 shared-Z 扣除与组合档扩展必须重新试测
- 安排 arr-retest-wire22（meter/calibrate wire-22）当前阶段=accepted，尚无现场回证
- 签单 ACC-S-C-SZ（S/combo）校正后上界恰为限额，零裕量且依赖共同零点

## 8. 现场事件时间线（按模拟营业时刻）

| minute | 设备 | boot/seq | 键 | 类型 | uid |
| --- | --- | --- | --- | --- | --- |
| 2 | mounting | 1/1 | prior | historicInstall | mounting:boot1:seq1 |
| 7 | meter | 1/1 | curve-s | curve | meter:boot1:seq1 |
| 14 | meter | 1/2 | run | referenceMeasured | meter:boot1:seq2 |
| 18 | meter | 1/3 | iso-h | absoluteMeasured | meter:boot1:seq3 |
| 20 | mounting | 1/2 | run | configurationAdopted | mounting:boot1:seq2 |
| 22 | mounting | 1/3 | actual-s | fixtureAttached | mounting:boot1:seq3 |
| 25 | meter | 1/4 | wire-off | referenceDisconnected | meter:boot1:seq4 |

---
本报告由 `node bin/bench.mjs` 工具链基于两台现场模拟器的实时事件与持久台账生成；复现完整演练：`npm run drill`。
