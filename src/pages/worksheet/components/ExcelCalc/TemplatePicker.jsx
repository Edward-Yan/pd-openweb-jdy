import React from 'react';
import PropTypes from 'prop-types';
import { Dropdown } from 'ming-ui';

/**
 * 模板选择器：选择「EXCEL模板」表中的模板附件记录 + 该附件内的 sheet
 */
export default function TemplatePicker({ records, sheets, template, disabled, onPickRecord, onPickSheet }) {
  const recordData = records.map(r => ({
    text: r.name || r.fileName,
    value: r.rowId,
  }));
  const sheetData = sheets.map(s => ({ text: s.name, value: s.name }));

  return (
    <div className="excelCalcSection">
      <div className="excelCalcSectionTitle">
        <span className="excelCalcSectionTitleLeft">
          <i className="icon-table excelCalcSectionIcon" />
          {_l('工作表选择器')}
        </span>
        <i className="icon-settings excelCalcSectionAction" />
      </div>
      <div className="excelCalcField">
        <div className="excelCalcFieldLabel">{_l('模板附件')}</div>
        <div className="excelCalcFieldValue">
          <Dropdown
            isAppendToBody
            border
            className="w100"
            disabled={disabled || !recordData.length}
            placeholder={_l('选择模板附件')}
            noData={_l('EXCEL模板表中暂无模板附件')}
            data={recordData}
            value={template ? template.rowId : undefined}
            onChange={onPickRecord}
          />
        </div>
      </div>
      <div className="excelCalcField">
        <div className="excelCalcFieldLabel">Sheet</div>
        <div className="excelCalcFieldValue">
          <Dropdown
            isAppendToBody
            border
            className="w100"
            disabled={disabled || !sheetData.length}
            placeholder={_l('选择 Sheet')}
            noData={_l('文档打开后可选择 Sheet')}
            data={sheetData}
            value={template && template.sheetName ? template.sheetName : undefined}
            onChange={onPickSheet}
          />
        </div>
      </div>
    </div>
  );
}

TemplatePicker.propTypes = {
  records: PropTypes.arrayOf(
    PropTypes.shape({
      rowId: PropTypes.string,
      name: PropTypes.string,
      fileId: PropTypes.string,
      fileName: PropTypes.string,
    }),
  ),
  sheets: PropTypes.arrayOf(PropTypes.shape({ name: PropTypes.string })),
  template: PropTypes.shape({
    rowId: PropTypes.string,
    fileId: PropTypes.string,
    fileName: PropTypes.string,
    sheetName: PropTypes.string,
  }),
  disabled: PropTypes.bool,
  onPickRecord: PropTypes.func,
  onPickSheet: PropTypes.func,
};
