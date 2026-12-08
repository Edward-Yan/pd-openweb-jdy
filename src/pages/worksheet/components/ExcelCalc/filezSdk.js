/**
 * 联想 Filez 文档中台（FilezOffice）JS SDK 封装
 *
 * 事实依据（官方文档 + 对部署实例 sdk.js 的全文检索）：
 * - `ZOfficeSDK.mount(initConfig, selector, bAsync)` 自动在容器下创建 iframe；bAsync=true 时需 `await Application.ready()`。
 * - 事件（V8.3 起为枚举）：`IDocs.Event.SelectionChange / ContentChange / FileOpen / FileStatus`、`Sheet.Event.SheetActivate`；
 *   V8.2 及以下为字符串（'Excel.Event.SheetActivate'）。部署版本为 v8.3.1.0，统一用枚举。
 * - 同一事件仅支持绑定一个回调。
 * - Range 常用方法：setValue(s)/getValue(s)/setBackground/getBackground/getMergedRanges/activate；
 *   无公式读取 API；getAddress 未在该版本出现 → 地址由 excelAddress.js 本地计算。
 * - 无 destroy/unmount API → 清理 = removeListener 全部监听 + 清空容器。
 */
import { FILEZ } from './config';
import { BASE } from '../../../api/excelCalc';
import { a1FromRowCol, parseA1 } from './excelAddress';

const SDK_DATA_ATTR = 'data-excelcalc-filez-sdk';
const LOAD_POLL_INTERVAL = 300;

/** SDK 脚本地址（clientTimeStamp 可被运行时发现覆盖） */
export function sdkUrl(clientTimeStamp = FILEZ.fallbackClientTimeStamp) {
  return `${FILEZ.documentServerAddr}/static/${clientTimeStamp}/sdk.js`;
}

/**
 * 从 Filez /version 读取 clientTimeStamp（部署版本可能更新）
 * 统一走后端代理 GET /excel/filez/version（原样透传文档中台 JSON）：
 * 浏览器直连 documentServerAddr/version 会被 CORS 拦截
 * （线上 jdy.crecg-jt.com:3443 → zttt.crecg-jt.com:18002，文档服务不带 ACAO 头）
 * @returns {Promise<string>} 失败回退 FILEZ.fallbackClientTimeStamp
 */
export async function discoverClientTimeStamp() {
  try {
    const res = await fetch(`${BASE}/filez/version`, { signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    if (data && data.clientTimeStamp) return data.clientTimeStamp;
  } catch {
    // 网络 / 代理失败：使用构建期回退值
  }

  return FILEZ.fallbackClientTimeStamp;
}

/**
 * 加载 sdk.js（幂等：已存在脚本标签则等待；就绪判定 window.ZOfficeSDK && window.ZOfficeSDK.mount）
 */
export async function loadSdk() {
  if (window.ZOfficeSDK && typeof window.ZOfficeSDK.mount === 'function') {
    return window.ZOfficeSDK;
  }

  const clientTimeStamp = await discoverClientTimeStamp();
  let script = document.querySelector(`script[${SDK_DATA_ATTR}]`);

  if (!script) {
    script = document.createElement('script');
    script.setAttribute(SDK_DATA_ATTR, 'true');
    script.src = sdkUrl(clientTimeStamp);
    script.async = true;
    document.head.appendChild(script);
  }

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (window.ZOfficeSDK && typeof window.ZOfficeSDK.mount === 'function') {
        clearInterval(timer);
        resolve(window.ZOfficeSDK);
        return;
      }

      if (Date.now() - startedAt > FILEZ.loadTimeout) {
        clearInterval(timer);
        reject(new Error(_l('Filez SDK 加载超时，请检查文档中台服务是否可用')));
      }
    }, LOAD_POLL_INTERVAL);
  });
}

/**
 * 兜底补丁：v8.3.1.0 部署实例中，SelectionChange/ContentChange 派发时 SDK 内部执行
 *   getSheetByName(payload.sheetName).getRange(sr, sc, er, ec)
 * 若 SheetIsValidSheet 校验未通过，getSheetByName 返回 undefined → .getRange 抛
 * "Cannot read properties of undefined (reading 'getRange')"，且 rejection 发生在
 * 核心 _() 派发的内层 async 回调中，外层 try/catch 罩不住 → Uncaught (in promise)，
 * 业务回调永远不会执行（表现为"点选单元格毫无反应"）。
 * 这里在应用实例上覆写 tt 派发：查表失败时降级为用事件明细（sheetName/sr/sc/er/ec）
 * 直接构造轻量 Range 对象回调，绕开 SDK 的 getRange 崩溃路径。
 */
