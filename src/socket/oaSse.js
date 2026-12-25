import _ from 'lodash';
import {
  getOaCountKey,
  isOaCountMenuPage,
  isOaRelatedAppAsync,
} from 'src/pages/customPage/components/WidgetContent/menuClickConfig';
import { emitter } from 'src/utils/common';

export const OA_SSE_COUNTS_EVENT = 'OA_SSE_COUNTS';
/** countUpdate 且当前在 OA 数量菜单时，通知刷新表格 */
export const OA_SSE_COUNT_UPDATE_EVENT = 'OA_SSE_COUNT_UPDATE';

const SSE_HOST = 'https://zttt.crecg-jt.com';
const SSE_TIMEOUT_MS = 600000;

let currentAppId = null;
let syncToken = 0;
let oaCounts = null;
/** 侧栏当前选中的数量菜单上下文（含发文/收文父级名，供刷新判断） */
let oaActiveCountSheet = null;

/** 从当前路由解析 appId / worksheetId（自定义页 id 或工作表 id） */
const getCurrentRouteIds = () => {
  const path = location.pathname || '';
  const patterns = [
    /\/app\/([^/]+)\/([^/]+)\/([^/]+)/,
    /\/mobile\/app\/([^/]+)\/([^/]+)\/([^/]+)/,
    /\/mobile\/customPage\/([^/]+)\/([^/]+)\/([^/]+)/,
    /\/mobile\/recordList\/([^/]+)\/([^/]+)\/([^/]+)/,
  ];
  for (let i = 0; i < patterns.length; i++) {
    const m = path.match(patterns[i]);
    if (m) {
      return { appId: m[1], worksheetId: m[3] };
    }
  }
  return { appId: currentAppId, worksheetId: null };
};

/**
 * 登记当前选中的 OA 数量菜单（由侧栏 WorkSheetItem 在 active 时写入）
 */
export const setOaActiveCountSheet = info => {
  oaActiveCountSheet = info || null;
};

export const getOaActiveCountSheet = () => oaActiveCountSheet;

/**
 * 若当前选中页在 OA_MENU_COUNT_KEYS 数量菜单内（含发文/收文管理下的待办任务），则刷新列表
 */
const tryRefreshCurrentOaSheet = () => {
  const { appId, worksheetId } = getCurrentRouteIds();
  const effectiveAppId = appId || currentAppId;
  if (!effectiveAppId || !worksheetId) return;

  const active = oaActiveCountSheet;
  const activeMatch = active && active.workSheetId === worksheetId;
  // 优先用侧栏登记的父级名（发文管理/收文管理），否则再走配置索引
  const shouldRefresh =
    activeMatch ||
    isOaCountMenuPage(effectiveAppId, worksheetId, active?.workSheetName, active?.parentName);

  if (!shouldRefresh) return;

  emitter.emit(OA_SSE_COUNT_UPDATE_EVENT, { appId: effectiveAppId, worksheetId });
  // 兼容直接打开的工作表视图
  emitter.emit('RELOAD_SHEET_VIEW');
};

const parseSseData = raw => {
  let data = raw;
  try {
    data = JSON.parse(raw);
    if (data && typeof data.num === 'string') {
      try {
        data.num = JSON.parse(data.num);
      } catch (err) {
        // keep original num string
      }
    }
  } catch (err) {
    // keep original string
  }
  return data;
};

const setOaCounts = next => {
  oaCounts = next;
  if (window.IM) {
    window.IM.oaCounts = next;
  }
  emitter.emit(OA_SSE_COUNTS_EVENT, next);
};

/**
 * 获取当前 OA 数量
 */
export const getOaCounts = () => oaCounts;

/**
 * 获取侧栏项对应的 OA 数量（无则返回 null）
 * @param {string} appId
 * @param {string} workSheetId
 * @param {string} [workSheetName]
 * @param {string} [parentName] 父级分组名（发文管理 / 收文管理）
 */
export const getOaNavCount = (appId, workSheetId, workSheetName, parentName) => {
  if (!oaCounts || !appId) return null;

  const countKey = getOaCountKey(appId, workSheetId, workSheetName, parentName);
  if (!countKey || oaCounts[countKey] == null || oaCounts[countKey] === '') {
    return null;
  }
  return oaCounts[countKey];
};

const handleSsePayload = data => {
  console.log('[SSE]', data && data.event ? data.event : 'message', data);
  // 首次 connected 写入初始数量；后续仅 countUpdate 才刷新数量与表格
  const eventName = _.get(data, 'event');
  if (eventName !== 'countUpdate' && eventName !== 'connected') return;

  const num = _.get(data, 'num');
  if (num && typeof num === 'object') {
    setOaCounts({
      todoCount: num.todoCount,
      unreadCount: num.unreadCount,
      docTodoCount: num.docTodoCount,
      docUnreadCount: num.docUnreadCount,
      superiorTodoCount: num.superiorTodoCount,
      toSignCount: num.toSignCount,
      receiveTodoCount: num.receiveTodoCount,
      sendDocTodoCount: num.sendDocTodoCount,
    });
  }

  // 处理后数量变更：若正在待办/待阅等页，及时刷新表格
  if (eventName === 'countUpdate') {
    tryRefreshCurrentOaSheet();
  }
};

/**
 * 断开 OA SSE
 */
export const disconnectOaSse = () => {
  const sse = _.get(window, 'IM.sse');
  if (sse) {
    try {
      sse.close();
    } catch (e) {
      // ignore
    }
    if (window.IM) {
      window.IM.sse = null;
    }
  }
  currentAppId = null;
  oaActiveCountSheet = null;
  setOaCounts(null);
};

/**
 * 连接 OA SSE（带 appId）
 * @param {string} appId
 * @param {object} [options]
 * @param {string} [options.client]
 */
export const connectOaSse = (appId, options = {}) => {
  if (!appId || typeof EventSource === 'undefined') return;

  if (!window.IM) {
    window.IM = {};
  }

  // 同一 app 已连接则不重复建连
  if (window.IM.sse && currentAppId === appId) {
    return;
  }

  disconnectOaSse();

  const userId = _.get(md, 'global.Account.accountId');
  if (!userId) return;

  const client = options.client || 'pc';
  const sseUrl =
    `${SSE_HOST}/sse/connect?userId=${encodeURIComponent(userId)}` +
    `&client=${encodeURIComponent(client)}` +
    `&timeoutMs=${SSE_TIMEOUT_MS}` +
    `&appId=${encodeURIComponent(appId)}`;

  const sse = new EventSource(sseUrl);
  const onSseMessage = e => {
    handleSsePayload(parseSseData(e.data));
  };
  sse.onopen = () => console.log('[SSE] open', appId);
  sse.onmessage = onSseMessage;
  sse.addEventListener('connect', onSseMessage);
  sse.addEventListener('countUpdate', onSseMessage);
  sse.onerror = e => console.warn('[SSE] error', e);

  window.IM.sse = sse;
  currentAppId = appId;
};

/**
 * 按当前应用同步 OA SSE：
 * - appId 在 exec-app-data-config 中 → 连接（带 appId）
 * - 否则 → 断开
 * - 切换应用时先断后连
 * @param {string} appId
 * @param {object} [options]
 */
export const syncOaSseByAppId = async (appId, options = {}) => {
  const token = ++syncToken;

  if (!appId) {
    disconnectOaSse();
    return;
  }

  const isOaApp = await isOaRelatedAppAsync(appId);
  // 异步期间若又触发了新的同步，忽略本次结果
  if (token !== syncToken) return;

  if (isOaApp) {
    connectOaSse(appId, options);
  } else {
    disconnectOaSse();
  }
};
