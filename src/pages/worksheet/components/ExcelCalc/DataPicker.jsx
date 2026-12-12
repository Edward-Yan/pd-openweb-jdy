import React, { useState } from 'react';
import PropTypes from 'prop-types';
import SelectOtherWorksheetDialog from 'src/pages/worksheet/components/SelectWorksheet/SelectOtherWorksheetDialog';

/**
 * 数据选择器：选择本模板配置服务的目标数据表（可跨应用），
 * 关联关系随 configJson 存入模板记录（dataAppId/dataWorksheetId）。
 */
export default function DataPicker({
  dataAppId,
  dataWorksheetId,
  dataWorksheetName,
  dataAppName,
  disabled,
  onPick,
}) {
  const [pickerVisible, setPickerVisible] = useState(false);
  // SelectOtherWorksheetDialog 按组织过滤应用列表（参考 src/common/global.js 的 currentProjectId 兜底链）
  const projectId =
    localStorage.getItem('currentProjectId') || _.get(md, 'global.Account.projects[0].projectId') || '';

  const openPicker = () => {
    if (!disabled) {
      setPickerVisible(true);
    }
  };

  return (
    <div className="excelCalcSection">
      <div className="excelCalcSectionTitle">
        <span className="excelCalcSectionTitleLeft">
          <i className="icon-table excelCalcSectionIcon" />
          {_l('数据选择器')}
        </span>
        <i className="icon-settings excelCalcSectionAction" onClick={openPicker} />
      </div>
      <div className="excelCalcField">
        <div className="excelCalcFieldLabel">{_l('数据表')}</div>
        <div className="excelCalcFieldValue">
          <div
            className="excelCalcTemplateStatic"
            title={[dataAppName, dataWorksheetName].filter(Boolean).join(' / ')}
            onClick={openPicker}
          >
            {dataWorksheetId ? dataWorksheetName || dataWorksheetId : _l('请选择数据表')}
          </div>
        </div>
      </div>
      {pickerVisible && (
        <SelectOtherWorksheetDialog
          visible
          projectId={projectId}
          currentAppId={dataAppId || undefined}
          selectedAppId={dataAppId || undefined}
          selectedWorksheetId={dataWorksheetId || undefined}
          worksheetType={0}
          title={_l('数据选择器')}
          onHide={() => setPickerVisible(false)}
          onOk={(selectedAppId, selectedWorksheetId, worksheet) => {
            onPick(
              selectedAppId,
              selectedWorksheetId,
              (worksheet && worksheet.workSheetName) || '',
              (worksheet && worksheet.appName) || '',
            );
          }}
        />
      )}
    </div>
  );
}

DataPicker.propTypes = {
  dataAppId: PropTypes.string,
  dataWorksheetId: PropTypes.string,
  dataWorksheetName: PropTypes.string,
  dataAppName: PropTypes.string,
  disabled: PropTypes.bool,
  onPick: PropTypes.func,
};
