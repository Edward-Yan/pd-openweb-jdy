import axios from 'axios';
import _ from 'lodash';
import worksheetApi from 'src/api/worksheet';
import { buildMutualTrustAuthUrl } from 'src/pages/customPage/mutualTrust';

/**
 * iframe 基础地址（后端配置表中的 detailUrl 只存储 query 参数部分）
 */
const IFRAME_BASE_URL = 'https://zttt.crecg-jt.com:18001/?';

/**
 * 后端接口地址
 * 开发/生产环境统一走代理路径 /oa_api/，避免跨域
 * serve.js 已配置 /oa_api/ → https://zttt.crecg-jt.com:18001/api/
 */
const CONFIG_API_URL = '/oa_api/sync/exec-app-data-config';

/**
 * localStorage 缓存 key，用于持久化配置（减少启动时的接口请求）
 */
const CACHE_KEY = 'exec_app_data_config_cache';
const CACHE_TTL = 30 * 60 * 1000; // 30 分钟

/**
 * 互信认证默认配置（配置接口未返回 MUTUAL_TRUST_CONFIG 时使用）
 */
const DEFAULT_MUTUAL_TRUST_CONFIG = {
  sourceSystemId: 'd03fb5f3-189e-4586-b1f7-45c75364cfeb',
  targetSystemId: 'ba1aa320-e6d9-47cc-80e8-f1ac8f05eeb1',
};

/**
 * OA 侧栏菜单名 → SSE num 字段
 * 同名菜单（如「待办任务」）用「父级/子级」区分，如 发文管理/待办任务
 */
export const OA_MENU_COUNT_KEYS = {
  待办: 'todoCount',
  待阅: 'unreadCount',
  文书待办: 'docTodoCount',
  文书待阅: 'docUnreadCount',
  上级流程待办: 'superiorTodoCount',
  待签收: 'toSignCount',
  // 发文管理 / 收文管理 下的待办任务
  '发文管理/待办任务': 'sendDocTodoCount',
  '收文管理/待办任务': 'receiveTodoCount',
};

/**
 * 解析菜单配置项对应的数量字段
 * @param {object} item MENU_IFRAME_CONFIGS 条目
 * @returns {string|null}
 */
export function resolveOaMenuCountKey(item = {}) {
  if (item.countKey && typeof item.countKey === 'string') {
    return item.countKey;
  }

  const name = item.menuName || '';

  if (OA_MENU_COUNT_KEYS[name]) {
    return OA_MENU_COUNT_KEYS[name];
  }

  const parent = item.parentName || item.groupName || item.sectionName || '';

  if (parent && OA_MENU_COUNT_KEYS[`${parent}/${name}`]) {
    return OA_MENU_COUNT_KEYS[`${parent}/${name}`];
  }

  // 待办任务：按 detailUrl 兜底区分发文 / 收文
  if (name === '待办任务') {
    const url = item.detailUrl || '';

    if (/发文|sendDoc|dispatch|edocType=0|type=send/i.test(url)) {
      return 'sendDocTodoCount';
    }

    if (/收文|receiveTodo|receipt|edocType=1|type=receive/i.test(url)) {
      return 'receiveTodoCount';
    }
  }

  return null;
}

/**
 * IFrameConfigLoader —— 配置加载器
 *
 * 职责：
 * 1. 模块首次被 import 时就尝试加载配置（先读 localStorage 缓存，再异步请求接口）
 * 2. 内存中维护两份索引：
 *    - menuIndex      : menuAppId → MENU_IFRAME_CONFIG 条目
 *    - workflowIndex  : appId     → WORKFLOW_IFRAME_CONFIG 条目
 * 3. 对外暴露同步 getter 和一个 ensureLoaded() Promise
 *    - ensureLoaded() 供组件在首次渲染前 await，避免未命中
 *    - getter 在 cache 就绪前返回 null / false
 */
class IFrameConfigLoader {
  constructor() {
    this.menuIndex = {}; // menuAppId → menuConfig
    this.workflowIndex = {}; // appId → workflowConfig[]（同一 appId 可有多套配置，按 worksheetId 区分）
    this.oaAppIds = new Set(); // exec-app-data-config 中出现的 OA 相关 appId
    this.oaCountIndex = {}; // `${appId}__${worksheetId|menuAppId}` → todoCount 等
    this.mutualTrustConfig = null; // { sourceSystemId, targetSystemId }
    this._loadingPromise = null;
    this._cacheLoaded = false;

    // 启动时立即尝试加载
    this._loadingPromise = this._init();
  }

