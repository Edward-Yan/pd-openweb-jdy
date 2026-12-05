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
  TEMPLATE_APP_ID,
  TEMPLATE_ATTACHMENT_CONTROL_ID,
  TEMPLATE_TITLE_CONTROL_ID,
  TEMPLATE_WORKSHEET_ID,
} from './config';
import DataSelector from './DataSelector';
import { a1FromRowCol, anchorOfRange, rangeA1, rangesIntersect } from './excelAddress';
import { addListener, cleanup, createHighlighter, getEvents, getSheets, mountTemplate, normalizeRange } from './filezSdk';
import MappingPanel from './MappingPanel';
import TemplatePicker from './TemplatePicker';
import './style.less';

const DIRECTION_NAME = { input: _l('输入'), output: _l('输出') };
// 同一页面同时只存在一个配置弹框（由 Operates 条件渲染），容器 id 可用固定值
const CONTAINER_ID = 'excelcalc-doc-container';

let uidSeed = 0;
const uid = () => `map_${Date.now().toString(36)}_${uidSeed++}`;

/** 安全解析 JSON 字符串（configJson / 附件字段），失败返回 null */
function safeParse(text) {
  if (typeof text !== 'string' || !text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * EXCEL 模板配置弹框
 *
 * 左侧：Filez 文档中台（ZOfficeSDK.mount 自动创建 iframe）
 * 右侧：模板选择器 / 数据选择器 / 输入配置 / 输出配置 + 保存草稿 / 发布配置
 */
export default function ExcelCalcConfigDialog(props) {
  const { visible, recordId, appId, projectId, onClose } = props;

  const [phase, setPhase] = useState('loading'); // loading | mounting | ready | error
  const [errorMsg, setErrorMsg] = useState('');
  const [templateRecords, setTemplateRecords] = useState([]);
  const [sheets, setSheets] = useState([]);
  const [template, setTemplate] = useState(null); // { rowId, name, fileId, fileName, sheetName }
  const [sources, setSources] = useState([]); // [{ appId, worksheetId, worksheetName, controls, mappings }]
  const [activeIndex, setActiveIndex] = useState(0);
  const [pickMode, setPickMode] = useState(null); // input | output | null
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fileHash, setFileHash] = useState('');
  // Dialog 的 width 会被 parseInt 成 px，必须传数字（"90vw" 会变成 90px）
  const [dialogWidth] = useState(() => Math.max(1200, Math.round(window.innerWidth * 0.92)));

  const appRef = useRef(null);
  const listenersRef = useRef([]);
  const highlighterRef = useRef(null);
  // 保证 Filez 事件回调始终读到最新状态（每次渲染提交后同步）
  const stateRef = useRef({});

  const activeSource = sources[activeIndex] || null;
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

  /** 拉取「EXCEL模板」表的模板附件记录 */
  async function loadTemplateRecords() {
    const res = await worksheetAjax.getFilterRows({
      appId: TEMPLATE_APP_ID,
      worksheetId: TEMPLATE_WORKSHEET_ID,
      pageSize: 100,
      pageIndex: 1,
      status: 1,
      notGetTotal: true,
    });
    const rows = (res && res.data) || [];
    return rows
      .map(row => {
        const title = row[TEMPLATE_TITLE_CONTROL_ID];
        const name = typeof title === 'string' && title ? title : '';
        const files = safeParse(row[TEMPLATE_ATTACHMENT_CONTROL_ID]) || [];
        const file = files[0];
        const fileId = file && file.fileId;
        return {
          rowId: row.rowid,
          name,
          fileId: fileId || '',
          fileName: (file && (file.originalFilename || file.name)) || '',
          ext: file && file.ext,
        };
      })
  }

  /** 从已保存配置恢复模板/数据源/映射（controls 按需加载） */
  function restoreFromConfig(config, records) {
    if (!config || !config.template) return null;
    const t = config.template;
    const record = records.find(r => r.rowId === t.rowId);
    const restoredTemplate = {
      rowId: t.rowId,
      name: (record && record.name) || '',
      fileId: t.fileId || (record && record.fileId) || '',
      fileName: t.fileName || (record && record.fileName) || '',
      sheetName: t.sheetName || '',
    };
    const restoredSources = (config.data || [])
      .filter(d => d.worksheetId)
      .map(d => ({
        appId: d.appId || appId,
        worksheetId: d.worksheetId,
        worksheetName: d.worksheetName || d.worksheetId,
        controls: [],
        mappings: (d.mappings || []).map(m => ({
          id: uid(),
          cell: m.cell,
          mergeRange: m.mergeRange || null,
          direction: m.direction,
          controlId: m.controlId || '',
          controlName: m.fieldName || '',
          controlType: m.controlType || null,
        })),
      }));
    setFileHash(t.fileHash || '');
    return { template: restoredTemplate, sources: restoredSources };
  }

  /** 加载当前数据源的字段列表（getWorksheetInfo getTemplate） */
  async function ensureControls(source, index) {
    if (!source || source.controls.length) return;
    try {
      const info = await worksheetAjax.getWorksheetInfo({
        worksheetId: source.worksheetId,
        getTemplate: true,
        getViews: false,
      });
      const controls = (info && info.template && info.template.controls) || [];
      setSources(prev => prev.map((s, i) => (i === index ? { ...s, controls } : s)));
    } catch (e) {
      alert((e && e.message) || _l('加载工作表字段失败'), 2);
    }
  }

  /* ==================== Filez 交互 ==================== */

  function handleSessionExpire() {
    // token 过期：重新签发并重挂载
    const current = stateRef.current.template;
    if (!current) return;
    alert(_l('文档会话已过期，正在重新打开…'), 3);
    mountCurrent(current, current.sheetName).catch(e => alert(e.message, 2));
  }

  function handleSelectionChange(range) {
    const s = stateRef.current;
    const info = normalizeRange(range);
    // PoC 观测点：校准 INDEX_BASE 与 mergeRange 结构（实施计划步骤 4）
    console.info('[excelcalc][poc] selection', {
      sheetName: info.sheetName,
      row: info.row,
      column: info.column,
      endRow: info.endRow,
      endColumn: info.endColumn,
      mergeRange: info.mergeRange,
    });
    if (s.phase !== 'ready' || !s.pickMode || !s.template) return;
    const direction = s.pickMode;
    const source = s.sources[s.activeIndex];
    if (!source) return;

    if (info.sheetName && s.template.sheetName && info.sheetName !== s.template.sheetName) {
      alert(_l('请在 Sheet「%0」中点选单元格', s.template.sheetName), 3);
      return;
    }

    // 计算地址：优先 SDK 合并区结果，否则按行列区间本地计算
    let fullRange = info.mergeRange || rangeA1(info.row, info.column, info.endRow, info.endColumn);
    let cellAddr = anchorOfRange(fullRange) || a1FromRowCol(info.row, info.column);
    if (!fullRange) fullRange = cellAddr;

    // 判重/冲突（按区域相交）
    const mappings = source.mappings || [];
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

    const conflictSame = mappings.find(
      m => m.direction === direction && rangesIntersect(m.mergeRange || m.cell, fullRange),
    );

    if (conflictSame) {
      alert(_l('单元格 %0 已配置，请在原映射上修改', conflictSame.cell), 3);
      setPickMode(null);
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
    setSources(prev =>
      prev.map((src, i) => (i === s.activeIndex ? { ...src, mappings: [...src.mappings, mapping] } : src)),
    );
    setDirty(true);
    setPickMode(null);
  }

  /** 兜底：按当前记录 rowId 单独拉取模板记录（getFilterRows 列表中找不到时） */
  async function loadCurrentRecord(rowId) {
    try {
      const res = await worksheetAjax.getRowByID({ worksheetId: TEMPLATE_WORKSHEET_ID, rowId });
      const controls = (res && (res.receiveControls || res.row)) || [];
      const title = controls.find(c => c.controlId === TEMPLATE_TITLE_CONTROL_ID);
      const files = controls.find(c => c.controlId === TEMPLATE_ATTACHMENT_CONTROL_ID);
      const file = files && Array.isArray(files.value) ? files.value[0] : null;
      const fileId = file && (file.fileID || file.fileId);
      const fileName = (file && file.name) || '';
      if (!fileId || !/\.xlsx$/i.test(fileName)) return null;
      return {
        rowId,
        name: title && typeof title.value === 'string' ? title.value : '',
        fileId,
        fileName,
        ext: file && file.ext,
      };
    } catch {
      return null;
    }
  }

  /** 挂载当前模板到 Filez（对齐 filez.html 参考实现：worksheetId + rowId 换取 initConfig） */
  async function mountCurrent(record, sheetName) {
    setPhase('mounting');
    setErrorMsg('');
    doCleanup();

    // 参考实现：GET /excel/filez/initconfig?worksheetId=&rowId=
    // docId 即模板记录 rowId，后端按 rowId 自查附件并拼回调下载地址，前端无需传 fileId/downloadUrl；
    // userId/displayName/email 无实际作用（后端用 defaultUser 兜底），不传
    const { initConfig } = await excelCalcApi.getFilezInitConfig({
      worksheetId: TEMPLATE_WORKSHEET_ID,
      rowId: record.rowId,
    });

    // 参考实现的响应校验：data.initConfig 必须存在且含 token
    if (!initConfig || !initConfig.token) {
      throw new Error(_l('initConfig 签发失败：返回数据缺少 token'));
    }

    const app = await mountTemplate(`#${CONTAINER_ID}`, initConfig);
    appRef.current = app;
    highlighterRef.current = createHighlighter(app);
    const sheetList = await getSheets(app);

    if (sheetList.length) {
      setSheets(sheetList);
    } else if (sheetName) {
      setSheets([{ name: sheetName }]);
    }

    listenersRef.current = [
      // 事件名必须在 SDK 加载完成后解析（getEvents 内部读 IDocs.Event 枚举）
      ...addListener(app, getEvents().SelectionChange, handleSelectionChange),
      ...addListener(app, getEvents().SessionExpire, handleSessionExpire),
    ];
    setPhase('ready');
  }

  function replayHighlights(sourceList, sheetName) {
    sourceList.forEach(source => {
      (source.mappings || []).forEach(m => {
        const color = m.direction === 'input' ? COLOR_INPUT : COLOR_OUTPUT;
        highlighterRef.current && highlighterRef.current.applyForAddress(sheetName, m.cell, color);
      });
    });
  }

  /** 弹框初始化：读配置（失败不阻断）→ 拉模板记录 → 恢复状态 → 挂载 Filez → 重放高亮 */
  async function init() {
    setPhase('loading');
    setErrorMsg('');
    try {
      // GET /excel/template-config：返回 TemplateConfigResponse，配置正文在 configJson 字符串中。
      // 它只用于恢复已保存的映射配置，读取失败不应阻断 Filez 中台渲染，降级为无配置继续
      let config = null;

      try {
        const resp = await excelCalcApi.getTemplateConfig({ appId, templateRowId: recordId || '' });
        config = resp && resp.exists && resp.configJson ? safeParse(resp.configJson) : null;
      } catch (e) {
        console.warn('[excelcalc] 读取模板配置失败，跳过配置恢复：', e && e.message);
      }

      const records = await loadTemplateRecords();
      if (!records.length) {
        setTemplateRecords([]);
        setPhase('empty');
        setErrorMsg(_l('暂无模板附件'));
        return;
      }

      setTemplateRecords(records);
      const restored = restoreFromConfig(config, records);
      // 模板选择优先级：当前记录的附件（按钮从 EXCEL模板 表记录详情打开）> 已保存配置中的模板 > 列表第一条
      let initial = null;

      if (recordId) {
        initial = records.find(r => r.rowId === recordId) || (await loadCurrentRecord(recordId));
      }

      if (!initial) {
        initial = (restored && records.find(r => r.rowId === restored.template.rowId)) || records[0];
      }

      const sheetName = restored && restored.template.rowId === initial.rowId ? restored.template.sheetName : '';
      const restoredSources = restored && restored.template.rowId === initial.rowId ? restored.sources : [];

      if (restored) {
        setTemplate(restored.template);
        setSources(restoredSources);
        if (restoredSources.length) {
          ensureControls(restoredSources[0], 0);
        }
      } else {
        setTemplate({ ...initial, sheetName: '' });
        setSources([]);
      }

      await mountCurrent(initial, sheetName);
      // 重放已有映射的高亮
      if (restoredSources.length && sheetName) {
        replayHighlights(restoredSources, sheetName);
      }
    } catch (e) {
      setPhase('error');
      setErrorMsg((e && e.message) || _l('初始化失败'));
      alert((e && e.message) || _l('初始化失败'), 2);
    }
  }

  // 每次渲染提交后同步状态，供 Filez 事件回调读取（须先于业务 effect 声明）
  useEffect(() => {
    stateRef.current = { phase, template, sources, activeIndex, pickMode, sheets, fileHash };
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

    setSources(prev => prev.map(s => ({ ...s, mappings: [] })));
    setDirty(true);
  }

  function handlePickRecord(rowId) {
    const record = templateRecords.find(r => r.rowId === rowId);
    if (!record) return;
    const hasMappings = sources.some(s => (s.mappings || []).length);

    const doSwitch = () => {
      setTemplate({ ...record, sheetName: '' });
      setSheets([]);
      setDirty(true);
      mountCurrent(record, '').catch(e => {
        setPhase('error');
        setErrorMsg(e.message || _l('打开模板失败'));
        alert(e.message || _l('打开模板失败'), 2);
      });
    };

    if (hasMappings) {
      Dialog.confirm({
        title: _l('切换模板'),
        description: _l('切换模板将清空所有数据表的映射配置，确定继续？'),
        onOk: () => {
          resetMappings();
          doSwitch();
        },
      });
    } else {
      doSwitch();
    }
  }

  function handlePickSheet(sheetName) {
    if (!template || template.sheetName === sheetName) return;
    const hasMappings = sources.some(s => (s.mappings || []).length);

    const doSwitch = () => {
      setTemplate(prev => ({ ...prev, sheetName }));
      setDirty(true);
      // 切 sheet 不重挂载；配置按 template.sheetName 生效
    };

    if (hasMappings) {
      Dialog.confirm({
        title: _l('切换 Sheet'),
        description: _l('切换 Sheet 将清空所有数据表的映射配置（原 Sheet 高亮将恢复），确定继续？'),
        onOk: () => {
          resetMappings();
          doSwitch();
        },
      });
    } else {
      doSwitch();
    }
  }

  function handleAddSource(source) {
    setSources(prev => {
      ensureControls(source, prev.length);
      return [...prev, source];
    });
    setActiveIndex(sources.length);
    setDirty(true);
  }

  function handleSwitchSource(index) {
    setActiveIndex(index);
    const source = sources[index];
    if (source) ensureControls(source, index);
  }

  function handleChangeField(mappingId, control) {
    const source = sources[activeIndex];
    if (!source || !control) return;
    const duplicated = source.mappings.find(m => m.id !== mappingId && m.controlId === control.controlId);

    if (duplicated) {
      alert(_l('字段「%0」已绑定单元格 %1，请选择其他字段', control.controlName, duplicated.cell), 3);
      return;
    }

    setSources(prev =>
      prev.map((s, i) =>
        i === activeIndex
          ? {
              ...s,
              mappings: s.mappings.map(m =>
                m.id === mappingId
                  ? { ...m, controlId: control.controlId, controlName: control.controlName, controlType: control.type }
                  : m,
              ),
            }
          : s,
      ),
    );
    setDirty(true);
  }

  function handleRemoveMapping(mappingId) {
    const source = sources[activeIndex];
    const mapping = source && source.mappings.find(m => m.id === mappingId);

    if (mapping && highlighterRef.current) {
      highlighterRef.current.restore(template.sheetName, mapping.cell);
    }

    setSources(prev =>
      prev.map((s, i) => (i === activeIndex ? { ...s, mappings: s.mappings.filter(m => m.id !== mappingId) } : s)),
    );
    setDirty(true);
  }

  /* ==================== 草稿 / 发布 ==================== */

  function buildConfig() {
    const t = template || {};
    return {
      version: CONFIG_VERSION,
      appId,
      appName: '',
      template: {
        worksheetId: TEMPLATE_WORKSHEET_ID,
        rowId: t.rowId || '',
        fileId: t.fileId || '',
        fileName: t.fileName || t.name || '',
        fileHash: fileHash || '',
        sheetName: t.sheetName || '',
      },
      data: sources.map(s => ({
        appId: s.appId || appId,
        worksheetId: s.worksheetId,
        worksheetName: s.worksheetName,
        mappings: (s.mappings || []).map(m => ({
          cell: m.cell,
          mergeRange: m.mergeRange || null,
          direction: m.direction,
          fieldName: m.controlName,
          controlId: m.controlId || null,
          controlType: m.controlType || null,
          formula: null,
          deps: null,
        })),
      })),
    };
  }

  function validateConfig() {
    if (!template || !template.rowId) return _l('请选择模板附件');
    if (!template.sheetName) return _l('请选择 Sheet');
    if (!sources.length) return _l('请至少添加一个数据表');
    for (const s of sources) {
      if (!(s.mappings || []).length) {
        return _l('「%0」尚未配置任何映射', s.worksheetName);
      }

      const unbound = (s.mappings || []).find(m => !m.controlId);

      if (unbound) {
        return _l('「%0」中单元格 %1 尚未绑定字段', s.worksheetName, unbound.cell);
      }
    }

    return '';
  }

  /**
   * 组装后端 TemplateConfigRequest（POST /excel/template-config，upsert）。
   * 配置正文存于 configJson 字符串；后端暂无草稿/发布区分，两者走同一保存接口。
   */
  function buildSaveArgs() {
    const config = buildConfig();
    return {
      appId,
      templateWorksheetId: TEMPLATE_WORKSHEET_ID,
      templateRowId: (template && template.rowId) || '',
      templateName: (template && (template.name || template.fileName)) || '',
      configJson: JSON.stringify(config),
    };
  }

  async function handleSaveDraft() {
    const invalid = validateConfig();

    if (invalid) {
      alert(invalid, 3);
      return;
    }

    setSaving(true);
    try {
      await excelCalcApi.saveTemplateConfig(buildSaveArgs());
      setDirty(false);
      alert(_l('草稿已保存'), 1);
    } catch (e) {
      alert(e.message || _l('保存草稿失败'), 2);
    } finally {
      setSaving(false);
    }
  }

  async function handlePublish() {
    const invalid = validateConfig();

    if (invalid) {
      alert(invalid, 3);
      return;
    }

    setSaving(true);
    try {
      // 后端目前仅提供单个 upsert 保存接口（无独立发布/建字段流程），发布与草稿等价
      await excelCalcApi.saveTemplateConfig(buildSaveArgs());
      setDirty(false);
      alert(_l('配置已发布，数据变更时将按模板公式自动计算'), 1);
    } catch (e) {
      alert(e.message || _l('发布失败'), 2);
    } finally {
      setSaving(false);
    }
  }

  function handleClose() {
    if (dirty) {
      Dialog.confirm({
        title: _l('未保存的修改'),
        description: _l('有未保存的修改，关闭将丢失，确定关闭？'),
        onOk: onClose,
      });
      return;
    }

    onClose();
  }

  /* ==================== 渲染 ==================== */

  const directionTypes = pickMode === 'output' ? OUTPUT_CONTROL_TYPES : INPUT_CONTROL_TYPES;
  const filteredControls =
    activeSource && activeSource.controls ? activeSource.controls.filter(c => directionTypes.includes(c.type)) : [];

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
                  <div className="excelCalcEmptyTip">{_l('请在 EXCEL模板 表中上传 .xlsx 模板附件')}</div>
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
            <TemplatePicker
              records={templateRecords}
              sheets={sheets}
              template={template}
              disabled={isBusy}
              onPickRecord={handlePickRecord}
              onPickSheet={handlePickSheet}
            />
            <DataSelector
              projectId={projectId}
              sources={sources}
              activeIndex={activeIndex}
              disabled={isBusy || !template || !template.sheetName}
              onAddSource={handleAddSource}
              onSwitchSource={handleSwitchSource}
            />
            {activeSource && (
              <React.Fragment>
                <MappingPanel
                  direction="input"
                  mappings={activeSource.mappings.filter(m => m.direction === 'input')}
                  controls={filteredControls}
                  pickMode={pickMode}
                  disabled={isBusy}
                  onStartPick={setPickMode}
                  onCancelPick={() => setPickMode(null)}
                  onChangeField={handleChangeField}
                  onRemove={handleRemoveMapping}
                />
                <MappingPanel
                  direction="output"
                  mappings={activeSource.mappings.filter(m => m.direction === 'output')}
                  controls={filteredControls}
                  pickMode={pickMode}
                  disabled={isBusy}
                  onStartPick={setPickMode}
                  onCancelPick={() => setPickMode(null)}
                  onChangeField={handleChangeField}
                  onRemove={handleRemoveMapping}
                />
              </React.Fragment>
            )}
          </ScrollView>
          <div className="excelCalcFooter">
            <Button disabled={isBusy} onClick={handleSaveDraft}>
              {_l('保存草稿')}
            </Button>
            <Button type="primary" disabled={isBusy} onClick={handlePublish}>
              {_l('发布配置')}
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
  projectId: PropTypes.string,
  onClose: PropTypes.func,
};
