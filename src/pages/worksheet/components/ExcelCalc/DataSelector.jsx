import React, { useState } from 'react';
import PropTypes from 'prop-types';
import SelectOtherWorksheetDialog from 'src/pages/worksheet/components/SelectWorksheet/SelectOtherWorksheetDialog/SelectOtherWorksheetDialog';

/**
 * 数据选择器：配置映射的数据表（支持多个数据源，可跨应用选择，需对目标应用有编辑权限）
 */
export default function DataSelector({ projectId, sources, activeIndex, disabled, onAddSource, onSwitchSource }) {
  const [dialogVisible, setDialogVisible] = useState(false);

  const handleAdd = (appId, worksheetId, info) => {
    setDialogVisible(false);
    if (sources.some(s => s.worksheetId === worksheetId)) {
      alert(_l('该工作表已在数据源列表中'), 3);
      return;
    }

    onAddSource({
      appId,
      worksheetId,
      worksheetName: (info && (info.workSheetName || info.worksheetName)) || worksheetId,
      controls: [],
      mappings: [],
    });
  };

  return (
    <div className="excelCalcSection">
      <div className="excelCalcSectionTitle">
        <span className="excelCalcSectionTitleLeft">
          <i className="icon-filter excelCalcSectionIcon" />
          {_l('数据选择器')}
        </span>
        <span className="excelCalcSectionAction">
          <i className="icon-settings" />
        </span>
      </div>
      <div className="excelCalcSources">
        {sources.map((s, i) => (
          <span
            key={`${s.appId}-${s.worksheetId}`}
            className={`excelCalcSourceItem${i === activeIndex ? ' isActive' : ''}`}
            title={s.worksheetName}
            onClick={() => onSwitchSource(i)}
          >
            {s.worksheetName}
          </span>
        ))}
        {!sources.length && <span className="excelCalcEmpty">{_l('尚未添加数据表')}</span>}
      </div>
      <span className="excelCalcAddBtn" onClick={() => !disabled && setDialogVisible(true)}>
        <i className="icon-plus" />
        {_l('添加工作表')}
      </span>
      {dialogVisible && (
        <SelectOtherWorksheetDialog
          projectId={projectId}
          worksheetType={0}
          visible
          title={_l('选择数据表')}
          description={_l('映射的输入/输出字段将绑定到该工作表的列字段')}
          onOk={handleAdd}
          onHide={() => setDialogVisible(false)}
        />
      )}
    </div>
  );
}

DataSelector.propTypes = {
  projectId: PropTypes.string,
  sources: PropTypes.arrayOf(
    PropTypes.shape({
      appId: PropTypes.string,
      worksheetId: PropTypes.string,
      worksheetName: PropTypes.string,
    }),
  ),
  activeIndex: PropTypes.number,
  disabled: PropTypes.bool,
  onAddSource: PropTypes.func,
  onSwitchSource: PropTypes.func,
};
