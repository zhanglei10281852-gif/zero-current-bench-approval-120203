# 批位功耗曲线的共享零点与验收工位改排

仓库提供本地演练的合成资料与 Node.js 22 资料检查入口。

## 资料协议

读数单位毫安，各限额都包含上边界。`shared-Z` 的绝对参考有效时同批读数共用一个偏差。`isolated` 使用台架的一只绝对参考，只覆盖实到记录中的单个标签及档位。换线事实按位置和设备采用回证生效。 读数区间的上下界包含仪器偏差。`offset` 是读数比实际量高出的值。同一份公共参考对实体、实际档位、采样时段和接线版本都匹配时才可扣除。原签发事实仍可按发出时的参考回查。

剩余两个试测时段。公共校准占第一时段，公共方式的组合态验证占第二时段。两个隔离试测分别测一个实体的低档和组合档。另一个标签 S 已有与公共采样时段匹配的两档曲线。维修组在安装前要核验当时使用的参考线和当前接线是否仍兼容。

`ask` 和 `wireReport` 是外部请求、观察。安排和实到不能由收到请求自动产生。状态区间的开始包含、结束不含。

## 启动资料检查

在项目目录依次运行以下命令。测试覆盖输入目录、可移植启动与格式错误。

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

## 现场接口

参见 [现场模拟器接口](field-link.md)。两台设备各用独立的状态文件，各自的上报资料及沿用的下游单据字段位于 `inputs/`。`npm test` 包含模拟器回环测试。

## 验收工作台工具（Node.js 22，零外部依赖）

`bin/bench.mjs` 是对接两台模拟器的验收工具链，`src/` 是可复用的领域与设备层，`scripts/run-drill.mjs` 是完整工作日演练。所有金额/电流单位与边界规则严格按上文协议实现：

- 读数区间上下界含仪器偏差；`actual = reading - offset`（offset 必须落在仪表 `offsetRange`）。
- 限额含上边界：校正后上界 `<= limit` 即合格（`S/combo` 校正上界恰为 14，判合格但零裕量）。
- `shared-Z` 公共偏差只有在 **实体 / 实际档位 / 采样时段 / 接线版本** 四项匹配时才扣除；`isolated` 绝对量只对记录中真正跑过的标签与档位成立。
- 换线事实按设备采用回证生效：观察到 `referenceDisconnected` 但新接线无采用/校准回证时，公共覆盖判为 `lost`；历史签单仍按发出时参考回查，范围冻结。
- 台账 `records/ledger.json` 原子写入、按 `source:boot:seq` 幂等去重；设备重启换代（旧 boot 事件 409）与进程断线重启后，命令记录/回证仍可查询。

### 一键完整演练（推荐先跑）

```sh
npm run drill -- --out records
# 或 node scripts/run-drill.mjs --out records
```

脚本会用独立状态文件启动 `station-a`（测台）与 `station-b`（安装台），按剧本完成：导入 `case.json/consumer.json` 既有事实 → 提交 `calibrate/wire-21`、`test-isolated/H`、安装台 `adopt/H`、`attach/S` 四个真实安排 → 面板送达 `curve-s/run/iso-h/prior/run/actual-s/wire-off` 报告 → 在校准请求已接受后杀掉测台进程并同状态接回（验证恢复定位）→ 收集、签单、安装关联、脱开追踪、`old-S` 安装台回查、wire-22 复测 accepted-only 恢复 → 生成报告与 35 项自检。退出码非 0 表示自检失败。

产物（`records/`）：

| 文件 | 内容 |
| --- | --- |
| `report.md` | 中文工程师报告：决策结论、限额证明矩阵（绝对证明 vs 共同零点依赖）、每张签单的仪表版本/接线/点亮区间绑定、公共证据追踪、旧票回查、时段占用、未解决限制、时间线 |
| `tickets/<编号>.json` | 每张签单的独立签单文件（含绑定、评估、证据 uid、用途与限制），领取方可持单/用 `bench ticket <编号>` 查档 |
| `status.json` | 同一状态模型的机器可读版（矩阵、签单、追踪、决策、时段） |
| `ledger.json` | 持久台账：安排、跨 boot 观察、既有事实、签单、接线状态、核查记录 |
| `trace-shared.json` | `shared-Z:wire-21` 血缘下 `old-L`/`old-S`/`ACC-S-C-SZ` 各自仍有效的用途；H 的两张 isolated 签单明确排除 |
| `install-check-old-S.json` | 实时查安装台 lines 事件命中 `historicInstall(old-S)` 后的当前可接入判定 |
| `recover-cal.json` / `recover-iso-H.json` / `recover-retest-wire22.json` | 断线重连后各请求到达的阶段与物理动作 |
| `selfcheck.json` / `endpoints.json` / `sim-state/` | 自检结果、本次回环地址、两台设备状态文件 |

