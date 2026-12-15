import _ from 'lodash';
import { VIEW_CONFIG_RECORD_CLICK_ACTION } from 'src/utils/domain/worksheet/constants';

/** 打开记录中指定链接控件保存的合法外部地址。 */
function openLinkFromRecord(linkControlId, record = {}) {
  if (!linkControlId) return;

  const link = record[linkControlId];

  if (link && /^(https?|ftp):\/\/[^\s/$.?#].[^\s]*$/i.test(link.replace(/\? /, ''))) {
    window.open(link);
  }
}

/**
 * 自定义菜单 iframe 弹框钩子（由 Preview.jsx 挂载）
 * hook 签名：{ enabled: boolean, onRowClick: (row) => void }
 *
 * 尝试通过 iframe 弹框拦截记录点击（网页端 / 移动端共用）。
 * @param {object} row - 行数据（含 rowid）
 * @returns {boolean} 是否已拦截（true 时调用方应跳过默认打开逻辑）
 */
export const tryIframeHookIntercept = row => {
  const iframeHook = window.__CUSTOM_PAGE_IFRAME_HOOK__;

  if (iframeHook?.enabled && _.isFunction(iframeHook.onRowClick)) {
    iframeHook.onRowClick(row);
    return true;
  }

  return false;
};

/** 根据视图点击行为打开记录详情或记录中的链接。 */
export const handleRecordClick = (view, row, openRecord = () => {}) => {
  // 自定义菜单 iframe 弹框钩子：由 Preview.jsx 挂载
  if (tryIframeHookIntercept(row)) {
    return;
  }

  const clickType = _.get(view, 'advancedSetting.clicktype') || VIEW_CONFIG_RECORD_CLICK_ACTION.OPEN_RECORD;

  if (clickType === VIEW_CONFIG_RECORD_CLICK_ACTION.OPEN_RECORD) {
    openRecord();
  } else if (clickType === VIEW_CONFIG_RECORD_CLICK_ACTION.OPEN_LINK) {
    openLinkFromRecord(_.get(view, 'advancedSetting.clickcid'), row);
  }
};