  async _init() {
    // 1. 先尝试读 localStorage 缓存（同步），尽快填充 menuIndex
    const cached = this._readCache();

    if (cached) {
      this._applyConfigList(cached);
      this._cacheLoaded = true;
    }

    // 2. 无论是否命中缓存，都异步请求最新数据（保证刷新后生效）
    try {
      await this._fetchFromApi();
    } catch (e) {
      console.warn('[IFrameConfigLoader] 配置接口请求失败，使用缓存数据', e);
    }

    return this;
  }

  _readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const { list, ts } = JSON.parse(raw);
      if (!list || !Array.isArray(list)) return null;
      if (Date.now() - (ts || 0) > CACHE_TTL) return null;
      return list;
    } catch {
      return null;
    }
  }

  _writeCache(list) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ list, ts: Date.now() }));
    } catch {
      // 忽略 localStorage 写入失败
    }
  }

  async _fetchFromApi() {
    const { data } = await axios.get(CONFIG_API_URL, {
      timeout: 8000,
    });
    // 兼容两种返回格式：{ success, data: { list } } / 直接数组
    const list = _.get(data, 'data.list') || _.get(data, 'list') || (Array.isArray(data) ? data : []);

    if (_.get(data, 'success') === false || !list.length) {
      return;
    }

    this._applyConfigList(list);
    this._writeCache(list);
    this._cacheLoaded = true;
  }

  _applyConfigList(list) {
    const newMenuIndex = {};
    const newWorkflowIndex = {};
    const newOaAppIds = new Set();
    const newOaCountIndex = {};
    let newMutualTrustConfig = null;

    list.forEach(entry => {
      const appId = entry.appId;
      const cfg = entry.config || {};
      if (appId) newOaAppIds.add(appId);

      // menu 配置 —— 用 appId + menuAppId 做复合 key，避免不同应用的 menuAppId 冲突
      // 兼容配置数据中 item.appId 与配置行 appId（entry.appId）不一致的情况：
      // 两个 appId 都建索引，保证按「当前应用 appId」（entry.appId）查询时也能命中
      const menuList = cfg.MENU_IFRAME_CONFIGS || [];
      menuList.forEach(item => {
        const fullUrl = this._resolveDetailUrl(item.detailUrl);
        const menuKeys = _.uniq([appId, item.appId].filter(Boolean));
        const countKey = resolveOaMenuCountKey(item);
        menuKeys.forEach(effectiveAppId => {
          newOaAppIds.add(effectiveAppId);
          newMenuIndex[`${effectiveAppId}__${item.menuAppId}`] = {
            ...item,
            appId: effectiveAppId,
            detailUrl: fullUrl,
          };
          // 数量角标：按 worksheetId / menuAppId 都能命中侧栏项
          if (countKey) {
            if (item.worksheetId) {
              newOaCountIndex[`${effectiveAppId}__${item.worksheetId}`] = countKey;
            }

            if (item.menuAppId) {
              newOaCountIndex[`${effectiveAppId}__${item.menuAppId}`] = countKey;
            }
          }
        });
      });

      // workflow 配置 —— item.appId 与 entry.appId 可能不一致（同 menu），双 appId 注册
      // 同一 appId 可有多套配置（如待办 type=todo / 抄送 type=cc），按 worksheetId 区分，存为数组
      const wfList = cfg.WORKFLOW_IFRAME_CONFIGS || [];
      wfList.forEach(item => {
        const fullUrl = this._resolveDetailUrl(item.detailUrl);
        const wfKeys = _.uniq([appId, item.appId].filter(Boolean));
        wfKeys.forEach(effectiveAppId => {
          newOaAppIds.add(effectiveAppId);
          if (!newWorkflowIndex[effectiveAppId]) {
            newWorkflowIndex[effectiveAppId] = [];
          }

          newWorkflowIndex[effectiveAppId].push({
            ...item,
            appId: effectiveAppId,
            detailUrl: fullUrl,
          });
        });
      });

      // 互信认证配置 —— 取第一条有效记录
      const trustList = cfg.MUTUAL_TRUST_CONFIG || [];

      if (!newMutualTrustConfig && trustList.length > 0) {
        const first = trustList[0];

        if (first.sourceSystemId && first.targetSystemId) {
          newMutualTrustConfig = {
            sourceSystemId: first.sourceSystemId,
            targetSystemId: first.targetSystemId,
          };
        }
      }
    });

    this.menuIndex = newMenuIndex;
    this.workflowIndex = newWorkflowIndex;
    this.oaAppIds = newOaAppIds;
    this.oaCountIndex = newOaCountIndex;
    this.mutualTrustConfig = newMutualTrustConfig;
  }

  /**
   * 后端 detailUrl 可能只存 query 参数（"tab=todo-detail&..."），
   * 也可能是完整 URL（兼容旧格式），这里统一补全。
   */
  _resolveDetailUrl(detailUrl) {
    if (!detailUrl) return '';
    if (/^https?:\/\//.test(detailUrl)) return detailUrl;
    return `${IFRAME_BASE_URL}${detailUrl}`;
  }

  /** 等待首次加载完成（组件可 await） */
  ensureLoaded() {
    return this._loadingPromise || Promise.resolve(this);
  }

  /** 强制重新拉取接口数据 */
  async reload() {
    this._loadingPromise = this._fetchFromApi();
    await this._loadingPromise;
  }

  /** 根据 appId + menuAppId 查找菜单配置（同步，未就绪时返回 undefined） */
  getMenuConfig(appId, menuAppId) {
    if (!appId || !menuAppId) return undefined;
    return this.menuIndex[`${appId}__${menuAppId}`];
  }

  /** 根据 appId 查找 workflow 配置列表（同步，未就绪时返回空数组） */
  getWorkflowConfigs(appId) {
    if (!appId) return [];
    return this.workflowIndex[appId] || [];
  }

  /** 获取互信认证配置（同步，未取到时取默认值） */
  getMutualTrustConfig() {
    return this.mutualTrustConfig || DEFAULT_MUTUAL_TRUST_CONFIG;
  }

  /** 当前 appId 是否属于 OA 相关应用（出现在 exec-app-data-config 中） */
  isOaRelatedApp(appId) {
    if (!appId) return false;
    return this.oaAppIds.has(appId);
  }

  /**
   * 获取侧栏项对应的 SSE 数量字段名
   * @param {string} appId
   * @param {string} workSheetId
   * @param {string} [workSheetName]
   * @param {string} [parentName] 父级分组名，如 发文管理 / 收文管理
   * @returns {string|null} todoCount / unreadCount / ...
   */
  getOaCountKey(appId, workSheetId, workSheetName, parentName) {
    if (!appId) return null;
    if (workSheetId && this.oaCountIndex[`${appId}__${workSheetId}`]) {
      return this.oaCountIndex[`${appId}__${workSheetId}`];
    }

    // 分组下同名菜单：发文管理/待办任务、收文管理/待办任务
    if (workSheetName && parentName && OA_MENU_COUNT_KEYS[`${parentName}/${workSheetName}`]) {
      return OA_MENU_COUNT_KEYS[`${parentName}/${workSheetName}`];
    }

    // 兜底：按菜单名匹配（待办 / 待阅 / 文书待办 / 文书待阅）
    if (workSheetName && OA_MENU_COUNT_KEYS[workSheetName]) {
      return OA_MENU_COUNT_KEYS[workSheetName];
    }

    return null;
  }

  /**
   * 当前选中页是否属于 OA_MENU_COUNT_KEYS 数量菜单（用于 SSE 后刷新列表）
   * 覆盖：待办/待阅…以及「发文管理/待办任务」「收文管理/待办任务」
   */
  isOaCountMenuPage(appId, workSheetId, workSheetName, parentName) {
    if (!appId || !workSheetId) return false;
    if (this.getOaCountKey(appId, workSheetId, workSheetName, parentName)) return true;

    const cfg = this.getMenuConfig(appId, workSheetId);
    if (!cfg) return false;
    if (resolveOaMenuCountKey(cfg)) return true;

    const name = cfg.menuName || workSheetName || '';
    if (!name) return false;
    if (OA_MENU_COUNT_KEYS[name]) return true;
    // 配置里可能只有「待办任务」，对应 发文管理/待办任务、收文管理/待办任务
    return Object.keys(OA_MENU_COUNT_KEYS).some(key => key === name || key.endsWith(`/${name}`));
  }
}