本次演练的业务结论：新展柜 **H** 的 light=8≤9、combo=13≤14 由 isolated 绝对量证明，签发 `ACC-H-L-ISO`、`ACC-H-C-ISO`，不依赖共同零点，可在 minute 24 前持单实装（安装台回证 `configurationAdopted`）；维修批 **S** 凭旧票 `old-S` 与同批 **L** 的 `old-L` 继续作为低档替换件；S 组合档扩展 `ACC-S-C-SZ` 经公共 offset=2 校正后贴限额合格但依赖 shared-Z，minute 25 参考线脱开（wire-21→wire-22）后该血缘不再覆盖新用途，已签事实与 `install-S22` 实装链保留可追。

### 手工对接已启动的模拟器

先按 [field-link.md](field-link.md) 启动两台设备（端口传 `0` 时读标准输出首行的 URL），然后：

```sh
# 1) 初始化台账并导入 inputs/ 既有事实（旧票 old-L/old-S、M 采用 wire-21/shared-Z）
node bin/bench.mjs init --dir work

# 2) 读仪表曲线
node bin/bench.mjs curves

# 3) 计量员提交真实试测安排（请求号稳定、可幂等重试）
node bin/bench.mjs arrange meter calibrate wire-21 --id cal-wire21 --purpose 公共校准 \
  --dir work --meter-url http://127.0.0.1:PORT_A
node bin/bench.mjs arrange meter test-isolated H --id iso-H \
  --dir work --meter-url http://127.0.0.1:PORT_A
# 领取方/安装台安排
node bin/bench.mjs arrange mounting adopt H --id adopt-H --dir work --mounting-url http://127.0.0.1:PORT_B
node bin/bench.mjs arrange mounting attach S --id attach-S --dir work --mounting-url http://127.0.0.1:PORT_B

# 4) 演练面板送达现场报告（由台架面板操作方执行；也可用内置 panel 入口）
node bin/bench.mjs panel meter run --command cal-wire21 --dir work --meter-url $A
node bin/bench.mjs panel meter iso-h --command iso-H --dir work --meter-url $A
node bin/bench.mjs panel mounting prior --dir work --mounting-url $B
node bin/bench.mjs panel mounting run --command adopt-H --dir work --mounting-url $B
node bin/bench.mjs panel mounting actual-s --command attach-S --dir work --mounting-url $B
node bin/bench.mjs panel meter wire-off --dir work --meter-url $A

# 5) 收集实到 → 签验收 → 关联安装事实 → 出报告
node bin/bench.mjs collect all --dir work --meter-url $A --mounting-url $B
node bin/bench.mjs sign --dir work
node bin/bench.mjs link --dir work
node bin/bench.mjs status --dir work        # 写 work/report.md 与 work/status.json

# 6) 脱开追踪 / 旧编号回查 / 断线恢复
node bin/bench.mjs trace --dir work
node bin/bench.mjs install-check --ticket old-S --dir work --mounting-url $B
node bin/bench.mjs recover --request cal-wire21 --device meter --dir work --meter-url $A
```

所有查询命令支持 `--json`；URL 也可用环境变量 `BENCH_METER_URL`、`BENCH_MOUNT_URL` 或台账中已注册的地址。`panel` 是 field-link 规定的演练面板入口，不属于业务受理；安排只能由 `arrange` 提交，实到只能由 `collect` 从设备事件摄取，二者不会互相自动产生。

### 测试

```sh
npm test
```

包含原有资料检查与模拟器回环测试，以及新增的 `bench-domain.test.mjs`（边界/匹配/接线/追踪纯规则，13 项）和 `bench-integration.test.mjs`（真实模拟器上的 lines/boot 409/重启恢复、CLI 全流程、drill 子进程产物断言，3 项）。
