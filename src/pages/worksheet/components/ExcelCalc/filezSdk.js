/**
 * 联想 Filez 文档中台（FilezOffice）JS SDK 封装
 *
 * 事实依据（官方文档 + 对部署实例 sdk.js 的全文检索）：
 * - `ZOfficeSDK.mount(initConfig, selector, bAsync)` 自动在容器下创建 iframe；bAsync=true 时需 `await Application.ready()`。
 * - 事件（V8.3 起为枚举）：`IDocs.Event.SelectionChange / ContentChange / FileOpen / FileStatus`、`Sheet.Event.SheetActivate`；
 *   V8.2 及以下为字符串（'Excel.Event.SheetActivate'）。部署版本为 v8.3.1.0，统一用枚举。
 * - 同一事件仅支持绑定一个回调。
 * - Range 常用方法：setValue(s)/getValue(s)/getShowValue(s)/setBackground/getBackground/getMergedRanges/activate；
 *   getValue 返回公式原文，getShowValue 才返回公式计算后的显示值（sdk.js 源码确认，bShowValue 开关）；
 *   无公式读取 API；getAddress 未在该版本出现 → 地址由 excelAddress.js 本地计算。
 * - 无 destroy/unmount API → 清理 = removeListener 全部监听 + 清空容器。
 */
