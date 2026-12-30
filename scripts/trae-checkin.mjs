#!/usr/bin/env node
/**
 * trae-checkin —— Trae CN 每日签到领积分（不依赖任何 npm 包）。
 *
 * 凭据来源（优先级从高到低）：
 *   1. 环境变量 TRAE_TOKEN —— 明文 Cloud-IDE-JWT，兜底/调试用；
 *   2. Trae 本地登录态 —— 读 storage.json 里的 iCubeAuthInfo://icube.cloudide，
 *      用 byteCrypto（AES-128-CBC + SHA-512 派生密钥）自行解密。
 * 设备头取自 aha/TinyStorage 的 aha.device.device_id，同样需要解密。
 *
 * 用法：
 *   node scripts/trae-checkin.mjs            # 查状态，未签到则领取
 *   node scripts/trae-checkin.mjs --status   # 只查状态，不领取
 *   node scripts/trae-checkin.mjs --force    # 忽略当日去重，强制再查一次
 *   node scripts/trae-checkin.mjs --json     # 输出原始 JSON
 *
 * 退出码：0 = 成功（含今日已签到），1 = 失败。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash, createDecipheriv } from 'node:crypto';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = String(process.env.FREE_TIER_HOME || '').trim() || join(homedir(), '.free-tier');
const STATE_PATH = join(DATA_DIR, 'trae-checkin.json');

const UG_API = process.env.TRAE_UG_API || 'https://api.trae.cn';
const STORAGE_JSON = process.env.TRAE_STORAGE
  || join(process.env.APPDATA || '', 'Trae CN', 'User', 'globalStorage', 'storage.json');
const AHA_STORAGE = process.env.TRAE_AHA_STORAGE
  || join(process.env.APPDATA || '', 'Trae CN', 'aha', 'TinyStorage');

// ── byteCrypto 常量（从 Trae main.js 逆向提取，勿改） ──
const SYE = Uint8Array.from([82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251, 124, 227, 57, 130, 155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203, 84, 123, 148, 50, 166, 194, 35, 61, 238, 76, 149, 11, 66, 250, 195, 78, 8, 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73, 109, 139, 209, 37]);
const NYE = Uint8Array.from([31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95, 96, 81, 127, 169, 25, 181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239, 160, 224, 59, 77, 174, 42, 245, 176, 200, 235, 187, 60, 131, 83, 153, 97, 23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99, 85, 33, 12, 125]);
const KEY_LEN = 32;      // 密文头之后紧随的随机 key 长度
const PREFIX_LEN = 64;   // 明文前 64 字节是 SHA-512 校验
const VERSION_LEN = 6;   // 头 6 字节版本标识（t[0]=116, t[1]=99, t[2]=5…）

const sha512 = (b) => createHash('sha512').update(b).digest();

function xorTable(n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) out[i] = SYE[i] ^ NYE[i];
  return out;
}

function deriveKey(key) {
  const buf = new Uint8Array(64 + 64);
  buf.set(sha512(key), 0);
  buf.set(xorTable(64), 64);
  const c = sha512(Buffer.from(buf));
  return { aesKey: Buffer.from(c.subarray(0, 16)), iv: Buffer.from(c.subarray(16, 32)) };
}

function decryptBlob(b64) {
  const buf = Buffer.from(b64, 'base64');
  const key = buf.subarray(VERSION_LEN, VERSION_LEN + KEY_LEN);
  const { aesKey, iv } = deriveKey(key);
  const dec = createDecipheriv('aes-128-cbc', aesKey, iv);
  dec.setAutoPadding(true);
  const out = Buffer.concat([dec.update(buf.subarray(VERSION_LEN + KEY_LEN)), dec.final()]);
  const want = sha512(out.subarray(PREFIX_LEN)).subarray(0, PREFIX_LEN);
  if (!want.equals(out.subarray(0, PREFIX_LEN))) throw new Error('byteCrypto 校验失败（存储格式可能已变）');
  return out.subarray(PREFIX_LEN).toString('utf8');
}

// ── 读取本地登录态 ──
function readToken() {
  const env = (process.env.TRAE_TOKEN || '').trim();
  if (env !== '') return { token: env, source: 'env:TRAE_TOKEN', user: null };
  if (!existsSync(STORAGE_JSON)) throw new Error('找不到 Trae 登录态：' + STORAGE_JSON);
  const j = JSON.parse(readFileSync(STORAGE_JSON, 'utf8'));
  const raw = j['iCubeAuthInfo://icube.cloudide'];
  if (typeof raw !== 'string' || raw === '') throw new Error('storage.json 缺少 iCubeAuthInfo://icube.cloudide');
  const user = JSON.parse(decryptBlob(raw));
  if (!user?.token) throw new Error('解密结果没有 token 字段');
  return { token: user.token, source: 'storage.json', user };
}

function readDeviceId() {
  const env = (process.env.TRAE_DEVICE_ID || '').trim();
  if (env !== '') return env;
  try {
    const j = JSON.parse(readFileSync(AHA_STORAGE, 'utf8'));
    const blob = j?.tiny_storage_data?.['aha.device.device_id'];
    if (typeof blob === 'string' && blob !== '') {
      // 解密出来是 JSON：{ device_id_str, install_id_str, uuid, version }
      const decoded = decryptBlob(blob);
      try {
        const meta = JSON.parse(decoded);
        if (meta?.device_id_str) return String(meta.device_id_str);
      } catch { /* 非 JSON 就原样返回 */ }
      return decoded;
    }
  } catch { /* 读不到就返回空，请求仍能发，只是少一个头 */ }
  return '';
}

