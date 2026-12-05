/**
 * 明道云自定义 EXCEL 计算 — 前端常量与按钮工厂
 *
 * 说明：所有 ID 来自《明道云自定义EXCEL计算开发文档（修订版）》§4 平台现状核查。
 */

/** 「EXCEL模板」工作表 */
export const TEMPLATE_WORKSHEET_ID = '6b07a7c4160f982d0f0bbb47';
export const TEMPLATE_APP_ID = 'c3b19d5f-4013-40f7-add3-135ad82febd9';
/** 模板表字段：模板名称（文本） */
export const TEMPLATE_TITLE_CONTROL_ID = '6b07a7c4160f982d0f0bbb48';
/** 模板表字段：模板附件（附件，仅 xlsx） */
export const TEMPLATE_ATTACHMENT_CONTROL_ID = '6b07a7c4160f982d0f0bbb4a';

/** 配置 JSON 结构版本 */
export const CONFIG_VERSION = 1;

/** 输入单元格高亮色（黄） */
export const COLOR_INPUT = '#FFF2AB';
/** 输出单元格高亮色（绿） */
export const COLOR_OUTPUT = '#E2F0D9';

/**
 * 允许作为输入映射的明道云控件类型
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
  /** loadSdk 轮询等待全局对象的最长时间（ms） */
  loadTimeout: 15000,
  /** initConfig token 有效期（秒），Filez 建议 10 分钟 */
  tokenTtlSeconds: 600,
  /** 三方应用 id（repoConfig.id），与 Filez 管理控制台配置及后端 filez.repo-config-id 保持一致 */
  repoId: 'calculation-excel',
};

/** 注入到记录详情头部的按钮标识（btnId 与 type 必须唯一，且不能是 custom_button） */
export const CONFIG_BUTTON_ID = 'jdy_excelcalc_config';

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