/** 单例实例，模块加载即启动 */
const loader = new IFrameConfigLoader();

/* ==================== 对外导出的工具函数 ==================== */

/**
 * 根据 appId + menuAppId 查找菜单配置
 *
 * 同步版本：首次渲染时可能返回 undefined，建议在组件中配合 ensureLoaded 使用。
 *
 * @param {string} appId      当前应用的 appId（如 2537d1b8-...）
 * @param {string} menuAppId  当前自定义页面所属的 menuAppId（如 6a632c28...）
 */
export function getMenuConfig(appId, menuAppId) {
  return loader.getMenuConfig(appId, menuAppId);
}

/**
 * 根据 appId + menuAppId 查找菜单配置（异步，确保配置已加载）
 */
export async function getMenuConfigAsync(appId, menuAppId) {
  await loader.ensureLoaded();
  return loader.getMenuConfig(appId, menuAppId);
}

/**
 * 等待配置加载完成（组件在 useEffect 中可 await）
 */
export async function ensureIframeConfigLoaded() {
  return loader.ensureLoaded();
}

/**
 * 判断 appId 是否为 OA 相关应用（异步，确保配置已加载）
 * @param {string} appId
 * @returns {Promise<boolean>}
 */
export async function isOaRelatedAppAsync(appId) {
  await loader.ensureLoaded();
  return loader.isOaRelatedApp(appId);
}

