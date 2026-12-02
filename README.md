# 批位功耗曲线的共享零点与验收工位改排

读数为合成微单位。mean 只表示采集窗的状态量，zeroId 为报告实际使用的零点。setupAck 只有收到命令，adopted 为实配。

资料目录 inputs 包含 case.json。资料入口只检查文件和 JSON 外层格式。

## 本地运行

使用 Node.js 22 和 npm 安装锁定环境、检查资料并运行测试。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

可向检查入口传入另一个资料目录。输出包含相对文件名及字节数，错误会附上文件名。
