/**
 * 后端（excel-calculator）接口根地址。
 *
 * 线上由 nginx 将 https://zttt.crecg-jt.com/excelapi/ 反代到后端服务（路径去掉 /excelapi 前缀），
 * 当前本地联调直连本地后端 http://localhost:8787（后端 WebConfig 已放行 /excel/** 跨域）。
 * 与后端 @RequestMapping("/excel") 对齐：最终请求形如 {BASE}/template-config、{BASE}/filez/initconfig。
 */
const API_BASE = 'https://zttt.crecg-jt.com/excelapi/';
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
   * 模板配置读取：GET /excel/template-config
   * （后端 ExcelConfigController#getTemplateConfig；templateRowId 可为空，仅按 appId 定位）
   * @param {object} args { appId, templateRowId? }
   * @returns {Promise<{exists: boolean, configRowId: string|null, appId: string, appName: string,
   *   templateWorksheetId: string, templateRowId: string, templateName: string,
   *   calculationTableId: string, configJson: string|null}>}
   *   exists=false 表示尚未配置；configJson 为完整配置 JSON 字符串，前端自行 JSON.parse
   */
  getTemplateConfig(args, options = {}) {
    return request('GET', '/template-config', args, options);
  },

  /**
   * 模板配置保存（upsert：已有记录则更新，无则新增）：POST /excel/template-config
   * （后端 ExcelConfigController#saveTemplateConfig，body 为 TemplateConfigRequest）
   * @param {object} args { appId, templateWorksheetId, templateRowId, configJson,
   *   appName?, templateName?, calculationTableId? }
   * @returns {Promise<object>} TemplateConfigResponse（结构同 getTemplateConfig）
   */
  saveTemplateConfig(args, options = {}) {
    return request('POST', '/template-config', args, options);
  },

  /**
   * 应用登记的模板表查询：GET /excel/template-tables?appId=
   * @param {object} args { appId }
   * @returns {Promise<object>} AppTemplateTablesResponse
   */
  listTemplateTables(args, options = {}) {
    return request('GET', '/template-tables', args, options);
  },

  /**
   * 触发计算并回填：POST /excel/calculate（body: CalculateRequest）
   * @param {object} args { appId, dryRun? }
   * @returns {Promise<object>} CalculationResult
   */
  calculate(args, options = {}) {
    return request('POST', '/calculate', args, options);
  },

  /**
   * 单行计算并回填：POST /excel/calculate/row（body: CalculateRowRequest）
   * 已配置的计算表保存行记录后调用，后端按模板公式重算输出列并直接回填该行；
   * 未配置的表后端静默跳过（worksheetsProcessed=0），前端无需预判。
   * appId 可省略：只传 worksheetId 时后端按执行应用配置表反查。
   * @param {object} args { worksheetId, rowId, appId?, dryRun? }
   * @returns {Promise<{appId: string, templateFile: string, dryRun: boolean,
   *   worksheetsProcessed: number, rowsProcessed: number, rowsUpdated: number,
   *   rowsFailed: number, details: Array}>}
   */
  calculateRow(args, options = {}) {
    return request('POST', '/calculate/row', args, options);
  },

  /**
   * Filez initConfig 签发：GET /excel/filez/initconfig
   * （后端 FilezController：@RequestMapping("/excel/filez") + @GetMapping("/initconfig")）
   * @param {object} args { worksheetId, rowId }
   *   docId 即模板记录 rowId，后端按 rowId 自查附件并拼回调下载地址；
   *   userId/displayName/email 无实际作用（后端 defaultUser 兜底），不传
   * @returns {Promise<{initConfig: object}>} initConfig 含 token/documentServerAddr/repoConfig/meta 等
   */
  getFilezInitConfig(args, options = {}) {
    return request('GET', '/filez/initconfig', args, options);
  },
};

export default excelCalcApi;

/**
 * 行保存成功后触发单行计算回填（供 worksheetAjax.updateWorksheetRow 在保存成功后调用）。
 *
 * fire-and-forget：不阻塞、不影响保存流程的返回值；
 * 后端对未配置为计算表的 worksheetId 静默跳过（worksheetsProcessed=0），无副作用；
 * 计算失败（接口异常或 rowsFailed>0）时 toast 提醒——数据本身已保存成功，仅输出列未同步。
 * 计算结果由后端直接写库，当前打开的网格/表单不会自动刷新。
 * @param {object} args updateWorksheetRow 的入参（用到 worksheetId / rowId）
 * @param {Promise} savePromise 保存接口的 Promise（仅在 resolve 后触发计算）
 */
export function triggerRowCalculate(args, savePromise) {
  if (!args || !args.worksheetId || !args.rowId) return;

  Promise.resolve(savePromise)
    .then(() => {
      return excelCalcApi
        .calculateRow({ worksheetId: args.worksheetId, rowId: args.rowId })
        .then(res => {
          const detail = res && res.details && res.details[0] && res.details[0].rows && res.details[0].rows[0];
          const error = detail && detail.error;

          if ((res && res.rowsFailed > 0) || error) {
            alert(_l('数据已保存，但同步计算输出失败：%0', error || _l('请检查模板计算配置')), 2);
          }
        })
        .catch(err => {
          console.warn('[excelcalc] 单行计算同步失败', args.worksheetId, args.rowId, err);
          alert(_l('数据已保存，但同步计算输出失败：%0', (err && err.message) || _l('请稍后重试')), 2);
        });
    })
    .catch(() => {
      // 保存本身失败：静默放弃，不追加计算相关提示
    });
}

export { BASE };
