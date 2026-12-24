import React, { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Button, Dialog, LoadDiv, ScrollView } from 'ming-ui';
import excelCalcApi from 'src/api/excelCalc';
import worksheetAjax from 'src/api/worksheet';
import {
  COLOR_INPUT,
  COLOR_OUTPUT,
  CONFIG_VERSION,
  INPUT_CONTROL_TYPES,
  OUTPUT_CONTROL_TYPES,
} from './config';
import { a1FromRowCol, anchorOfRange, rangeA1, rangesIntersect } from './excelAddress';
import { addListener, activateSheet, cleanup, createHighlighter, getEvents, getSheets, mountTemplate, normalizeRange } from './filezSdk';
import MappingPanel from './MappingPanel';
import TemplatePicker from './TemplatePicker';
import DataPicker from './DataPicker';
import './style.less';

const DIRECTION_NAME = { input: _l('输入'), output: _l('输出') };
// 同一页面同时只存在一个配置弹框（由 Operates 条件渲染），容器 id 可用固定值
const CONTAINER_ID = 'excelcalc-doc-container';

let uidSeed = 0;
const uid = () => `map_${Date.now().toString(36)}_${uidSeed++}`;

/** 安全解析 JSON 字符串，失败返回 null */
function safeParse(text) {
  if (typeof text !== 'string' || !text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * EXCEL 模板配置弹框（PAGS 新架构）
 *
 * 在模板表记录详情打开：左侧 Filez 文档，右侧工作表选择器 / 数据选择器 / 输入输出映射配置。
 * 数据表由数据选择器选择（可跨应用），关联关系随 configJson 存入模板记录；
 * 保存即把扁平 schema 的 configJson 覆盖写回当前模板记录。
 */
export default function ExcelCalcConfigDialog(props) {
  const { visible, worksheetId, recordId, appId, onClose, onUpdateRow = () => {} } = props;

  const [phase, setPhase] = useState('loading'); // loading | mounting | ready | empty | error
  const [errorMsg, setErrorMsg] = useState('');
  const [sheets, setSheets] = useState([]);
  const [template, setTemplate] = useState(null); // { rowId, name, fileName, sheetName }
  const [source, setSource] = useState(null); // { dataAppId, dataAppName, worksheetId, worksheetName, controls, mappings }
  const [pickMode, setPickMode] = useState(null); // input | output | null
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  // 本次打开期间是否保存过配置：关闭时据此刷新网格行（明道云侧「配置情况」等字段随 configJson 更新）
  const savedRef = useRef(false);
  // Dialog 的 width 会被 parseInt 成 px，必须传数字（"90vw" 会变成 90px）
  const [dialogWidth] = useState(() => Math.max(1200, Math.round(window.innerWidth * 0.92)));

  const appRef = useRef(null);
  const listenersRef = useRef([]);
  const highlighterRef = useRef(null);
  // 保证 Filez 事件回调始终读到最新状态（每次渲染提交后同步）
  const stateRef = useRef({});

  const isBusy = saving || phase !== 'ready';

  /* ==================== 生命周期 ==================== */

  const doCleanup = useCallback(() => {
    cleanup(appRef.current, listenersRef.current);
    if (highlighterRef.current) {
      highlighterRef.current.restoreAll();
    }

    listenersRef.current = [];
    appRef.current = null;
    highlighterRef.current = null;
  }, []);

  /* ==================== 数据加载 ==================== */

  /** 加载所选数据表的字段列表（getWorksheetInfo getTemplate；数据表可跨应用，appId 传其所属应用） */
  async function ensureControls(current) {
    if (!current || !current.worksheetId || current.controls.length) return;
    try {
      const info = await worksheetAjax.getWorksheetInfo({
        appId: current.dataAppId,
        worksheetId: current.worksheetId,
        getTemplate: true,
        getViews: false,
      });
      const controls = (info && info.template && info.template.controls) || [];
      setSource(prev => (prev && prev.worksheetId === current.worksheetId ? { ...prev, controls } : prev));
    } catch (e) {
      alert((e && e.message) || _l('加载工作表字段失败'), 2);
    }
  }

  /** 从模板记录上的扁平 configJson 恢复数据表关联、sheetName 与映射 */
  function restoreFromConfig(config) {
    if (!config) return null;
    return {
      dataAppId: config.dataAppId || '',
      dataAppName: config.dataAppName || '',
      worksheetId: config.dataWorksheetId || '',
      worksheetName: config.dataWorksheetName || '',
      sheetName: config.sheetName || '',
      mappings: (config.mappings || []).map(m => ({
        id: uid(),
        cell: m.cell,
        mergeRange: m.mergeRange || null,
        direction: m.direction,
        controlId: m.controlId || '',
        controlName: m.fieldName || '',
        controlType: m.controlType || null,
      })),
    };
  }

  /* ==================== Filez 交互 ==================== */

  function handleSessionExpire() {
    const current = stateRef.current.template;
    if (!current) return;
    alert(_l('文档会话已过期，正在重新打开…'), 3);
    mountCurrent(current.rowId, current.sheetName).catch(e => alert(e.message, 2));
  }

  function handleSelectionChange(range) {
    const s = stateRef.current;
    const info = normalizeRange(range);
    if (s.phase !== 'ready' || !s.pickMode || !s.template || !s.source) return;
    const direction = s.pickMode;
    const mappings = s.source.mappings || [];

    if (info.sheetName && s.template.sheetName && info.sheetName !== s.template.sheetName) {
      alert(_l('请在 Sheet「%0」中点选单元格', s.template.sheetName), 3);
      return;
    }

    // 计算地址：优先 SDK 合并区结果，否则按行列区间本地计算
    let fullRange = info.mergeRange || rangeA1(info.row, info.column, info.endRow, info.endColumn);
    let cellAddr = anchorOfRange(fullRange) || a1FromRowCol(info.row, info.column);
    if (!fullRange) fullRange = cellAddr;

    // 判重/冲突（按区域相交）
    const opposite = direction === 'input' ? 'output' : 'input';
    const conflictOpposite = mappings.find(
      m => m.direction === opposite && rangesIntersect(m.mergeRange || m.cell, fullRange),
    );

    if (conflictOpposite) {
      alert(
        _l(
          '单元格 %0 已配置为%1单元格，不能同时作为%2单元格',
          conflictOpposite.cell,
          DIRECTION_NAME[opposite],
          DIRECTION_NAME[direction],
        ),
        3,
      );
      return;
    }

    const conflictSame = mappings.filter(
      m => m.direction === direction && rangesIntersect(m.mergeRange || m.cell, fullRange),
    );

    if (conflictSame.length) {
      // 重复点击已配置单元格：删除该映射并还原为白色（批量拾取保持，可继续点选其他单元格）
      const sheetName = info.sheetName || s.template.sheetName;
      if (highlighterRef.current) {
        conflictSame.forEach(m => highlighterRef.current.untrack(sheetName, m.cell));
      }
      highlighterRef.current &&
        highlighterRef.current
          .setBackgroundOn(info.range, '#FFFFFF')
          .catch(e => console.warn('[excelcalc] 还原背景色失败：', e));
      setSource(prev =>
        prev ? { ...prev, mappings: prev.mappings.filter(m => !conflictSame.includes(m)) } : prev,
      );
      setDirty(true);
      return;
    }

    // 高亮 + 记录原背景色
    const color = direction === 'input' ? COLOR_INPUT : COLOR_OUTPUT;
    highlighterRef.current &&
      highlighterRef.current.applyRange(info.range, info.sheetName || s.template.sheetName, cellAddr, color);

    const mapping = {
      id: uid(),
      cell: cellAddr,
      mergeRange: fullRange !== cellAddr ? fullRange : null,
      direction,
      controlId: '',
      controlName: '',
      controlType: null,
    };
    setSource(prev => (prev ? { ...prev, mappings: [...prev.mappings, mapping] } : prev));
    setDirty(true);
  }

  /** 挂载当前模板记录到 Filez */
  async function mountCurrent(rowId, sheetName) {
    setPhase('mounting');
    setErrorMsg('');
    doCleanup();

    // GET /excel/filez/initconfig?appId=&worksheetId=&rowId=&mode=template
    // docId 即模板记录 rowId，回调 URL 携带 worksheetId 上下文
    const { initConfig } = await excelCalcApi.getFilezInitConfig({
      appId,
      worksheetId,
      rowId,
      mode: 'template',
    });

    if (!initConfig || !initConfig.token) {
      throw new Error(_l('initConfig 签发失败：返回数据缺少 token'));
    }

    // 「模板附件」展示 Filez 中台的文档名 = 后端解析的附件名（initConfig.meta.name）
    const docName = (initConfig.meta && initConfig.meta.name) || '';
    setTemplate(prev => (prev ? { ...prev, name: docName, fileName: docName } : prev));

    const app = await mountTemplate(`#${CONTAINER_ID}`, initConfig);
    appRef.current = app;
    highlighterRef.current = createHighlighter(app);
    const sheetList = await getSheets(app);

    if (sheetList.length) {
      setSheets(sheetList);
    } else if (sheetName) {
      setSheets([{ name: sheetName }]);
    }

    // 未恢复已保存的 sheet 时，默认选中打开文档时的第一个工作表
    if (!sheetName) {
      const defaultSheet = sheetList.find(s => s && s.name);
      if (defaultSheet) {
        setTemplate(prev => (prev && !prev.sheetName ? { ...prev, sheetName: defaultSheet.name } : prev));
      }
    }

    listenersRef.current = [
      ...addListener(app, getEvents().SelectionChange, handleSelectionChange),
      ...addListener(app, getEvents().SessionExpire, handleSessionExpire),
    ];
    setPhase('ready');
  }

  function replayHighlights(mappings, sheetName) {
    (mappings || []).forEach(m => {
      const color = m.direction === 'input' ? COLOR_INPUT : COLOR_OUTPUT;
      highlighterRef.current && highlighterRef.current.applyForAddress(sheetName, m.cell, color);
    });
  }

  /** 弹框初始化：配对解析 → 读配置 → 恢复状态 → 挂载 Filez → 重放高亮 */
  async function init() {
    setPhase('loading');
    setErrorMsg('');
    savedRef.current = false; // 复位上次打开遗留的保存标记（组件跨打开保持挂载）
    try {
      if (!recordId) {
        setPhase('error');
        setErrorMsg(_l('请从模板表记录详情打开配置'));
        return;
      }

      // 数据表关联存于 configJson（数据选择器选择）；未选择时不拉字段，映射待选表后配置
      let config = null;

      try {
        const resp = await excelCalcApi.getTemplateConfig({ appId, worksheetId, rowId: recordId });
        config = resp && resp.exists && resp.configJson ? safeParse(resp.configJson) : null;
      } catch (e) {
        console.warn('[excelcalc] 读取模板配置失败，跳过配置恢复：', e && e.message);
      }

      const restored = restoreFromConfig(config);
      // name/fileName 在 mountCurrent 中从 initConfig.meta.name（Filez 文档名）回填
      setTemplate({
        rowId: recordId,
        name: '',
        fileName: '',
        sheetName: (restored && restored.sheetName) || '',
      });

      const nextSource = {
        dataAppId: (restored && restored.dataAppId) || '',
        dataAppName: (restored && restored.dataAppName) || '',
        worksheetId: (restored && restored.worksheetId) || '',
        worksheetName: (restored && restored.worksheetName) || '',
        controls: [],
        mappings: (restored && restored.mappings) || [],
      };
      setSource(nextSource);
      if (nextSource.worksheetId) {
        ensureControls(nextSource);
      }

      await mountCurrent(recordId, (restored && restored.sheetName) || '');
      // 重放已有映射的高亮
      if (nextSource.mappings.length && restored && restored.sheetName) {
        replayHighlights(nextSource.mappings, restored.sheetName);
      }
    } catch (e) {
      setPhase('error');
      setErrorMsg((e && e.message) || _l('初始化失败'));
      alert((e && e.message) || _l('初始化失败'), 2);
    }
  }

  // 每次渲染提交后同步状态，供 Filez 事件回调读取（须先于业务 effect 声明）
  useEffect(() => {
    stateRef.current = { phase, template, source, pickMode, sheets };
  });

  useEffect(() => {
    if (!visible) return undefined;
    init();
    return () => {
      doCleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  /* ==================== 配置面板操作 ==================== */

  function resetMappings() {
    if (highlighterRef.current) {
      highlighterRef.current.restoreAll();
    }

    setSource(prev => (prev ? { ...prev, mappings: [] } : prev));
    setDirty(true);
  }

  /** 进入拾取模式：未选择数据表时拦截（字段列表尚未加载） */
  function handleStartPick(direction) {
    if (!source || !source.worksheetId) {
      alert(_l('请先在数据选择器中选择数据表'), 3);
      return;
    }
    setPickMode(direction);
  }

  /** 数据选择器确认：切换数据表清空已有映射并重拉字段列表 */
  function handlePickDataWorksheet(nextAppId, nextWorksheetId, nextWorksheetName, nextAppName) {
    if (!nextWorksheetId || (source && source.worksheetId === nextWorksheetId)) return;

    const apply = () => {
      if (highlighterRef.current) {
        highlighterRef.current.restoreAll();
      }
      const nextSource = {
        dataAppId: nextAppId || '',
        dataAppName: nextAppName || '',
        worksheetId: nextWorksheetId,
        worksheetName: nextWorksheetName || nextWorksheetId,
        controls: [],
        mappings: [],
      };
      setSource(nextSource);
      setDirty(true);
      ensureControls(nextSource);
    };

    if (((source && source.mappings) || []).length) {
      Dialog.confirm({
        title: _l('切换数据表'),
        description: _l('切换数据表将清空已配置的映射，确定继续？'),
        onOk: apply,
      });
    } else {
      apply();
    }
  }

  function handlePickSheet(sheetName) {
    if (!template || template.sheetName === sheetName) return;
    const hasMappings = (source && source.mappings || []).length > 0;

    const doSwitch = () => {
      setTemplate(prev => ({ ...prev, sheetName }));
      setDirty(true);
      // 同步 Filez 文档视图到所选 Sheet（Sheet.activate()；失败不影响配置状态）
      activateSheet(appRef.current, sheetName);
      // 切 sheet 不重挂载；配置按 template.sheetName 生效
    };

    if (hasMappings) {
      Dialog.confirm({
        title: _l('切换 Sheet'),
        description: _l('切换 Sheet 将清空所有映射配置，确定继续？'),
        onOk: () => {
          resetMappings();
          doSwitch();
        },
      });
    } else {
      doSwitch();
    }
  }

  function handleChangeField(mappingId, control) {
    if (!source || !control) return;
    const duplicated = source.mappings.find(m => m.id !== mappingId && m.controlId === control.controlId);

    if (duplicated) {
      alert(_l('字段「%0」已绑定单元格 %1，请选择其他字段', control.controlName, duplicated.cell), 3);
      return;
    }

    setSource(prev =>
      prev
        ? {
            ...prev,
            mappings: prev.mappings.map(m =>
              m.id === mappingId
                ? { ...m, controlId: control.controlId, controlName: control.controlName, controlType: control.type }
                : m,
            ),
          }
        : prev,
    );
    setDirty(true);
  }

  function handleRemoveMapping(mappingId) {
    const mapping = source && source.mappings.find(m => m.id === mappingId);

    if (mapping && highlighterRef.current) {
      highlighterRef.current.restore(template.sheetName, mapping.cell);
    }

    setSource(prev =>
      prev ? { ...prev, mappings: prev.mappings.filter(m => m.id !== mappingId) } : prev,
    );
    setDirty(true);
  }

  /* ==================== 保存 ==================== */

  function buildConfig() {
    return {
      version: CONFIG_VERSION,
      sheetName: (template && template.sheetName) || '',
      // 数据表关联（数据选择器选择，可跨应用）
      dataAppId: (source && source.dataAppId) || '',
      dataWorksheetId: (source && source.worksheetId) || '',
      dataWorksheetName: (source && source.worksheetName) || null,
      dataAppName: (source && source.dataAppName) || null,
      mappings: ((source && source.mappings) || []).map(m => ({
        cell: m.cell,
        mergeRange: m.mergeRange || null,
        direction: m.direction,
        // 输入/输出映射都必须绑定字段：输入按记录值回填单元格，输出用于计算回填
        fieldName: m.controlName || null,
        controlId: m.controlId || null,
        controlType: m.controlType || null,
      })),
    };
  }

  function validateConfig() {
    if (!template || !template.rowId) return _l('模板记录缺失，请从模板表记录详情打开');
    if (!template.sheetName) return _l('请选择 Sheet');
    if (!source || !source.worksheetId) return _l('请先在数据选择器中选择数据表');
    if (!(source.mappings || []).length) {
      return _l('尚未配置任何映射');
    }

    // 输入/输出映射都必须绑定明道云字段：输入用于打开时按记录值回填，输出用于计算回填
    const unbound = source.mappings.find(m => !m.controlId);
    if (unbound) {
      return _l('%0单元格 %1 尚未绑定字段', unbound.direction === 'input' ? _l('输入') : _l('输出'), unbound.cell);
    }

    return '';
  }

  /** 组装保存参数（POST /excel/template-config）：配置覆盖写回当前模板记录的 configJson 字段 */
  function buildSaveArgs() {
    return {
      appId,
      worksheetId,
      rowId: (template && template.rowId) || recordId || '',
      configJson: JSON.stringify(buildConfig()),
    };
  }

  async function handleSave() {
    const invalid = validateConfig();

    if (invalid) {
      alert(invalid, 3);
      return;
    }

    setSaving(true);
    try {
      await excelCalcApi.saveTemplateConfig(buildSaveArgs());
      savedRef.current = true;
      setDirty(false);
      alert(_l('配置已保存'), 1);
    } catch (e) {
      alert(e.message || _l('保存失败'), 2);
    } finally {
      setSaving(false);
    }
  }

  /**
   * 关闭后重拉模板记录最新值并合并进网格（fire-and-forget，弹框先关闭不阻塞）：
   * 保存配置只写后端的 configJson，明道云侧「配置情况」等字段随之更新，
   * 但网格行快照不感知，不刷新则「已配置」标记要等手动刷新页面才出现。
   */
  function refreshRowAfterSave() {
    const rowId = (template && template.rowId) || recordId;
    if (!rowId) return;
    worksheetAjax
      .getRowByID({ appId, worksheetId, rowId })
      .then(rowRes => {
        const receiveControls =
          (rowRes && (rowRes.receiveControls || (rowRes.row && rowRes.row.receiveControls))) || [];
        const patch = {};
        receiveControls.forEach(c => {
          if (!c || !c.controlId || c.value === undefined) return;
          // 网格行值为字符串（复杂控件为 JSON 串），与 FillDataDialog 合并附件行的处理一致
          patch[c.controlId] = c.value === null ? '' : typeof c.value === 'string' ? c.value : JSON.stringify(c.value);
        });
        if (Object.keys(patch).length) onUpdateRow(patch);
      })
      .catch(e => console.warn('[excelcalc] 配置保存后刷新行失败：', e));
  }

  function closeDialog() {
    onClose();
    if (savedRef.current) {
      refreshRowAfterSave();
    }
  }

  function handleClose() {
    if (dirty) {
      Dialog.confirm({
        title: _l('未保存的修改'),
        description: _l('有未保存的修改，关闭将丢失，确定关闭？'),
        onOk: closeDialog,
      });
      return;
    }

    closeDialog();
  }

  /* ==================== 渲染 ==================== */

  // 输入/输出面板各自按方向过滤候选字段，与拾取状态无关（否则进入输出拾取时，
  // 输入映射已选的非输出类型字段会因不在候选列表中而回显为空）
  const inputControls =
    source && source.controls ? source.controls.filter(c => INPUT_CONTROL_TYPES.includes(c.type)) : [];
  const outputControls =
    source && source.controls ? source.controls.filter(c => OUTPUT_CONTROL_TYPES.includes(c.type)) : [];

  return (
    <Dialog
      visible={visible}
      width={dialogWidth}
      type="fixed"
      className="excelCalcConfigDialog"
      title={_l('配置模板')}
      footer={null}
      bindEnterTriggerOk={false}
      overlayClosable={false}
      onCancel={handleClose}
    >
      <div className="excelCalcLayout">
        <div className="excelCalcDocWrap">
          <div className="excelCalcDocContainer" id={CONTAINER_ID} />
          {phase !== 'ready' && (
            <div
              className={`excelCalcDocMask${phase === 'error' ? ' isError' : ''}${
                phase === 'empty' ? ' isEmpty' : ''
              }`}
            >
              {phase === 'empty' ? (
                <div className="excelCalcEmptyState">
                  <i className="icon-file excelCalcEmptyIcon" />
                  <div className="excelCalcEmptyText">{errorMsg || _l('暂无模板附件')}</div>
                </div>
              ) : phase === 'error' ? (
                <div className="excelCalcEmptyState">
                  <i className="icon-warning excelCalcEmptyIcon" />
                  <div className="excelCalcEmptyText">{errorMsg || _l('加载失败')}</div>
                </div>
              ) : (
                <React.Fragment>
                  <LoadDiv />
                  <span>{phase === 'mounting' ? _l('正在打开模板文档…') : _l('正在加载配置…')}</span>
                </React.Fragment>
              )}
            </div>
          )}
        </div>
        <div className="excelCalcPanel">
          <ScrollView className="excelCalcPanelScroll">
            <TemplatePicker sheets={sheets} template={template} disabled={isBusy} onPickSheet={handlePickSheet} />
            {source && (
              <React.Fragment>
                <DataPicker
                  appId={appId}
                  dataAppId={source.dataAppId}
                  dataWorksheetId={source.worksheetId}
                  dataWorksheetName={source.worksheetName}
                  dataAppName={source.dataAppName}
                  disabled={isBusy}
                  onPick={handlePickDataWorksheet}
                />
                <MappingPanel
                  direction="input"
                  mappings={source.mappings.filter(m => m.direction === 'input')}
                  controls={inputControls}
                  pickMode={pickMode}
                  disabled={isBusy}
                  onStartPick={handleStartPick}
                  onCancelPick={() => setPickMode(null)}
                  onChangeField={handleChangeField}
                  onRemove={handleRemoveMapping}
                />
                <MappingPanel
                  direction="output"
                  mappings={source.mappings.filter(m => m.direction === 'output')}
                  controls={outputControls}
                  pickMode={pickMode}
                  disabled={isBusy}
                  onStartPick={handleStartPick}
                  onCancelPick={() => setPickMode(null)}
                  onChangeField={handleChangeField}
                  onRemove={handleRemoveMapping}
                />
              </React.Fragment>
            )}
          </ScrollView>
          <div className="excelCalcFooter">
            <Button type="primary" disabled={isBusy} onClick={handleSave}>
              {_l('保存配置')}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

ExcelCalcConfigDialog.propTypes = {
  visible: PropTypes.bool,
  worksheetId: PropTypes.string,
  recordId: PropTypes.string,
  appId: PropTypes.string,
  onClose: PropTypes.func,
  onUpdateRow: PropTypes.func,
};
