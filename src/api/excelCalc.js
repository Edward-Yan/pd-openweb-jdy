/**
 * 后端（excel-calculator）接口根地址。
 *
 * 线上由 nginx 将 https://zttt.crecg-jt.com/excelapi 反代到后端服务（路径去掉 /excelapi 前缀），
 * 当前本地联调直连本地后端 http://localhost:8787（后端 WebConfig 已放行 /excel/** 跨域）。
 * 与后端 @RequestMapping("/excel") 对齐：最终请求形如 {BASE}/template-config、{BASE}/filez/initconfig。
 */
const API_BASE = 'https://zttt.crecg-jt.com/excelapi';
// const API_BASE = 'http://localhost:8787';
const BASE = `${API_BASE}/excel`;

/**
 * 统一响应：{ code: 0, data, message }
 */
function parseResult(res) {
  if (res && typeof res === 'object' && 'code' in res) {
    if (res.code !== 0) {
      const error = new Error(res.message || res.msg || _l('请求失败'));
      error.code = res.code;
      error.data = res;
      throw error;
    }

    return res.data;
  }

  // 兼容明道云原生契约 { state, data, exception }
  if (res && typeof res === 'object' && 'state' in res) {
    if (res.state !== 1) {
      const error = new Error(res.exception || _l('请求失败'));
      error.code = res.state;
      throw error;
    }

    return res.data;
  }

  return res;
}

function normalizeError(err) {
  if (err instanceof Error) return Promise.reject(err);
  const data = (err && err.data) || err || {};
  const reason = data.message || data.msg || data.exception || (err && err.statusText);
  const error = new Error(reason ? `${_l('请求失败')}：${reason}` : _l('请求失败'));
  error.code = data.code || data.state;
  error.status = err && err.status;
  error.data = data;
  return Promise.reject(error);
}

function request(method, path, args, options = {}) {
  return mdyAPI('', '', args || {}, {
    ...options,
    silent: true,
    customParseResponse: true,
    ajaxOptions: {
      type: method,
      url: `${BASE}${path}`,
    },
  })
    .then(parseResult)
    .catch(normalizeError);
}

