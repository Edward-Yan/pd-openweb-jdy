import React from 'react';
import PropTypes from 'prop-types';
import { Icon } from 'ming-ui';
import ControlSelect from 'src/pages/worksheet/components/ControlSelect';

const DIRECTION_NAME = { input: _l('输入配置'), output: _l('输出配置') };

/**
 * 输入/输出映射面板：单元格（拾取）→ 列字段 绑定列表
 */
export default function MappingPanel({
  direction,
  mappings,
  controls,
  pickMode,
  disabled,
  onStartPick,
  onCancelPick,
  onChangeField,
  onRemove,
}) {
  const isPicking = pickMode === direction;
  const colorTypes = direction === 'input' ? 'isInput' : 'isOutput';
  const sectionIcon = direction === 'input' ? 'icon-download' : 'icon-upload';

  return (
    <div className="excelCalcSection">
      <div className="excelCalcSectionTitle">
        <span className="excelCalcSectionTitleLeft">
          <i className={`${sectionIcon} excelCalcSectionIcon`} />
          {DIRECTION_NAME[direction]}
        </span>
        <span
          className="excelCalcSectionAction excelCalcAddBtn"
          onClick={() => {
            if (disabled) return;
            if (isPicking) onCancelPick();
            else onStartPick(direction);
          }}
        >
          {isPicking ? (
            <span className="excelCalcFinishBtn">{_l('完成')}</span>
          ) : (
            <i className="icon-plus" />
          )}
        </span>
      </div>
      {isPicking && (
        <div className="excelCalcPickTip">
          {_l(
            '请连续点选左侧表格中要%0的单元格；再次点击已配置单元格可删除该映射；点击「完成」结束',
            direction === 'input' ? _l('回填') : _l('回写'),
          )}
        </div>
      )}
      <div className="excelCalcMappingList">
        {mappings.map(m => (
          <div key={m.id} className="excelCalcMappingItem">
            <span className={`excelCalcCellTag ${colorTypes}`}>
              <i className="excelCalcCellDot" />
              {_l('单元格')}
            </span>
            <span
              className={`excelCalcCellInput ${colorTypes}`}
              title={m.mergeRange ? `${m.cell}（${m.mergeRange}）` : m.cell}
            >
              {m.cell}
            </span>
            {/* 输入/输出映射都必须绑定字段：输入用于打开填写时按数据记录值回填，输出用于计算回填 */}
            <div className="excelCalcFieldSelect">
              <ControlSelect
                disabled={disabled}
                selected={m.controlId || undefined}
                controls={controls}
                onChange={control => onChangeField(m.id, control)}
              />
            </div>
            <Icon icon="delete1" className="excelCalcRemove" onClick={() => !disabled && onRemove(m.id)} />
          </div>
        ))}
        {!mappings.length && (
          <div className="excelCalcEmpty">
            {direction === 'input' ? _l('尚未配置输入单元格') : _l('尚未配置输出单元格')}
          </div>
        )}
      </div>
    </div>
  );
}

MappingPanel.propTypes = {
  direction: PropTypes.oneOf(['input', 'output']),
  mappings: PropTypes.arrayOf(
    PropTypes.shape({
      id: PropTypes.string,
      cell: PropTypes.string,
      mergeRange: PropTypes.string,
      controlId: PropTypes.string,
      controlName: PropTypes.string,
      controlType: PropTypes.number,
    }),
  ),
  controls: PropTypes.arrayOf(PropTypes.shape({})),
  pickMode: PropTypes.oneOf(['input', 'output', null]),
  disabled: PropTypes.bool,
  /** 开始批量拾取（+ 号点击） */
  onStartPick: PropTypes.func,
  /** 结束批量拾取（「完成」按钮点击） */
  onCancelPick: PropTypes.func,
  onChangeField: PropTypes.func,
  onRemove: PropTypes.func,
};
