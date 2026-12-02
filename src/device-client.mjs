// field-sim.mjs 的工作台客户端：对接测台(meter, object wire)与安装台(mounting, lines wire)。
// 关键韧性：
//  - 命令请求号幂等：相同 id+动作+对象重试返回 200 原状态；同 id 不同签名 409。
//  - 事件按 boot 代次游标分页；设备重启后旧 boot 请求 409 并带新 boot，调用方切换代次重放。
//  - lines 格式每行是 [seq,kind,key,minute,payload] 的 NDJSON。

export class DeviceHttpError extends Error {
  constructor(message, { status, body = null, url = null } = {}) {
    super(message);
    this.name = 'DeviceHttpError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

export class BootGenerationError extends DeviceHttpError {
  constructor(message, { currentBoot, body = null } = {}) {
    super(message, { status: 409, body });
    this.name = 'BootGenerationError';
    this.currentBoot = currentBoot;
  }
}

export class FieldDeviceClient {
  /**
   * @param {string} baseUrl 例如 http://127.0.0.1:43405
   * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} [options]
   */
  constructor(baseUrl, options = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  setBaseUrl(url) {
    this.baseUrl = String(url).replace(/\/+$/, '');
  }

  async #request(path, { method = 'GET', body = undefined, accept } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(this.baseUrl + path, {
        method,
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(accept ? { accept } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if (error.name === 'AbortError') throw new DeviceHttpError(`设备请求超时：${path}`, { status: 0, url: this.baseUrl + path });
      throw new DeviceHttpError(`无法连接设备 ${this.baseUrl}${path}：${error.message}`, { status: 0, url: this.baseUrl + path });
    } finally {
      clearTimeout(timer);
    }
    const text = await response.text();
    let parsed = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
    }
    if (!response.ok) {
      if (response.status === 409 && path.startsWith('/events') && parsed?.boot !== undefined) {
        throw new BootGenerationError(`事件代次已过期：请求 boot 与设备当前 boot=${parsed.boot} 不一致`, { currentBoot: parsed.boot, body: parsed });
      }
      throw new DeviceHttpError(`设备 ${path} 返回 ${response.status}：${typeof parsed === 'object' ? (parsed?.error ?? JSON.stringify(parsed)) : text}`, {
        status: response.status, body: parsed, url: this.baseUrl + path,
      });
    }
    return { status: response.status, json: parsed, text, contentType: response.headers.get('content-type') ?? '' };
  }

  async device() {
    const { json } = await this.#request('/device');
    return json; // {source,role,boot,tail,wire,commands}
  }

  /**
   * 读取一页事件。自动兼容 object / lines 两种来件格式。
   * @returns {Promise<{boot:number, wire:string, records:Array<{seq,key,minute,kind,payload}>, rawLines?:string[]}>}
   */
  async events({ boot, after = 0, limit = 16 } = {}) {
    if (!Number.isSafeInteger(boot) || boot < 1) throw new Error('events 需要当前 boot 代次');
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('after 必须是非负整数');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 16) throw new Error('limit 必须在 1..16');
    const query = new URLSearchParams({ boot: String(boot), after: String(after), limit: String(limit) });
    const { json, text, contentType } = await this.#request(`/events?${query}`);
    if (json && Array.isArray(json.records)) {
      return { boot: json.boot ?? boot, wire: 'object', records: json.records };
    }
    // lines 格式：每行 [seq,kind,key,minute,payload]
    const records = [];
    const rawLines = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      rawLines.push(trimmed);
      const row = JSON.parse(trimmed);
      const [seq, kind, key, minute, payload] = row;
      records.push({ seq, kind, key, minute, payload });
    }
    return { boot, wire: contentType.includes('ndjson') ? 'lines' : 'lines', records, rawLines };
  }

  /** 分页拉取某代次 after 之后的全部事件（每页至多 16；after 是日志的零基下标）。 */
  async allEvents({ boot, after = 0 } = {}) {
    const collected = [];
    let cursor = after;
    for (let page = 0; page < 64; page += 1) {
      const page_result = await this.events({ boot, after: cursor, limit: 16 });
      collected.push(...page_result.records);
      if (page_result.records.length < 16) return { records: collected, wire: page_result.wire };
      cursor += page_result.records.length;
    }
    throw new Error('事件分页超过 64 页，疑似游标异常');
  }

  /**
   * 提交动作请求。新请求 202 phase=accepted；相同请求重试 200 原状态；
   * 同 id 不同动作/对象由调用方按 409 处理。
   */
  async postCommand({ id, verb, subject }) {
    const { status, json } = await this.#request('/commands', { method: 'POST', body: { id, verb, subject } });
    return { status, record: json };
  }

  async commands() {
    const { json } = await this.#request('/commands');
    return json.records ?? [];
  }

  /** 演练面板：重送/送出一条准备好的现场报告（属于演练输入，不是业务受理）。 */
  async panelReport({ key, command = undefined }) {
    const body = command !== undefined ? { key, command } : { key };
    const { status, json } = await this.#request('/panel/report', { method: 'POST', body });
    return { status, row: json };
  }

  /** 演练面板：重启设备，开启新 boot 并清空事件序号（已接受动作与回证绑定保留）。 */
  async panelReboot() {
    const { status, json } = await this.#request('/panel/reboot', { method: 'POST', body: {} });
    return { status, boot: json.boot };
  }
}

/**
 * 带代次恢复的事件同步器：遇到 409 boot 过期时，重新读 /device 获取新 boot，
 * 从序号 0 重新拉取，并把代次变化交给调用方记录。
 */
export async function syncEventsAcrossBoots(client, { knownBoot, after = 0, onBootChange = null } = {}) {
  let boot = knownBoot;
  try {
    const page = await client.allEvents({ boot, after });
    return { boot, ...page, bootChanged: false };
  } catch (error) {
    if (error instanceof BootGenerationError) {
      const fresh = await client.device();
      const newBoot = fresh.boot;
      onBootChange?.({ oldBoot: boot, newBoot });
      const page = await client.allEvents({ boot: newBoot, after: 0 });
      return { boot: newBoot, ...page, bootChanged: true, device: fresh };
    }
    throw error;
  }
}
