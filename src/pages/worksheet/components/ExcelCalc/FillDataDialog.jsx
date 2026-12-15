import React, { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Modal, Select } from 'ming-ui/antd-components';
import { LoadDiv } from 'ming-ui';
import excelCalcApi from 'src/api/excelCalc';
import worksheetAjax from 'src/api/worksheet';
import { COLOR_INPUT } from './config';
import { cleanup, createHighlighter, mountTemplate, readCellValue, saveDocument, writeCellValue } from './filezSdk';
import './style.less';

const CONTAINER_ID = 'excelcalc-fill-container';

/**
 * 填写数据弹框（PAGS 新架构，opType=excel 的数据表记录详情/网格行尾操作列注入）。
 *
 * 流程：mode=fill 签发 initConfig → Filez 编辑（挂载后前端按输入映射读数据记录字段值
 * 直填到单元格，整表可编辑）→ 保存回调替换记录附件；
 * 关联模板字段为空（工作流未覆盖）时提供模板下拉兜底（选择后写回关联字段再打开）；
 * 关闭弹框时先显式保存文档（Filez 保存回调异步覆盖记录附件），再按输出映射读取
 * 单元格当前值回填到数据表对应字段；关闭后轮询收敛记录附件引用（新 fileId 产生
 * 于保存回调，行快照不保证携带，网格需合并最新附件值避免预览「数据不存在」）。
 */
