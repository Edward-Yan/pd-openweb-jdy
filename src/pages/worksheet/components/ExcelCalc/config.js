/**
 * 明道云自定义 EXCEL 计算 — 前端常量与按钮工厂
 *
 * 说明：模板表 id / 所属应用 id 由后端从执行应用配置表读取（GET /excel/template-tables），
 * 前端不再硬编码；此处仅保留模板表内字段的控件 id。
 */
import { getCachedExcelAppConfig } from 'src/api/excelCalc';

/** 配置 JSON 结构版本（TemplateConfigJson v1 扁平 schema） */
export const CONFIG_VERSION = 1;

/** 输入单元格高亮色（黄） */
export const COLOR_INPUT = '#FFF2AB';
/** 输出单元格高亮色（绿） */
export const COLOR_OUTPUT = '#E2F0D9';

/**
 * 允许作为输入映射的明道云控件类型（输入映射：打开填写时把数据记录字段值回填到单元格）
 * 2 文本 / 3 电话 / 6 数值 / 8 金额 / 15 日期 / 16 日期时间 / 29 关联记录（回填关联记录显示名）/ 36 检查框
 */
export const INPUT_CONTROL_TYPES = [2, 3, 6, 8, 15, 16, 29, 36];
/** 允许作为输出映射的控件类型：2 文本 / 6 数值 / 8 金额 */
export const OUTPUT_CONTROL_TYPES = [2, 6, 8];

/**
 * 联想 Filez 文档中台（FilezOffice v8.3.1.0，私有化部署）
 * - documentServerAddr: 访问文档服务器的地址（含 /docs 前缀），传入 initConfig
 * - SDK 脚本：`${documentServerAddr}/static/${clientTimeStamp}/sdk.js`
 * - clientTimeStamp 优先运行时从 `${documentServerAddr}/version` 读取，失败回退 fallbackClientTimeStamp
 */
export const FILEZ = {
  documentServerAddr: 'https://zttt.crecg-jt.com:18002/docs',
  fallbackClientTimeStamp: '20260920082512',
  /** initConfig token 有效期（秒），Filez 建议 10 分钟 */
  tokenTtlSeconds: 600,
  /** 三方应用 id（repoConfig.id），与 Filez 管理控制台配置及后端 filez.repo-config-id 保持一致 */
  repoId: 'calculation-excel',
};

/** 注入到记录详情头部的按钮标识（btnId 与 type 必须唯一，且不能是 custom_button） */
export const CONFIG_BUTTON_ID = 'jdy_excelcalc_config';
/** 「填写数据」按钮标识（opType=excel 的数据表记录详情注入） */
export const FILL_BUTTON_ID = 'jdy_excelcalc_fill';

/**
 * 「填写数据」完成标记：行内名为「数据状态」的单选（type 11）控件。
 * 仅当数据表建立了此列、该字段在当前视图可见且状态为空（未处理）时才显示「填写数据」按钮
 * （见 shouldShowFillButton）；状态为「完成输入」/「数据锁定」即隐藏；改名需同步此处。
 */
export const FILL_LOCK_CONTROL_NAME = '数据状态';

/**
 * 「激励系数」非空校验（仅工资核算简表生效）：登记名精确等于 FILL_COEFF_REQUIRED_WORKSHEET_NAME
 * 的数据表，行内「激励系数」（type 6）为空时不显示「填写数据」按钮（见 isCoefficientFilled）；
 * 改名需同步此处。
 */
export const FILL_COEFF_CONTROL_NAME = '激励系数';
export const FILL_COEFF_REQUIRED_WORKSHEET_NAME = '工资核算简表';

/**
 * 「填写数据」按钮是否显示：行内存在「数据状态」单选控件、该字段在当前视图可见且状态为空才显示。
 * 字段未建立 / 在视图中被隐藏 / 状态为「完成输入」或「数据锁定」（该行填写完成或已锁定）→ 不显示。
 * @param {Array} controls 工作表控件列表（SheetContext.controls）
 * @param {object} row 网格行数据（键 = controlId）
 * @param {Array} hidedControlIds 当前视图隐藏字段 id 列表（view.controls）
 * @returns {boolean} true = 显示按钮
 */
/**
 * 单选行值解析为「选中的选项值列表」：
 * 明道云内部行数据（GetFilterRows）会把数组型字段序列化为 JSON 字符串（空值 = "[]"，
 * 选中 = "[\"<选项Key>\"]"），并兼容 真数组 / 对象包装 / 纯文本（Key 或显示名）形态。
 */
function parseSelectedValues(raw) {
  if (raw === undefined || raw === null) return [];
  let v = raw;

  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return [];
    if (t.startsWith('[') || t.startsWith('{')) {
      try {
        v = JSON.parse(t);
      } catch (e) {
        return [t];
      }
    } else {
      return [t];
    }
  }

  if (!Array.isArray(v)) v = [v];
  return v
    .map(item => {
      if (item && typeof item === 'object') {
        const s = item.value ?? item.Value ?? item.name ?? item.Name ?? item.sid ?? item.Sid ?? item.key ?? item.Key;
        return s === undefined || s === null ? '' : String(s).trim();
      }

      return String(item).trim();
    })
    .filter(Boolean);
}

