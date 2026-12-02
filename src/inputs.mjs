// 读取演练资料：inputs/case.json（工作日计划与既有现场事实）、
// inputs/consumer.json（安装台沿用单据字段与旧样例）、两台设备资料。
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BUNDLED_INPUTS = join(REPO_ROOT, 'inputs');

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function loadInputs(inputsDir = BUNDLED_INPUTS) {
  const dir = resolve(inputsDir);
  const [caseFile, consumer, stationA, stationB] = await Promise.all([
    readJson(join(dir, 'case.json')),
    readJson(join(dir, 'consumer.json')),
    readJson(join(dir, 'station-a.json')),
    readJson(join(dir, 'station-b.json')),
  ]);
  if (!caseFile?.limits || !caseFile?.tags || !Array.isArray(caseFile?.slots)) {
    throw new Error('case.json 缺少 limits/tags/slots 协议字段');
  }
  return {
    inputsDir: dir,
    case: caseFile,
    consumer,
    stations: {
      meter: { file: join(dir, 'station-a.json'), config: stationA },
      mounting: { file: join(dir, 'station-b.json'), config: stationB },
    },
  };
}

/** 设备资料里各报告键的索引（演练面板可送的报告）。 */
export function reportIndex(stationConfig) {
  return new Map(Object.entries(stationConfig.reports ?? {}).map(([key, report]) => [key, report]));
}