/**
 * 判断 appId 是否为 OA 相关应用（同步，配置未就绪时返回 false）
 * @param {string} appId
 * @returns {boolean}
 */
export function isOaRelatedApp(appId) {
  return loader.isOaRelatedApp(appId);
}

/**
 * 获取侧栏项对应的 SSE 数量字段名
 * @param {string} appId
 * @param {string} workSheetId
 * @param {string} [workSheetName]
 * @param {string} [parentName]
 * @returns {string|null}
 */
export function getOaCountKey(appId, workSheetId, workSheetName, parentName) {
  return loader.getOaCountKey(appId, workSheetId, workSheetName, parentName);
}

/**
 * 当前选中页是否属于 OA_MENU_COUNT_KEYS 数量菜单（含发文/收文管理下的待办任务）
 */
export function isOaCountMenuPage(appId, workSheetId, workSheetName, parentName) {
  return loader.isOaCountMenuPage(appId, workSheetId, workSheetName, parentName);
}

/**
 * 获取互信认证配置（异步，确保配置已加载）
 * @returns {Promise<{sourceSystemId: string, targetSystemId: string}|null>}
 */
export async function getMutualTrustConfigAsync() {
  await loader.ensureLoaded();
  return loader.getMutualTrustConfig();
}

/**
 * 强制重新加载配置
 */
export function reloadIframeConfig() {
  return loader.reload();
}

/**
 * 构建菜单 iframe 详情 URL
 *
 * @param {object} config  - menuConfig 条目
 * @param {object} row     - 表格行数据（含 rowid）
 * @returns {Promise<string>} 完整 URL
 */
export async function buildDetailUrl(config, row) {
  if (!config || !row) return '';

  const rowId = row.rowid || '';
  const userId = _.get(md, 'global.Account.accountId') || '';

  let instanceId = '';
  let customFieldValues = {};

  try {
    if (rowId) {
      // 优先从点击行自带数据按固定字段 ID 取值，缺失的再走 getRowByID 补
      const getFieldValue = controlName => {
        const fieldId = OA_ROW_FIELD_IDS[controlName];
        return fieldId && row[fieldId] !== undefined ? normalizeOaFieldValue(row[fieldId]) : undefined;
      };

      const values = {};
      const missing = [];

      const collect = controlName => {
        const value = getFieldValue(controlName);

        if (value === undefined) {
          missing.push(controlName);
        } else {
          values[controlName] = value;
        }
      };

      if (!config.instanceIdFromRowId) {
        collect('关联实例');
      }

      _.forEach(config.customFields || {}, controlName => collect(controlName));

      if (missing.length) {
        const rowRes = await worksheetApi.getRowByID({
          worksheetId: config.worksheetId,
          rowId,
          getTemplate: true,
        });
        const receiveControls = _.get(rowRes, 'receiveControls') || _.get(rowRes, 'row.receiveControls') || [];
        missing.forEach(controlName => {
          const control = _.find(receiveControls, { controlName });
          values[controlName] = control?.value || '';
        });
      }

      // instanceId
      if (config.instanceIdFromRowId) {
        instanceId = rowId;
      } else {
        instanceId = values['关联实例'] || '';
      }

      // customFields：paramKey → controlName
      _.forEach(config.customFields || {}, (controlName, paramKey) => {
        customFieldValues[paramKey] = values[controlName] || '';
      });
    }
  } catch (e) {
    console.warn('[buildDetailUrl] getRowByID 失败，退化为最小 URL', e);
    if (config.instanceIdFromRowId) {
      instanceId = rowId;
    }
  }

  const params = {
    appid: config.appId,
    appId: config.appId,
    userId,
    recordId: rowId,
    ccRecordId: rowId,
    runNodeRowId: rowId,
    instanceId,
    ...customFieldValues,
  };

  let url = config.detailUrl;
  _.forEach(params, (value, key) => {
    const re = new RegExp(`(${key}=)([^&]*)`, 'g');
    url = url.replace(re, `$1${encodeURIComponent(value)}`);
  });

  // 从配置接口获取互信认证参数（sourceSystemId / targetSystemId）
  const trustConfig = loader.getMutualTrustConfig();

  if (trustConfig) {
    // 追加互信标记和 targetSystemId，使 parseMutualTrustParams 能识别该 url 为启用互信
    const separator = url.includes('?') ? '&' : '?';
    url = `${url}${separator}sysMutualTrust=true&targetSystemId=${encodeURIComponent(trustConfig.targetSystemId)}`;
  }

  // 详情页启用互信（sysMutualTrust=true）时：以详情页 url 作为 redirectUrl 换取 jumpToken，
  // iframe 地址改为认证中心地址；未启用时原样返回
  return buildMutualTrustAuthUrl(url, trustConfig || {});
}