export function shouldShowFillButton(controls, row, hidedControlIds = []) {
  if (!row || !Array.isArray(controls)) return false;
  const lockControl = controls.find(
    c => c.type === 11 && String(c.controlName || '').trim() === FILL_LOCK_CONTROL_NAME,
  );
  if (!lockControl || (hidedControlIds || []).includes(lockControl.controlId)) return false;
  // 业务语义：数据状态为空 = 未处理（可填写）；非空（完成输入/数据锁定/未来新状态）= 停止填写。
  // 注意：前端 controls 的 options 可能为滞后缓存（含已删选项、缺新增选项），不要依赖选项枚举判定。
  const selected = parseSelectedValues(row[lockControl.controlId]);
  return selected.length === 0;
}

/**
 * 行内「激励系数」是否非空：字段不存在视为通过（不拦截）；undefined/null/'' 视为空，0 是有效值。
 * @returns {boolean} true = 通过（不因系数为空而隐藏按钮）
 */
export function isCoefficientFilled(controls, row) {
  if (!row || !Array.isArray(controls)) return true;
  const coeffControl = controls.find(
    c => c.type === 6 && String(c.controlName || '').trim() === FILL_COEFF_CONTROL_NAME,
  );
  if (!coeffControl) return true;
  const value = row[coeffControl.controlId];
  return !(value === undefined || value === null || value === '');
}

/**
 * 网格视图行尾操作列的「填写数据」注入按钮：
 * 应用配置缓存（进应用时预加载）命中 opType=excel 且 worksheetId 匹配才注入，否则返回 null。
 * 登记名精确等于 FILL_COEFF_REQUIRED_WORKSHEET_NAME 的表附加 requireCoeffCheck 标记
 * （行内「激励系数」为空时隐藏按钮，见 OperateButtons 过滤逻辑）。
 * onClick 由 OperateButtons 的 type 分支处理（打开 FillDataDialog）。
 */
export function getExcelCalcGridFillButton(appId, worksheetId) {
  const cached = getCachedExcelAppConfig(appId);
  const hit = ((cached && cached.config) || []).find(e => e.opType === 'excel' && e.worksheetId === worksheetId);
  if (!hit) return null;
  const requireCoeffCheck = hit.worksheetName === FILL_COEFF_REQUIRED_WORKSHEET_NAME;
  return buildFillButton(() => {}, { requireCoeffCheck });
}

/**
 * 网格视图行尾操作列的「配置模板」注入按钮：
 * 同 getExcelCalcGridFillButton，命中 opType=template 才注入，否则返回 null。
 * onClick 由 OperateButtons 的 type 分支处理（打开 ExcelCalcConfigDialog）。
 */
export function getExcelCalcGridConfigButton(appId, worksheetId) {
  const cached = getCachedExcelAppConfig(appId);
  const hit = ((cached && cached.config) || []).find(e => e.opType === 'template' && e.worksheetId === worksheetId);
  if (!hit) return null;
  return buildConfigButton(() => {});
}

/**
 * 网格视图行尾操作列的 ExcelCalc 注入按钮集合：
 * 每张表按 opType 至多注入一个按钮（模板表 → 配置模板 / 数据表 → 填写数据）。
 * 供 OperateButtons（渲染）与 SheetView（列宽计算）共用，保证两处一致。
 */
export function getExcelCalcGridButtons(appId, worksheetId) {
  const configButton = getExcelCalcGridConfigButton(appId, worksheetId);
  if (configButton) return [configButton];
  const fillButton = getExcelCalcGridFillButton(appId, worksheetId);
  return fillButton ? [fillButton] : [];
}

/**
 * 构建「填写数据」按钮对象（注意事项同 buildConfigButton）。
 * @param {Function} onClick
 * @param {object} [extra] 附加标记（如 requireCoeffCheck：行内激励系数为空时隐藏按钮）
 */
export function buildFillButton(onClick, extra = {}) {
  return {
    btnId: FILL_BUTTON_ID,
    type: FILL_BUTTON_ID,
    name: _l('填写数据'),
    icon: 'custom_actions',
    color: 'var(--color-primary)',
    showAsPrimary: false,
    onClick,
    ...(extra.requireCoeffCheck ? { requireCoeffCheck: true } : {}),
  };
}

/**
 * 构建「配置模板」按钮对象
 * 注意：
 * - 必须带 btnId，否则 CustomButtonsAutoWidth.buildItems 会丢弃该按钮；
 * - type 不能是 'custom_button' / undefined，否则 CustomButtons.handleButtonClick 会走 triggerCustomBtn，onClick 不触发。
 * @param {Function} onClick
 */
export function buildConfigButton(onClick) {
  return {
    btnId: CONFIG_BUTTON_ID,
    type: CONFIG_BUTTON_ID,
    name: _l('配置模板'),
    icon: 'custom_actions',
    color: 'var(--color-primary)',
    showAsPrimary: false,
    onClick,
  };
}