import { BASE } from 'src/api/excelCalc';
import { FILEZ } from './config';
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

  // 不设加载超时：SDK 未就绪时持续轮询等待（文档中台响应慢时不中断加载，由调用方的 mount 超时兜底）
  return new Promise(resolve => {
    const timer = setInterval(() => {
      if (window.ZOfficeSDK && typeof window.ZOfficeSDK.mount === 'function') {
        clearInterval(timer);
        resolve(window.ZOfficeSDK);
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

  // 不设 mount/ready 超时：文档中台响应慢时持续等待，不中断打开流程
  const app = await SDK.mount(cleanConfig, selector);

  const ok = await app.ready();

  if (ok === false) {
    throw new Error(_l('模板文档打开失败，请稍后重试'));
  }

  // 兜底：确保 SDK 创建的 iframe 撑满容器（不依赖外部 less 的 iframe 规则命中）
  if (container) {
    const iframe = container.querySelector('iframe');

    if (iframe) {
      Object.assign(iframe.style, { width: '100%', height: '100%', border: '0', display: 'block' });
    }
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

/**
 * 在工作表上按 A1 地址解析 Range。
 * 部署版 sdk.js 中 Sheet.getRange 的签名为 (startRow, startColumn, endRow, endColumn)——数字、
 * 1 基数（与 SelectionChange 事件 detail 的 sr/sc 同基数，见 patchWorkbookDispatch 内
 * getSheetByName(...).getRange(sr, sc, er, ec) 的 SDK 内部调用），不支持 A1 字符串入参。
 */
export function resolveRange(sheet, a1) {
  const anchor = parseA1(String(a1 || '').split(':')[0]);
  if (!anchor || !sheet) return null;

  try {
    if (typeof sheet.getRange === 'function') {
      const r = sheet.getRange(anchor.row, anchor.col, anchor.row, anchor.col);
      if (r) return r;
    }

    if (typeof sheet.getCells === 'function') return sheet.getCells(anchor.row, anchor.col, anchor.row, anchor.col);
    if (typeof sheet.getCell === 'function') return sheet.getCell(anchor.row, anchor.col);
  } catch {
    // ignore
  }

  return null;
}

/** 宽松解析 getValue 返回形态：原始值 / {value} / {values:[[v]]} / [[v]] / {text} */
function unwrapCellValue(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) {
    const first = raw[0];
    return unwrapCellValue(Array.isArray(first) ? first[0] : first);
  }

  if ('value' in raw) return unwrapCellValue(raw.value);
  if ('values' in raw) return unwrapCellValue(raw.values);
  if ('text' in raw) return unwrapCellValue(raw.text);
  return null;
}

/**
 * 解析单元格 Range（含查表兜底）。
 * 配置弹框挂载时会调 getSheets 预热缓存，填写弹框不调 → findSheet 两路都落空时
 * 拉一次工作表列表填充缓存并重查，仍未命中按名匹配原始 Sheet 对象
 * （getSheetByName 对部分 sheetName 误返回 undefined，见 findSheet 注释）。
 * @returns {Promise<{sheet: Sheet|null, range: Range|null}>}
 */
async function resolveCellRange(app, sheetName, a1) {
  let sheet = await findSheet(app, sheetName);
  if (!sheet) {
    const sheets = await getSheets(app);
    sheet = await findSheet(app, sheetName);
    if (!sheet && sheets.length) {
      const hit = sheets.find(s => s.name === sheetName);
      sheet = (hit && hit.raw) || null;
    }
    if (!sheet && sheets.length) {
      console.warn('[excelcalc] 工作表未找到：', sheetName, '文件实际工作表：', sheets.map(s => s.name));
    }
  }
  return { sheet, range: resolveRange(sheet, a1) };
}
/**
 * 读取单元格当前值（编辑器内存值，未保存的编辑也可读）。
 * SDK 调用可能挂起，带 5s 超时；失败/超时返回 null（调用方跳过该映射）。
 * @param {Application} app Filez 应用对象
 * @param {string} sheetName 工作表名
 * @param {string} a1 单元格地址（输出映射锚点）
 * @returns {Promise<*>} 单元格值
 */
export async function readCellValue(app, sheetName, a1) {
  try {
    const { range } = await resolveCellRange(app, sheetName, a1);

    if (!range || typeof range.getValue !== 'function') {
      console.warn('[excelcalc] readCellValue：未找到单元格或不支持 getValue', sheetName, a1);
      return null;
    }

    // 取公式计算后的显示值：部署版 getValue() 发 bShowValue=false 返回公式原文（如 '=SUM(I4:I11)'），
    // getShowValue() 才返回计算后的显示值（sdk.js 源码确认）；无 getShowValue 时降级 getValue
    const readPromise =
      typeof range.getShowValue === 'function' ? range.getShowValue() : range.getValue();
    const raw = await Promise.race([
      Promise.resolve(readPromise),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`读取单元格 ${a1} 超时`)), 5000)),
    ]);

    return unwrapCellValue(raw);
  } catch (e) {
    console.warn('[excelcalc] 读取单元格值失败：', sheetName, a1, e);
    return null;
  }
}

/**
 * 写入单元格值（输入映射回填：数据记录字段值 → Excel，未保存即入编辑器内存）。
 * setValue 可能挂起，带 5s 超时；失败/超时返回 false（调用方跳过该映射，不阻塞打开）。
 * @param {Application} app Filez 应用对象
 * @param {string} sheetName 工作表名
 * @param {string} a1 单元格地址（输入映射锚点）
 * @param {*} value 写入值（number/string/boolean）
 * @returns {Promise<boolean>} 是否写入成功
 */
export async function writeCellValue(app, sheetName, a1, value) {
  try {
    const { range } = await resolveCellRange(app, sheetName, a1);

    if (!range || typeof range.setValue !== 'function') {
      console.warn('[excelcalc] writeCellValue：未找到单元格或不支持 setValue', sheetName, a1);
      return false;
    }

    await Promise.race([
      Promise.resolve(range.setValue(value)),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`写入单元格 ${a1} 超时`)), 5000)),
    ]);
    return true;
  } catch (e) {
    console.warn('[excelcalc] 写入单元格值失败：', sheetName, a1, e);
    return false;
  }
}