/** @param {object} item - 待办卡片数据，关键字段 app.id */
function findWorkflowConfigs(item) {
  const appId = _.get(item, 'app.id');
  return loader.getWorkflowConfigs(appId);
}

/**
 * 流程待办卡片的 app.id 命中任何一套配置时，用 iframe 替换默认 ExecDialog
 *
 * 同步版本（未加载完成时返回 false）
 */
export function shouldUseWorkflowIframe(item) {
  return findWorkflowConfigs(item).length > 0;
}

/**
 * 是否命中 workflow iframe 配置（异步，确保配置已加载）
 */
export async function shouldUseWorkflowIframeAsync(item) {
  await loader.ensureLoaded();
  return findWorkflowConfigs(item).length > 0;
}

/**
 * OA 同步表（待办/抄送表，应用为复制创建、字段一致）固定字段 ID
 * 后续计划迁入 exec-app-data-config 接口下发，先固定写死
 */
const OA_ROW_FIELD_IDS = {
  节点ID: '6a17e09a5316635236f58fb1',
  关联实例: '6a17e025500985c6cfe5d505',
  阅读状态: '6a4e110760567e76303339ab',
};

/**
 * 点击行数据（GetFilterRows 形态）中数组型控件值为 JSON 字符串（如 '["Key"]'），
 * 归一化为 URL 参数值：数组转逗号拼接，其余原样返回
 */
function normalizeOaFieldValue(value) {
  if (typeof value !== 'string' || !value.startsWith('[')) return value || '';
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(Boolean).join(',') : value;
  } catch {
    return value;
  }
}

/**
 * 为流程待办卡片构建 OA 详情 iframe URL
 *
 * 先按 item.app.id 找到该应用的全部 workflowConfig（同一 appId 可有多套，如待办 type=todo / 抄送 type=cc），
 * 再通过 GetWorkItem 返回的 worksheetId 匹配对应配置，按配置的 worksheetId 查行数据（固定字段 ID 取值）拼参数。
 * 参数为超集 + 只替换 detailUrl 中存在的 key，天然兼容 todo / cc 两种地址格式。
 *
 * @param {object} item - 待办卡片数据（from instanceVersion.getTodoList）
 * @returns {Promise<string>}
 */