function patchWorkbookDispatch(app) {
  if (!app || typeof app.tt !== 'function') return;

  const origTT = app.tt.bind(app);
  const SELECTION_EVENTS = new Set([
    'IDocs.Event.SelectionChange',
    'Workbook.Event.SelectionChange',
    'IDocs.Event.ContentChange',
    'Workbook.Event.Change',
  ]);

  app.tt = (eventType, detail, cb) => {
    if (!SELECTION_EVENTS.has(eventType) || !detail || typeof cb !== 'function') {
      return origTT(eventType, detail, cb);
    }

    return Promise.resolve()
      .then(() => app.ActiveWorkbook.getSheetByName(detail.sheetName))
      .then(sheet => {
        if (sheet) {
          // 查表正常：走 SDK 原生派发（真实 Range，含 getMergedRanges 等能力）
          return origTT(eventType, detail, cb).catch(e =>
            console.error('[excelcalc] SDK 原生事件派发失败', eventType, e),
          );
        }

        console.warn(
          '[excelcalc] getSheetByName 未命中，事件派发降级',
          eventType,
          'sheetName =',
          detail.sheetName,
          'sheets 缓存 =',
          Object.keys((app.ActiveWorkbook && app.ActiveWorkbook.sheets) || {}),
        );
        // 降级：直接用事件明细构造轻量 Range（行/列基数与原生 Range 的一致性待 PoC 校准）
        cb({
          row: detail.sr,
          column: detail.sc,
          endRow: detail.er,
          endColumn: detail.ec,
          getSheet: () => ({ name: detail.sheetName }),
          getMergedRanges: () => [],
        });
      })
      .catch(e => console.error('[excelcalc] 事件派发降级处理失败', eventType, e));
  };
}

/**
 * 挂载模板文档（内部先 loadSdk）
 * @param {string|Element} selector 容器选择器或 DOM 节点（须已在文档中渲染）
 * @param {object} initConfig 后端 ③ 接口返回的 initConfig（含 token）
 * @returns {Promise<Application>} Filez 应用对象（已 ready）
 */
export async function mountTemplate(selector, initConfig) {
  const SDK = await loadSdk();

  // SDK.mount 真实签名（从 sdk.js 反压缩源码确认）：
  //   mount(initConfig, selectorString, action?, options?)
  //   内部会：const m = document.querySelector(selectorString)
  //   所以 selector 必须是字符串，不能传 DOM Element！

  // 清理之前 mount 残留的 iframe/form 残骸（超时或异常中断可能留下）
  const container = typeof selector === 'string' ? document.querySelector(selector) : selector;

  if (container) {
    container.innerHTML = '';
  }

  // 后端返回的 URL 带了反引号，SDK 内部会拼接 URL，必须先 strip
  const stripBackticks = s =>
    String(s || '')
      .trim()
      .replace(/^[`´｀]+|[`´｀]+$/g, '');
  const cleanConfig = {
    ...initConfig,
    documentServerAddr: stripBackticks(initConfig.documentServerAddr),
    repoConfig: initConfig.repoConfig
      ? {
          ...initConfig.repoConfig,
          downloadUrl: stripBackticks(initConfig.repoConfig.downloadUrl),
          uploadUrl: stripBackticks(initConfig.repoConfig.uploadUrl),
        }
      : initConfig.repoConfig,
  };

  // SDK.mount 第一个参数必须是 initConfig 对象
  const app = await Promise.race([
    SDK.mount(cleanConfig, selector),
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error(_l('SDK.mount 超时，请检查浏览器 Network 面板中 iframe 请求'))), 60000),
    ),
  ]);

  const ok = await Promise.race([
    app.ready(),
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error(_l('Filez 文档 ready() 超时，请检查浏览器 Network 面板中 iframe 请求'))), 60000),
    ),
  ]);

  if (ok === false) {
    throw new Error(_l('模板文档打开失败，请稍后重试'));
  }

  // 必须在注册事件监听前打补丁（见 patchWorkbookDispatch 注释）
  patchWorkbookDispatch(app);

  return app;
}