/**
 * 显式保存文档（关闭填写弹框时调用）：
 * 触发 Filez 保存 → 编辑器 POST uploadUrl → 后端保存回调同步替换记录附件。
 *
 * 部署实例（v8.3.1.0）对程序化保存不回 FileStatus 事件（实测 app.save() 永不 resolve、
 * 监听收不到事件），无法可靠观测保存完成 → 发出保存指令后固定等待 waitMs 再销毁
 * iframe：给小文件「上传 + 后端替换」留出时间（上传中途销毁会中断保存，导致末次
 * 编辑丢失），也不明显拖慢关闭。附件 fileId 的最终收敛由 FillDataDialog 关闭后的
 * 轮询合并保证（convergeAttachmentAfterClose）。
 *
 * @param {Application} app Filez 应用对象
 * @returns {Promise<boolean>} 固定等待后恒为 true（保存结果不可观测，失败不阻塞关闭）
 */
export function saveDocument(app, { waitMs = 2500 } = {}) {
  if (!app) return Promise.resolve(false);
  Promise.resolve(typeof app.save === 'function' ? app.save() : null).catch(e =>
    console.warn('[excelcalc] 触发文档保存失败：', e),
  );
  return new Promise(resolve => setTimeout(() => resolve(true), waitMs));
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
 * - applyRange(range, sheetName, a1, color)：拾取时用实时 Range 高亮并跟踪
 * - applyForAddress(sheetName, a1, color)：按地址高亮（重放）
 * - restore(sheetName, a1) / restoreAll()：还原为白色（不还原模板原有底色）
 * - untrack(sheetName, a1)：从跟踪中移除（删除映射时调用方先用实时 Range 写白色）
 */
export function createHighlighter(app) {
  // key: `${sheetName}|${a1}` -> Range（拾取时的实时引用，仅用于还原为白色）
  // 缓存旧 Range 的 setBackground 可能挂起并阻塞 SDK 事件派发链，故所有 SDK 调用均带超时保护
  const highlighted = new Map();

  // 查表走缓存优先的 findSheet（getSheetByName 在部署实例上对部分 sheetName 会误返回 undefined）
  const getSheet = sheetName => findSheet(app, sheetName);

  // SDK 调用超时保护：挂起的调用不阻塞后续事件派发
  function withTimeout(promise, ms = 3000, tag = 'SDK 调用') {
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`${tag} 超时(${ms}ms)`)), ms)),
    ]);
  }

  async function setBackground(range, color) {
    if (range && typeof range.setBackground === 'function') {
      await withTimeout(range.setBackground(color));
    }
  }

  function track(range, sheetName, a1) {
    if (range) highlighted.set(`${sheetName}|${a1}`, range);
  }

  async function applyRange(range, sheetName, a1, color) {
    if (!range) return false;
    track(range, sheetName, a1);
    await setBackground(range, color);
    return true;
  }

  async function applyForAddress(sheetName, a1, color) {
    const sheet = await getSheet(sheetName);
    const range = resolveRange(sheet, a1);
    if (!range) return false;
    track(range, sheetName, a1);
    await setBackground(range, color);
    return true;
  }

  /** 从跟踪中移除（删除映射时调用方先用实时 Range 写白色）。 */
  function untrack(sheetName, a1) {
    highlighted.delete(`${sheetName}|${a1}`);
  }

  /** 用调用方传入的实时 Range 写背景色（超时保护）。 */
  function setBackgroundOn(range, color) {
    return setBackground(range, color);
  }

  async function restore(sheetName, a1) {
    const key = `${sheetName}|${a1}`;
    let range = highlighted.get(key);
    highlighted.delete(key);
    if (!range) {
      const sheet = await getSheet(sheetName);
      range = resolveRange(sheet, a1);
    }

    await setBackground(range, '#FFFFFF');
  }

  async function restoreAll() {
    const entries = [...highlighted.entries()];
    highlighted.clear();

    for (const [, range] of entries) {
      try {
        await setBackground(range, '#FFFFFF');
      } catch (e) {
        console.warn('[excelcalc] 清除高亮失败：', e);
      }
    }
  }

  return { applyRange, applyForAddress, restore, restoreAll, untrack, setBackgroundOn };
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