// ── 业务日（北京时间），用于当日去重 ──
function businessDay(date = new Date()) {
  const t = date.getTime() + 8 * 3600 * 1000;
  return new Date(t).toISOString().slice(0, 10);
}

function readState() {
  try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); } catch { return { days: {} }; }
}
function saveState(state) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch { /* 记账失败不影响签到 */ }
}

// ── HTTP ──
async function post(path, body, headers) {
  const resp = await fetch(UG_API + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? { req_source: 1 }),
    signal: AbortSignal.timeout(30000),
  });
  const text = await resp.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: resp.status, ok: resp.ok, json };
}

function buildHeaders(token, deviceId) {
  const h = {
    'content-type': 'application/json',
    authorization: 'Cloud-IDE-JWT ' + token,
  };
  if (deviceId) h['x-device-id'] = deviceId;
  return h;
}

// ── 主流程 ──
const args = new Set(process.argv.slice(2));
const onlyStatus = args.has('--status');
const force = args.has('--force');
const asJson = args.has('--json');

async function main() {
  const { token, user } = readToken();
  const deviceId = readDeviceId();
  const headers = buildHeaders(token, deviceId);
  const today = businessDay();

  const state = readState();
  // 当日去重只认服务端确认过的 checked_in，不认「claim 返回 200」——避免把没真正
  // 到账的请求当成已完成，导致一整天都不再重试。
  if (!force && !onlyStatus && state.days?.[today]?.confirmed === true) {
    const out = { ok: true, skipped: true, day: today, reason: '今日已签到（本地去重）', credits: state.days[today].credits ?? null };
    return out;
  }

  // 1) 查状态
  const st = await post('/trae/api/v2/ug/checkin_credits/status', { req_source: 1 }, headers);
  if (!st.ok) throw Object.assign(new Error('status 请求失败: ' + st.status), { detail: st.json });
  // 响应是扁平结构：{ checked_in, code, credits, did_checked_in, enable, extra_credits, message }
  const stData = st.json ?? {};
  const enable = stData.enable;
  if (enable === false) {
    return { ok: false, skipped: true, day: today, reason: stData.message || '签到功能不可用', code: stData.code, userId: user?.userId ?? null };
  }

  if (stData.checked_in === true) {
    state.days ??= {};
    state.days[today] = { confirmed: true, credits: stData.credits ?? null, at: new Date().toISOString() };
    saveState(state);
    return { ok: true, day: today, alreadyCheckedIn: true, credits: stData.credits ?? null, extraCredits: stData.extra_credits ?? null, userId: user?.userId ?? null };
  }

  if (onlyStatus) {
    return { ok: true, day: today, checkedIn: false, enable, credits: stData.credits ?? null, userId: user?.userId ?? null };
  }

  // 2) 领取
  const cl = await post('/trae/api/v2/ug/checkin_credits/claim', { req_source: 1 }, headers);
  if (!cl.ok) throw Object.assign(new Error('claim 请求失败: ' + cl.status), { detail: cl.json });
  const clData = cl.json ?? {};

  // 3) 领取后复核：以服务端状态为准，确认是否真的签到成功。
  const again = await post('/trae/api/v2/ug/checkin_credits/status', { req_source: 1 }, headers);
  const agData = again.json ?? {};
  const ok2 = agData.checked_in === true;
  state.days ??= {};
  state.days[today] = { confirmed: ok2, credits: agData.credits ?? null, at: new Date().toISOString() };
  saveState(state);
  return {
    ok: ok2,
    day: today,
    claimed: true,
    confirmed: ok2,
    credits: agData.credits ?? null,
    extraCredits: agData.extra_credits ?? null,
    code: clData.code ?? null,
    message: ok2 ? (clData.message ?? null) : (clData.message || 'claim 返回 200 但服务端未记为已签到'),
    userId: user?.userId ?? null,
  };
}

try {
  const out = await main();
  if (asJson) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    const parts = [out.day];
    if (out.alreadyCheckedIn) parts.push('今日已签到');
    else if (out.claimed) parts.push('签到成功');
    else if (out.skipped) parts.push('跳过：' + out.reason);
    if (out.credits !== null && out.credits !== undefined) parts.push('积分 ' + out.credits);
    if (out.extraCredits !== null && out.extraCredits !== undefined) parts.push('额外 ' + out.extraCredits);
    if (out.userId) parts.push('uid ' + out.userId);
    console.log((out.ok ? '[OK] ' : '[WARN] ') + parts.join(' · '));
  }
  process.exit(out.ok || out.skipped ? 0 : 1);
} catch (error) {
  const msg = String(error?.message ?? error);
  if (asJson) console.log(JSON.stringify({ ok: false, error: msg, detail: error?.detail ?? null }, null, 2));
  else console.log('[FAIL] ' + msg + (error?.detail ? ' ' + JSON.stringify(error.detail) : ''));
  process.exit(1);
}