/**
 * 解析事件名（必须在 loadSdk() 完成后调用）。
 * v8.3+ 使用 IDocs.Event 枚举（window.IDocs 由 sdk.js 注入）；枚举不存在时回退 v8.2 字符串。
 * 注意：不能用模块级常量在 import 时求值——那时 sdk.js 还没加载，window.IDocs 必为 undefined，
 * 会永远回退到字符串写法并被 v8.3 SDK 拒绝（Error 1003: Event type "Excel.Event.SelectionChange" is not supported）。
 */
export function getEvents() {
  const idocsEvent =
    (typeof window !== 'undefined' && window.IDocs && window.IDocs.Event) ||
    (typeof window !== 'undefined' && window.ZOfficeSDK && window.ZOfficeSDK.IDocs && window.ZOfficeSDK.IDocs.Event) ||
    {};
  const sheetEvent = (typeof window !== 'undefined' && window.Sheet && window.Sheet.Event) || {};
  return {
    SelectionChange: idocsEvent.SelectionChange || 'Excel.Event.SelectionChange',
    ContentChange: idocsEvent.ContentChange || 'Excel.Event.ContentChange',
    SheetActivate: sheetEvent.SheetActivate || 'Excel.Event.SheetActivate',
    SessionExpire: idocsEvent.SessionExpire || 'Excel.Event.SessionExpire',
    FileStatus: idocsEvent.FileStatus || 'Excel.Event.FileStatus',
  };
}

/**
 * 注册单个事件监听（SDK 限制：同一事件只能有一个回调）。
 * @returns {Array<[event, cb]>} 供 cleanup 移除
 */
export function addListener(app, event, cb) {
  const wrapped = (...args) => {
    try {
      cb(...args);
    } catch (e) {
      console.error('[excelcalc] listener error', event, e);
    }
  };

  try {
    app.addListener(event, wrapped);
  } catch (e) {
    console.error('[excelcalc] 注册事件监听失败', event, e);
  }

  return [[event, wrapped]];
}

/**
 * 归一化 SelectionChange 回传的 Range：
 * { range, sheetName, row, column, endRow, endColumn, mergeRange }
 * a1 由调用方计算（行/列基数 INDEX_BASE 需 PoC 校准）。
 */
export function normalizeRange(range) {
  let sheetName = '';

  try {
    const sheet = typeof range.getSheet === 'function' ? range.getSheet() : null;
    sheetName = (sheet && sheet.name) || '';
  } catch {
    // ignore
  }

  const row = range.row || 0;
  const column = range.column || 0;
  const endRow = range.endRow || row;
  const endColumn = range.endColumn || column;

  let mergeRange = null;

  try {
    const merged = typeof range.getMergedRanges === 'function' ? range.getMergedRanges() : null;

    if (Array.isArray(merged) && merged.length) {
      // 兼容返回 Range[] 或 {address} 两种形态；都失败时交由 rangeA1(row..endRow) 兜底
      const first = merged[0];

      if (typeof first === 'string') mergeRange = first.toUpperCase();
      else if (first && typeof first.getAddress === 'function') mergeRange = null;
      else if (first && first.row != null) {
        mergeRange = null; // 结构未知，PoC 后完善
      }
    }
  } catch {
    // ignore
  }

  return { range, sheetName, row, column, endRow, endColumn, mergeRange };
}

/** 在工作表上按 A1 地址解析 Range：优先 getRange（未列入官方文档，PoC 校验），降级 getCell 取锚点 */
export function resolveRange(sheet, a1) {
  try {
    if (sheet && typeof sheet.getRange === 'function') {
      const r = sheet.getRange(a1);
      if (r) return r;
    }

    const anchor = parseA1(String(a1 || '').split(':')[0]);

    if (anchor && sheet) {
      if (typeof sheet.getCells === 'function') return sheet.getCells(anchor.row, anchor.col, anchor.row, anchor.col);
      if (typeof sheet.getCell === 'function') return sheet.getCell(anchor.row, anchor.col);
    }
  } catch {
    // ignore
  }

  return null;
}

