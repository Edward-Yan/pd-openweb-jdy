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
 * 2 文本 / 3 电话 / 6 数值 / 8 金额 / 15 日期 / 16 日期时间 / 36 检查框
 */
export const INPUT_CONTROL_TYPES = [2, 3, 6, 8, 15, 16, 36];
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
 * 网格视图行尾操作列的「填写数据」注入按钮：
 * 应用配置缓存（进应用时预加载）命中 opType=excel 且 worksheetId 匹配才注入，否则返回 null。
 * onClick 由 OperateButtons 的 type 分支处理（打开 FillDataDialog）。
 */
export function getExcelCalcGridFillButton(appId, worksheetId) {
  const cached = getCachedExcelAppConfig(appId);
  const hit = ((cached && cached.config) || []).find(
    e => e.opType === 'excel' && e.worksheetId === worksheetId,
  );
  if (!hit) return null;
  return buildFillButton(() => {});
}

/**
 * 构建「填写数据」按钮对象（注意事项同 buildConfigButton）。
 * @param {Function} onClick
 */
export function buildFillButton(onClick) {
  return {
    btnId: FILL_BUTTON_ID,
    type: FILL_BUTTON_ID,
    name: _l('填写数据'),
    icon: 'custom_actions',
    color: 'transparent',
    showAsPrimary: false,
    onClick,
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
    color: 'transparent',
    showAsPrimary: false,
    onClick,
  };
}
