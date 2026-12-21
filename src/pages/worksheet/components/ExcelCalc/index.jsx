import React, { lazy, Suspense } from 'react';
import PropTypes from 'prop-types';

const ExcelCalcConfigDialog = lazy(() => import('./ExcelCalcConfigDialog'));

/**
 * 「配置模板」入口：仅在 visible 时懒加载并渲染配置弹框。
 * 由 RecordForm/Operates.jsx 挂载，关闭即卸载（Filez iframe 随之销毁）。
 */
export default function ExcelCalcEntry(props) {
  if (!props.visible) return null;
  return (
    <Suspense fallback={null}>
      <ExcelCalcConfigDialog {...props} />
    </Suspense>
  );
}

ExcelCalcEntry.propTypes = {
  visible: PropTypes.bool,
  worksheetId: PropTypes.string,
  recordId: PropTypes.string,
  appId: PropTypes.string,
  projectId: PropTypes.string,
  onClose: PropTypes.func,
  onUpdateRow: PropTypes.func,
};

export { buildConfigButton, buildFillButton } from './config';
export { default as FillDataDialog } from './FillDataDialog';