export default function FillDataDialog(props) {
  const { visible, worksheetId, recordId, appId, onClose, onUpdateRow = () => {} } = props;

  const [phase, setPhase] = useState('loading'); // loading | mounting | ready | picking | error
  const [errorMsg, setErrorMsg] = useState('');
  const [templateOptions, setTemplateOptions] = useState([]); // [{ rowId, name }]
  const [backfilling, setBackfilling] = useState(false); // 关闭时回填中（阻止重复关闭）
  const [dialogWidth] = useState(() => Math.max(1200, Math.round(window.innerWidth * 0.92)));

  const appRef = useRef(null);
  const listenersRef = useRef([]);
  const highlighterRef = useRef(null);
  // 模板下拉兜底时的关联上下文（template-context 返回：模板表及其所属应用）
  const templateCtxRef = useRef(null);
  // 输出映射快照（关闭弹框时读值回填数据表）：{ sheetName, mappings: [{cell, controlId, controlType}] }
  const outputsRef = useRef(null);
  // 关闭后附件收敛轮询的轮次守卫（弹框重新打开时使上一轮作废）
  const pollSessionRef = useRef(0);

  const doCleanup = useCallback(() => {
    // 清理输入单元格高亮（还原白色）再卸载监听
    if (highlighterRef.current) {
      highlighterRef.current.restoreAll();
    }
    cleanup(appRef.current, listenersRef.current);
    listenersRef.current = [];
    appRef.current = null;
    highlighterRef.current = null;
  }, []);

  /** 模板表的模板记录列表（下拉选项），展示名取附件文件名；模板表可能跨应用，appId 传其所属应用 */
  async function loadTemplateOptions(templateAppId, templateWorksheetId) {
    const [rowsRes, info] = await Promise.all([
      worksheetAjax.getFilterRows({
        appId: templateAppId,
        worksheetId: templateWorksheetId,
        pageSize: 100,
        pageIndex: 1,
        status: 1,
        notGetTotal: true,
      }),
      worksheetAjax.getWorksheetInfo({
        appId: templateAppId,
        worksheetId: templateWorksheetId,
        getTemplate: true,
        getViews: false,
      }),
    ]);
    const rows = (rowsRes && rowsRes.data) || [];
    const controls = (info && info.template && info.template.controls) || [];
    const attachControl = controls.find(c => c.type === 14);
    const titleControl = controls.find(c => c.isTitle) || null;

    return rows.map(row => {
      const files = attachControl && typeof row[attachControl.controlId] === 'string'
        ? safeParse(row[attachControl.controlId]) || []
        : [];
      const file = files[0] || null;
      const title = titleControl && typeof row[titleControl.controlId] === 'string'
        ? row[titleControl.controlId]
        : '';
      return {
        rowId: row.rowid,
        name: title || (file && (file.originalFilename || file.name)) || row.rowid,
      };
    });
  }

  /** 签发 initConfig 并挂载编辑器（Filez 保存回调在服务端完成附件替换） */
  async function mountEditor() {
    setPhase('mounting');
    setErrorMsg('');
    doCleanup();

    const { initConfig } = await excelCalcApi.getFilezInitConfig({
      appId,
      worksheetId,
      rowId: recordId,
      mode: 'fill',
    });
    if (!initConfig || !initConfig.token) {
      throw new Error(_l('initConfig 签发失败：返回数据缺少 token'));
    }

    const app = await mountTemplate(`#${CONTAINER_ID}`, initConfig);
    appRef.current = app;
    highlighterRef.current = createHighlighter(app);

    // 模板配置（sheetName + 输入/输出映射）：不依赖 initConfig.templateConfig（部分后端版本不附带），
    // 前端经 template-context 定位关联模板记录后调 template-config 读取模板记录的 configJson
    let config = null;
    try {
      const ctx = await excelCalcApi.getTemplateContext({ appId, worksheetId, rowId: recordId });
      templateCtxRef.current = ctx;
      if (ctx && ctx.templateWorksheetId && ctx.sid) {
        const resp = await excelCalcApi.getTemplateConfig({
          appId: ctx.templateAppId,
          worksheetId: ctx.templateWorksheetId,
          rowId: ctx.sid,
        });
        config = resp && resp.exists && resp.configJson ? safeParse(resp.configJson) : null;
      }
    } catch (e) {
      console.warn('[excelcalc] 读取模板配置失败：', e);
    }

    // 整表可编辑（不再做区域保护）；输入单元格黄色高亮提示回填/填写位置
    const inputMappings = ((config && config.mappings) || []).filter(m => m.direction === 'input');
    if (config && config.sheetName && inputMappings.length) {
      for (const m of inputMappings) {
        highlighterRef.current &&
          highlighterRef.current
            .applyForAddress(config.sheetName, m.mergeRange || m.cell, COLOR_INPUT)
            .catch(() => {});
      }
    }

    // 记录输出映射快照：关闭弹框时按其读取单元格当前值回填数据表
    outputsRef.current = {
      sheetName: (config && config.sheetName) || '',
      mappings: ((config && config.mappings) || []).filter(m => m.direction === 'output' && m.controlId),
    };
    // 输入映射回填（前端直填）：从数据记录读字段值写入 Filez 输入单元格（异步，不阻塞打开）
    const inputFillMappings = ((config && config.mappings) || []).filter(
      m => m.direction === 'input' && m.controlId,
    );
    if (config && config.sheetName && inputFillMappings.length) {
      fillInputValues(config.sheetName, inputFillMappings);
    }
    setPhase('ready');
  }

  /** 输入映射回填：读数据记录的字段值逐个写入输入单元格（fire-and-forget，失败静默降级只 warn） */
  async function fillInputValues(sheetName, mappings) {
    try {
      const rowRes = await worksheetAjax.getRowByID({ appId, worksheetId, rowId: recordId });
      const receiveControls =
        (rowRes && (rowRes.receiveControls || (rowRes.row && rowRes.row.receiveControls))) || [];
      // 串行写入：setValue 与 setBackground 一样可能挂起，并发会阻塞 SDK 事件派发链
      for (const m of mappings) {
        const control =
          receiveControls.find(c => c.controlId === m.controlId) ||
          receiveControls.find(c => c.controlName === m.fieldName);
        const value = toCellValue(control && control.value, m.controlType);
        if (value === null) continue;
        await writeCellValue(appRef.current, sheetName, m.cell, value);
      }
    } catch (e) {
      console.warn('[excelcalc] 输入映射回填失败：', e);
    }
  }

  /**
   * 关闭后收敛附件引用（后台轮询，不阻塞 UI）：
   * Filez 的自动保存与关闭后的最终保存都经「文档服务 → 后端保存回调」异步覆盖记录附件，
   * 产生新 fileId 且落库时间不可预期（文档服务保存链路可能延迟数十秒）；
   * updateWorksheetRow 返回的行快照不携带附件新值 → 网格合并后点开附件预览会命中
   * 已失效的旧 fileId（「数据不存在」，刷新页面才能恢复）。
   *
   * 收敛信号 = 后端保存回调落库时间（GET /filez/save-status）出现新增：
   * 首轮立即按当前值合并（快速点击预览也拿到有效引用）；检测到新增落库即拉取最新行
   * 合并附件引用，落库时间连续两次轮询不再推进即认为保存链路结束；
   * 基线读取失败（后端未升级）时退化为只按当前值合并一次。
   */
  function convergeAttachmentAfterClose(session, baseSavedAt) {
    const POLL_INTERVAL = 1000;
    const MAX_DURATION = 60000;
    const startedAt = Date.now();
    let firstTick = true;
    let lastSeenSavedAt = null;
    let stableTicks = 0;

    /** 拉取当前行并把最新附件值合并进网格（旧 fileId 被覆盖后预览会报「数据不存在」） */
    function fetchRowAndMergeAttachment() {
      return worksheetAjax
        .getRowByID({ appId, worksheetId, rowId: recordId })
        .then(rowRes => {
          if (session !== pollSessionRef.current) return;
          const receiveControls =
            (rowRes && (rowRes.receiveControls || (rowRes.row && rowRes.row.receiveControls))) || [];
          const attachControl = receiveControls.find(c => c.type === 14);
          if (!attachControl) return;
          const value =
            typeof attachControl.value === 'string'
              ? attachControl.value
              : JSON.stringify(attachControl.value);
          if (value) onUpdateRow({ [attachControl.controlId]: value });
        })
        .catch(() => {});
    }

    const tick = () => {
      if (session !== pollSessionRef.current) return;
      if (Date.now() - startedAt >= MAX_DURATION) {
        console.log('[excelcalc][debug] 附件收敛轮询结束（超时）'); // TODO-DEBUG 附件预览竞态排查，验证后移除
        return;
      }
      excelCalcApi
        .getFilezSaveStatus({ worksheetId, rowId: recordId })
        .then(status => {
          if (session !== pollSessionRef.current) return;
          const savedAt = (status && status.lastSavedAt) || 0;
          if (baseSavedAt == null) {
            // 降级模式（基线读取失败，如后端未升级）：按当前值合并一次即停止
            fetchRowAndMergeAttachment();
            return;
          }
          if (firstTick) {
            // 立即合并当前附件引用：行快照不含附件新值，尽早让网格拿到有效 fileId
            firstTick = false;
            lastSeenSavedAt = savedAt;
            fetchRowAndMergeAttachment();
          } else if (savedAt > baseSavedAt) {
            if (savedAt !== lastSeenSavedAt) {
              // 有新的保存回调落库 → 行附件已被覆盖，立刻合并最新引用
              lastSeenSavedAt = savedAt;
              stableTicks = 0;
              fetchRowAndMergeAttachment();
              console.log('[excelcalc][debug] 检测到附件新落库，合并最新引用 savedAt=', savedAt); // TODO-DEBUG 附件预览竞态排查，验证后移除
            } else {
              stableTicks += 1;
            }
            if (stableTicks >= 2) {
              console.log('[excelcalc][debug] 附件引用已收敛 耗时ms=', Date.now() - startedAt); // TODO-DEBUG 附件预览竞态排查，验证后移除
              return;
            }
          }
          setTimeout(tick, POLL_INTERVAL);
        })
        .catch(() => {
          if (session !== pollSessionRef.current) return;
          setTimeout(tick, POLL_INTERVAL);
        });
    };
    tick();
  }

  async function init() {
    setPhase('loading');
    setErrorMsg('');
    setBackfilling(false); // 复位上次关闭遗留的回填状态（组件跨打开保持挂载，state 不会自动重置）
    pollSessionRef.current += 1; // 使上一轮关闭后的附件收敛轮询作废
    try {
      if (!recordId) {
        setPhase('error');
        setErrorMsg(_l('请从数据表记录详情打开填写数据'));
        return;
      }

      try {
        await mountEditor();
      } catch (e) {
        const message = (e && e.message) || '';
        // 关联模板为空（工作流未覆盖）：进入模板下拉兜底
        // template-context 返回模板表及其所属应用（模板表可能跨应用，前端按其查记录）
        if (message.includes('未选择模板')) {
          const ctx = await excelCalcApi.getTemplateContext({ appId, worksheetId, rowId: recordId });
          templateCtxRef.current = ctx;
          const options = await loadTemplateOptions(ctx.templateAppId, ctx.templateWorksheetId);
          setTemplateOptions(options);
          setPhase('picking');
          return;
        }
        throw e;
      }
    } catch (e) {
      setPhase('error');
      setErrorMsg((e && e.message) || _l('初始化失败'));
      alert((e && e.message) || _l('初始化失败'), 2);
    }
  }

  /** 模板下拉选择：写回关联字段后重新打开编辑器 */
  function handlePickTemplate(templateRowId) {
    setPhase('mounting');
    excelCalcApi
      .bindFilezTemplate({
        appId,
        worksheetId,
        rowId: recordId,
        templateRowId,
        templateWorksheetId: (templateCtxRef.current && templateCtxRef.current.templateWorksheetId) || undefined,
      })
      .then(() => mountEditor())
      .catch(e => {
        setPhase('picking');
        alert(e.message || _l('绑定模板失败'), 2);
      });
  }

  useEffect(() => {
    if (!visible) return undefined;
    init();
    return () => {
      doCleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  /** 关闭弹框：先显式保存文档（保住末次编辑），读值回填数据表后关闭；关闭后按保存回调落库信号收敛附件引用 */
  async function handleClose() {
    if (backfilling) return;
    const session = ++pollSessionRef.current;
    // 基线：任何后续「附件落库时间」新增都视为关闭后产生的新保存（显式保存 + 编辑器最终落库）
    let baseSavedAt = null;
    try {
      const status = await excelCalcApi.getFilezSaveStatus({ worksheetId, rowId: recordId });
      baseSavedAt = (status && status.lastSavedAt) || 0;
    } catch (e) {
      // 后端未升级/读取失败：converge 退化为按当前值合并一次的降级模式
    }
    const outputs = outputsRef.current;
    if (phase !== 'ready' || !appRef.current || !outputs || !outputs.mappings.length) {
      doCleanup();
      onClose();
      convergeAttachmentAfterClose(session, baseSavedAt);
      return;
    }

    setBackfilling(true);
    try {
      // ① 显式保存并固定等待：Filez 上传 → 后端保存回调同步替换记录附件（覆盖产生新 fileId）。
      // 等待只为「上传 + 替换」留出时间（上传中途销毁 iframe 会中断保存，导致末次编辑丢失）；
      // 新附件落库时间不可预期 → fileId 收敛由关闭后的落库信号轮询保证
      const saveStart = Date.now();
      await saveDocument(appRef.current);
      console.log('[excelcalc][debug] 保存等待结束 耗时ms=', Date.now() - saveStart); // TODO-DEBUG 附件预览竞态排查，验证后移除

      const newOldControl = [];
      for (const m of outputs.mappings) {
        const value = await readCellValue(appRef.current, outputs.sheetName, m.cell);
        if (value === null || value === '') continue;
        newOldControl.push({
          controlId: m.controlId,
          type: m.controlType || 2,
          value: toFieldValue(value, m.controlType),
        });
      }
      if (newOldControl.length) {
        const res = await worksheetAjax.updateWorksheetRow({ appId, worksheetId, rowId: recordId, newOldControl });
        // 回填成功后刷新：res.data 为更新后的完整行，交由外部合并进网格（与自定义动作执行后同款路径）
        if (res && res.resultCode === 1 && res.data) {
          onUpdateRow(res.data);
        }
      }
    } catch (e) {
      console.warn('[excelcalc] 输出回填失败', e);
      alert(_l('输出数据回填失败：%0', (e && e.message) || _l('请稍后重试')), 2);
    }
    doCleanup();
    onClose();
    // ② 关闭后收敛附件引用（后台轮询；新 fileId 由保存回调异步落库）
    convergeAttachmentAfterClose(session, baseSavedAt);
  }

  return (
    <Modal
      open={visible}
      width={dialogWidth}
      type="fixed"
      className="excelCalcConfigDialog"
      title={_l('填写数据')}
      footer={null}
      maskClosable={false}
      styles={{ content: { padding: 0 }, body: { padding: 0 } }}
      onCancel={handleClose}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'stretch',
          height: 'calc(100vh - 160px)',
          minHeight: 480,
          background: '#fff',
        }}
      >
        <div style={{ position: 'relative', flex: 1, minWidth: 0, overflow: 'hidden' }}>
          <div id={CONTAINER_ID} style={{ width: '100%', height: '100%' }} />
          {backfilling && (
            <div
              style={{
                position: 'absolute',
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                background: 'rgba(245, 245, 245, 0.9)',
                color: '#666',
                fontSize: 14,
                zIndex: 3,
              }}
            >
              <LoadDiv />
              <span>{_l('正在保存文档并回填数据…')}</span>
            </div>
          )}
          {phase !== 'ready' && (
            <div
              style={{
                position: 'absolute',
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                background: '#f5f5f5',
                color: '#666',
                fontSize: 14,
                zIndex: 2,
              }}
            >
              {phase === 'picking' ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>{_l('请选择本次填写使用的模板')}</div>
                  <div style={{ width: 320 }}>
                    <Select
                      style={{ width: '100%' }}
                      variant="outlined"
                      placeholder={_l('选择模板')}
                      notFoundContent={_l('模板表中暂无模板记录')}
                      getPopupContainer={() => document.body}
                      options={templateOptions.map(o => ({ label: o.name, value: o.rowId }))}
                      onChange={handlePickTemplate}
                    />
                  </div>
                </div>
              ) : phase === 'error' ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, color: '#e64545' }}>
                  <i className="icon-warning" style={{ fontSize: 64, color: '#bbb' }} />
                  <div style={{ fontSize: 15, fontWeight: 500 }}>{errorMsg || _l('加载失败')}</div>
                </div>
              ) : (
                <React.Fragment>
                  <LoadDiv />
                  <span>{phase === 'mounting' ? _l('正在打开编辑文档…') : _l('正在加载…')}</span>
                </React.Fragment>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** 安全解析 JSON 字符串，失败返回 null */
function safeParse(text) {
  if (typeof text !== 'string' || !text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 单元格值 → 明道云字段值：数值/金额字段转 number（解析失败保持文本），其余转文本 */
function toFieldValue(value, controlType) {
  if (controlType === 6 || controlType === 8) {
    const n = typeof value === 'number' ? value : parseFloat(String(value).replace(/[,\s，]/g, ''));
    if (!isNaN(n)) return n;
  }
  return String(value);
}

/**
 * 明道云记录字段值 → Filez 单元格写入值。
 * 空值返回 null（跳过不写）；数组（成员/选项/关联）拼接展示名；数值/金额字段的数字字符串转 number。
 */
function toCellValue(value, controlType) {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) {
    const text = value
      .map(item => {
        if (item == null) return '';
        if (typeof item !== 'object') return String(item);
        return item.name || item.title || item.sid || '';
      })
      .filter(Boolean)
      .join(',');
    return text || null;
  }
  if (typeof value === 'object') return value.name || value.title || null;
  if ((controlType === 6 || controlType === 8) && typeof value === 'string') {
    const n = parseFloat(value.replace(/[,\s，]/g, ''));
    if (!isNaN(n)) return n;
  }
  return value;
}

FillDataDialog.propTypes = {
  visible: PropTypes.bool,
  worksheetId: PropTypes.string,
  recordId: PropTypes.string,
  appId: PropTypes.string,
  onClose: PropTypes.func,
  /** 输出回填成功后的行刷新回调（入参为更新后的完整行数据，网格用它 merge 该行） */
  onUpdateRow: PropTypes.func,
};
