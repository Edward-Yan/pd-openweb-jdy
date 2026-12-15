import React from 'react';
import PropTypes from 'prop-types';
import { Select } from 'ming-ui/antd-components';

/**
 * 模板选择器：展示当前模板附件（由打开配置弹框的记录决定，只读不可切换）+ 选择该附件内的 sheet
 */
export default function TemplatePicker({ sheets, template, disabled, onPickSheet }) {
  const sheetOptions = sheets.map(s => ({ label: s.name, value: s.name }));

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
          <div
            className="excelCalcTemplateStatic"
            title={(template && (template.name || template.fileName)) || ''}
          >
            {(template && (template.name || template.fileName)) || _l('未选择模板')}
          </div>
        </div>
      </div>
      <div className="excelCalcField">
        <div className="excelCalcFieldLabel">Sheet</div>
        <div className="excelCalcFieldValue">
          <Select
            style={{ width: '100%' }}
            variant="outlined"
            disabled={disabled || !sheetOptions.length}
            placeholder={_l('选择 Sheet')}
            notFoundContent={_l('文档打开后可选择 Sheet')}
            getPopupContainer={() => document.body}
            options={sheetOptions}
            value={template && template.sheetName ? template.sheetName : undefined}
            onChange={onPickSheet}
          />
        </div>
      </div>
    </div>
  );
}

TemplatePicker.propTypes = {
  sheets: PropTypes.arrayOf(PropTypes.shape({ name: PropTypes.string })),
  template: PropTypes.shape({
    rowId: PropTypes.string,
    fileId: PropTypes.string,
    fileName: PropTypes.string,
    sheetName: PropTypes.string,
  }),
  disabled: PropTypes.bool,
  onPickSheet: PropTypes.func,
};