const excelCalcApi = {
  /**
   * 模板配置读取（PAGS 新架构）：GET /excel/template-config
   * 读取模板记录上的 configJson 隐藏字段；未配置时 exists=false。
   * @param {object} args { appId, worksheetId, rowId }
   * @returns {Promise<{exists: boolean, appId: string, worksheetId: string, rowId: string,
   *   configJson: string|null}>} configJson 为 TemplateConfigJson v1 schema 字符串
   */
  getTemplateConfig(args, options = {}) {
    return request('GET', '/template-config', args, options);
  },

  /**
   * 模板配置保存（PAGS 新架构）：POST /excel/template-config
   * 校验 schema（含数据表关联 dataAppId/dataWorksheetId）后，覆盖写回当前模板记录的 configJson 字段。
   * @param {object} args { appId, worksheetId, rowId, configJson }
   * @returns {Promise<{exists: true, appId, worksheetId, rowId, configJson}>}
   */
  saveTemplateConfig(args, options = {}) {
    return request('POST', '/template-config', args, options);
  },

  /**
   * 应用配置查询（PAGS 新架构）：GET /excel/app-config
   * 后端按 appId（去连字符归一化）读应用配置表，返回按钮分流与配对信息；
   * 未登记/配置非法时后端报错，前端据此降级为不注入按钮。
   * @param {object} args { appId }
   * @returns {Promise<{appId: string, config: Array<{
   *   worksheetId: string, worksheetName?: string, opType: 'excel'|'template',
   *   templateWorksheetId?: string }>}>}
   */
  getExcelAppConfig(args, options = {}) {
    return request('GET', '/app-config', args, options);
  },

  /**
   * Filez initConfig 签发（PAGS 新架构）：GET /excel/filez/initconfig
   * 回调 URL 携带 worksheetId 上下文：/excel/filez/{worksheetId}/{rowId}/content
   * @param {object} args { appId, worksheetId, rowId, mode? }
   *   mode=template（默认，模板表记录编辑）/ fill（数据表记录填写，无附件时回退关联模板附件）
   * @returns {Promise<{initConfig: object}>} initConfig 含 token/documentServerAddr/repoConfig/meta 等
   */
  getFilezInitConfig(args, options = {}) {
    return request('GET', '/filez/initconfig', args, options);
  },

  /**
   * 绑定模板记录：POST /excel/filez/bind-template
   * 将数据记录的关联字段指向所选模板记录（FillDataDialog 模板下拉兜底时调用）。
   * @param {object} args { appId, worksheetId, rowId, templateRowId, templateWorksheetId? }
   *   templateWorksheetId：所选模板记录所在表（可选，用于精确匹配关联字段）
   * @returns {Promise<{bound: true}>}
   */
  bindFilezTemplate(args, options = {}) {
    return request('POST', '/filez/bind-template', args, options);
  },

  /**
   * 数据记录的模板关联上下文：GET /excel/filez/template-context
   * FillDataDialog 模板下拉兜底时确定「在哪个应用查哪张模板表的记录」。
   * @param {object} args { appId, worksheetId, rowId }
   * @returns {Promise<{templateWorksheetId: string, templateAppId: string, sid: string|null}>}
   */
  getTemplateContext(args, options = {}) {
    return request('GET', '/filez/template-context', args, options);
  },

  /**
   * Filez 保存回调状态：GET /excel/filez/save-status
   * 返回该记录附件最近一次被保存回调覆盖的时间（epoch ms，从未保存过返回 0）。
   * FillDataDialog 关闭前据此等待「保存回调产生的新附件落库稳定」，进而把
   * 最新附件引用合并进网格（行快照不保证携带，见 FillDataDialog.waitAttachmentStable）。
   * @param {object} args { worksheetId, docId }
   * @returns {Promise<{lastSavedAt: number}>}
   */
  getFilezSaveStatus(args, options = {}) {
    return request('GET', '/filez/save-status', args, options);
  },

  /**
   * 上报填写会话的人员列字段显示名：POST /excel/filez/save-meta
   * 保存回调替换附件时按「附件名-人员显示名」重命名附件文件。
   * 打开填写弹框时由 FillDataDialog 在输入回填阶段上报（值为关联记录控件的显示名）。
   * @param {object} args { worksheetId, rowId, personName }
   * @returns {Promise<{stashed: boolean}>}
   */
  stashSavePersonName(args, options = {}) {
    return request('POST', '/filez/save-meta', args, options);
  },
};

export default excelCalcApi;

export { BASE };

/**
 * 应用配置缓存（PAGS 新架构）：进入应用时预加载一次（WorkSheet 挂载），记录详情打开时
 * 命中缓存不再发请求。缓存 key 为 recordbase.appId 原值；读取失败/未登记缓存为 null，
 * 避免重复请求。
 */
const excelAppConfigCache = new Map(); // appId -> AppMetaConfig | null
const excelAppConfigPromises = new Map(); // appId -> Promise

/**
 * 预加载应用配置（幂等：同 appId 只发一次请求）。
 * @param {string} appId recordbase.appId（原值，不做归一化——后端负责归一化）
 * @returns {Promise<{appId: string, config: Array}|null>} 失败/未登记返回 null
 */
export function preloadExcelAppConfig(appId) {
  if (!appId) return Promise.resolve(null);
  if (excelAppConfigPromises.has(appId)) {
    return excelAppConfigPromises.get(appId);
  }

  const promise = excelCalcApi
    .getExcelAppConfig({ appId })
    .then(res => {
      excelAppConfigCache.set(appId, res || null);
      return res || null;
    })
    .catch(err => {
      console.warn('[excelcalc] 应用配置读取失败', appId, err);
      excelAppConfigCache.set(appId, null);
      return null;
    });
  excelAppConfigPromises.set(appId, promise);
  return promise;
}

/** 同步读取已缓存的应用配置；未加载/加载失败返回 null。 */
export function getCachedExcelAppConfig(appId) {
  return (appId && excelAppConfigCache.get(appId)) || null;
}