export async function buildWorkflowDetailUrl(item) {
  if (!item) return '';

  const configs = findWorkflowConfigs(item);
  if (!configs.length) return '';
  let rowId = '';
  let workflowConfig = configs[0];

  try {
    // 1. 通过 workId 反查 OA 同步表行：返回 { worksheetId, rowId }，worksheetId 表明行归属哪张表
    const workItemRes = await worksheetApi.getWorkItem({
      instanceId: item.id,
      workId: item.workId,
    });
    rowId = _.get(workItemRes, 'rowId') || '';
    // 2. 按返回的 worksheetId 精确匹配配置（待办表 → todo 配置，抄送表 → cc 配置），匹配不到退回第一条
    workflowConfig = configs.find(cfg => cfg.worksheetId === workItemRes.worksheetId) || configs[0];

    if (rowId) {
      const rowRes = await worksheetApi.getRowByID({
        worksheetId: workflowConfig.worksheetId,
        rowId,
        getTemplate: true,
      });

      const receiveControls = _.get(rowRes, 'receiveControls') || _.get(rowRes, 'row.receiveControls') || [];

      // 优先按 OA_ROW_FIELD_IDS 固定字段 ID（controlId）取值，未命中回退 controlName 匹配
      const getFieldValue = controlName => {
        const fieldId = OA_ROW_FIELD_IDS[controlName];
        const control =
          (fieldId && _.find(receiveControls, { controlId: fieldId })) || _.find(receiveControls, { controlName });
        return control?.value || '';
      };

      // instanceId：配置要求从行 ID 取时直接用 rowId，否则取「关联实例」控件值
      let instanceId = '';

      if (workflowConfig.instanceIdFromRowId) {
        instanceId = rowId;
      } else {
        instanceId = getFieldValue('关联实例');
      }

      const nodeId = getFieldValue('节点ID');

      // customFields：paramKey → controlName（如 cc 配置的 isRead ← 阅读状态）
      const customFieldValues = {};
      _.forEach(workflowConfig.customFields || {}, (controlName, paramKey) => {
        customFieldValues[paramKey] = getFieldValue(controlName);
      });

      // 参数超集：替换循环只处理 detailUrl 中实际存在的 key（如 cc 地址无 instanceId=，自动跳过）
      const params = {
        appid: workflowConfig.appId,
        userId: _.get(md, 'global.Account.accountId') || '',
        recordId: rowId,
        ccRecordId: rowId,
        runNodeRowId: rowId,
        instanceId,
        nodeId,
        jdyInstanceId: item.id || '',
        jdyWorkId: item.workId || '',
        ...customFieldValues,
      };

      let url = workflowConfig.detailUrl;
      _.forEach(params, (value, key) => {
        const re = new RegExp(`(^|&)(${key}=)([^&]*)`, 'g');
        url = url.replace(re, `$1$2${encodeURIComponent(value)}`);
      });
      // 从配置接口获取互信认证参数，追加互信标记使 parseMutualTrustParams 能识别
      const trustConfig = loader.getMutualTrustConfig();

      if (trustConfig) {
        const separator = url.includes('?') ? '&' : '?';
        url = `${url}${separator}sysMutualTrust=true&targetSystemId=${encodeURIComponent(trustConfig.targetSystemId)}`;
      }

      // 详情页启用互信（sysMutualTrust=true）时：以详情页 url 作为 redirectUrl 换取 jumpToken，
      // iframe 地址改为认证中心地址；未启用时原样返回
      return buildMutualTrustAuthUrl(url, trustConfig || {});
    }
  } catch (e) {
    console.warn('[buildWorkflowDetailUrl] 获取 worksheet 行数据失败，退化为最小 URL', e);
  }

  // 降级路径：无 rowId / 接口失败时，用第一条配置拼最小 URL
  const runNodeRowId = rowId || '';
  const userId = _.get(md, 'global.Account.accountId') || '';
  let url = workflowConfig.detailUrl;
  url = url.replace(/(runNodeRowId=)([^&]*)/, `$1${encodeURIComponent(runNodeRowId)}`);
  url = url.replace(/(userId=)([^&]*)/, `$1${encodeURIComponent(userId)}`);
  url = url.replace(/(appid=)([^&]*)/, `$1${encodeURIComponent(workflowConfig.appId)}`);
  url = url.replace(/(jdyInstanceId=)([^&]*)/, `$1${encodeURIComponent(item.id)}`);
  url = url.replace(/(jdyWorkId=)([^&]*)/, `$1${encodeURIComponent(item.workId)}`);
  // 降级路径同样接入互信认证
  const trustConfig = loader.getMutualTrustConfig();

  if (trustConfig) {
    const separator = url.includes('?') ? '&' : '?';
    url = `${url}${separator}sysMutualTrust=true&targetSystemId=${encodeURIComponent(trustConfig.targetSystemId)}`;
  }

  return buildMutualTrustAuthUrl(url, trustConfig || {});
}

/* ==================== 兼容旧名（如果外部有引用） ==================== */
export const MENU_IFRAME_CONFIGS = []; // 保留导出名，避免直接引用时报错
export const WORKFLOW_IFRAME_CONFIGS = [];