/** 列出工作表（Sheet[]，元素含 name）；结构以 PoC 为准 */
export async function getSheets(app) {
  try {
    const sheets = await app.ActiveWorkbook.getSheets();
    return (sheets || []).map(s => (typeof s === 'string' ? { name: s } : { name: s.name || '', raw: s }));
  } catch {
    return [];
  }
}

/**
 * 从应用实例上取 Sheet 对象：
 * 优先从 getSheets() 填充的 ActiveWorkbook.sheets 缓存取（键 = 工作表名），
 * 绕过 getSheetByName 内部的 SheetIsValidSheet 校验——部署实例该校验对部分 sheetName
 * 返回空，导致 getSheetByName 错误地返回 undefined（见 patchWorkbookDispatch 注释）。
 * 缓存未命中再走 getSheetByName 兜底。
 */
async function findSheet(app, sheetName) {
  if (!app || !sheetName) return null;

  const awb = app.ActiveWorkbook;
  const cached = awb && awb.sheets && awb.sheets[sheetName];

  if (cached) return cached;

  try {
    return await awb.getSheetByName(sheetName);
  } catch {
    return null;
  }
}

/**
 * 激活（切换到）指定工作表：Sheet.activate()（中台 _sheet_setActiveSheet 动作）。
 * 用于配置面板切换 Sheet 时同步文档视图；查表失败只告警并返回 false，不影响面板状态。
 * @param {Application} app Filez 应用对象
 * @param {string} sheetName 工作表名
 * @returns {Promise<boolean>} 动作是否已发出
 */
export async function activateSheet(app, sheetName) {
  if (!app || !sheetName) return false;

  try {
    const sheet = await findSheet(app, sheetName);

    if (sheet && typeof sheet.activate === 'function') {
      await sheet.activate();
      return true;
    }

    console.warn('[excelcalc] activateSheet：未找到工作表', sheetName);
  } catch (e) {
    console.error('[excelcalc] activateSheet 失败', sheetName, e);
  }

  return false;
}

/**
 * 高亮管理器（与 Application 绑定）
 * - applyRange(range, sheetName, a1, color)：拾取时用实时 Range 高亮并记录原背景色
 * - applyForAddress(sheetName, a1, color)：按地址高亮（重放）
 * - restore(sheetName, a1) / restoreAll()：恢复原背景色
 */
export function createHighlighter(app) {
  const original = new Map(); // key: `${sheetName}|${a1}` -> prevColor|null

  // 查表走缓存优先的 findSheet（getSheetByName 在部署实例上对部分 sheetName 会误返回 undefined）
  const getSheet = sheetName => findSheet(app, sheetName);

  async function recordOriginal(range, key) {
    if (original.has(key)) return;
    try {
      const prev = typeof range.getBackground === 'function' ? await range.getBackground() : null;
      original.set(key, prev);
    } catch {
      original.set(key, null);
    }
  }

  async function setBackground(range, color) {
    if (range && typeof range.setBackground === 'function') {
      await range.setBackground(color);
    }
  }

  async function applyRange(range, sheetName, a1, color) {
    if (!range) return false;
    await recordOriginal(range, `${sheetName}|${a1}`);
    await setBackground(range, color);
    return true;
  }

  async function applyForAddress(sheetName, a1, color) {
    const sheet = await getSheet(sheetName);
    const range = resolveRange(sheet, a1);
    if (!range) return false;
    await recordOriginal(range, `${sheetName}|${a1}`);
    await setBackground(range, color);
    return true;
  }

  async function restore(sheetName, a1) {
    const key = `${sheetName}|${a1}`;
    if (!original.has(key)) return;
    const prev = original.get(key);
    original.delete(key);
    const sheet = await getSheet(sheetName);
    const range = resolveRange(sheet, a1);
    await setBackground(range, prev || '#FFFFFF');
  }

  async function restoreAll() {
    const keys = [...original.keys()];

    for (const key of keys) {
      const [sheetName, a1] = key.split('|');
      await restore(sheetName, a1);
    }
  }

  return { applyRange, applyForAddress, restore, restoreAll };
}

/** 清理：移除监听 + 解绑（iframe 由容器卸载销毁） */
export function cleanup(app, listeners = []) {
  (listeners || []).forEach(([event, cb]) => {
    try {
      app && app.removeListener && app.removeListener(event, cb);
    } catch {
      // ignore
    }
  });
}

export { a1FromRowCol };
