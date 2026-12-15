import React, { Component } from 'react';
import _ from 'lodash';
import PropTypes from 'prop-types';
import ExcelCalcEntry, { buildConfigButton, buildFillButton, FillDataDialog } from 'src/pages/worksheet/components/ExcelCalc';
import { preloadExcelAppConfig } from 'src/api/excelCalc';
import RecordInfoContext from '../RecordInfoContext';
import CustomButtonsAutoWidth from './CustomButtons/CustomButtonsAutoWidth';

export default class Operates extends Component {
  static contextType = RecordInfoContext;
  static propTypes = {
    iseditting: PropTypes.bool,
    recordbase: PropTypes.shape({}),
    recordinfo: PropTypes.shape({}),
    view: PropTypes.shape({}),
    sideVisible: PropTypes.bool,
    sheetSwitchPermit: PropTypes.arrayOf(PropTypes.shape({})),
    addRefreshEvents: PropTypes.func,
    reloadRecord: PropTypes.func,
    hideRecordInfo: PropTypes.func,
    onUpdate: PropTypes.func,
    onDelete: PropTypes.func,
    hideFav: PropTypes.bool,
  };

  state = {
    btnDisable: {},
    customBtns: [],
    excelcalcVisible: false,
    fillVisible: false,
    // 当前应用的应用配置（PAGS 新架构，后端 GET /excel/app-config 读取）
    // config: [{ worksheetId, worksheetName, opType: 'excel'|'template', templateWorksheetId }]
    excelcalcConfig: [],
  };

  componentDidMount() {
    this.loadBtns();
    this.loadExcelCalcConfig();
    this.props.setRef(this);
    this.props.addRefreshEvents('loadcustombtns', () => {
      setTimeout(() => {
        this.setState({ btnDisable: {} });
      }, 500);
      this.loadBtns();
    });
  }

  componentDidUpdate(prevProps) {
    if (prevProps !== this.props) {
      if (
        this.props.recordbase.recordId !== prevProps.recordbase.recordId ||
        (this.props.recordbase.viewId && this.props.recordbase.viewId !== prevProps.recordbase.viewId)
      ) {
        this.loadBtns(this.props.recordbase.recordId, this.props.recordbase.viewId);
        this.setState({
          btnDisable: {},
        });
      }

      // 切换到其他应用的记录详情时，重新拉取该应用的应用配置
      if (this.props.recordbase.appId !== prevProps.recordbase.appId) {
        this.loadExcelCalcConfig();
      }
    }
  }

  /**
   * 读取当前应用的应用配置（PAGS 新架构）。
   * 配置已在进入应用时（WorkSheet 挂载）预加载进缓存——此处命中缓存同步取值，
   * 偶发缓存未命中（预加载未完成）时复用预加载 Promise，不重复发请求。
   * 未登记/配置非法时结果为 null，视为不注入按钮。
   */
  loadExcelCalcConfig() {
    const appId = this.props.recordbase && this.props.recordbase.appId;
    if (!appId) return;

    preloadExcelAppConfig(appId).then(res => {
      this.setState({ excelcalcConfig: (res && res.config) || [] });
    });
  }

  componentWillUnmount() {
    if (this.resizeOb) {
      this.resizeOb.unobserve(this.customButtonsCon.current);
      this.resizeOb.disconnect();
      delete this.resizeOb;
    }
  }

  customButtonsCon = React.createRef();

  loadBtns = async (rowId, viewId) => {
    const { updateAiActionButtons } = this.props;
    const { api } = this.context;
    const buttons = await api().getWorksheetBtns(rowId ? { rowId, ...(viewId ? { viewId } : {}) } : {});
    const enabledButtons = buttons.filter(btn => btn.status !== 0);
    updateAiActionButtons(enabledButtons.filter(btn => btn.btnType === 1 && !btn.disabled));
    this.setState({
      customBtns: enabledButtons.filter(btn => btn.btnType === 0),
    });
  };

  disableCustomButton = btnId => {
    this.setState({
      btnDisable: { ...this.state.btnDisable, [btnId]: true },
    });
  };

  render() {
    const {
      isCharge,
      iseditting,
      recordbase,
      recordinfo,
      view,
      reloadRecord,
      hideRecordInfo,
      onUpdate,
      customBtnTriggerCb,
      sheetSwitchPermit,
      isDraft,
      isRecordLock,
    } = this.props;
    const { customBtns, btnDisable } = this.state;
    const { viewId, worksheetId, recordId, appId } = recordbase;
    const advancedSetting = _.get(view, 'advancedSetting') || {};
    // 自定义 EXCEL 计算（PAGS 新架构）：当前工作表在应用配置中登记时，按 opType 注入对应按钮
    // opType=template →「配置模板」；opType=excel →「填写数据」（弹框 P3 实现，当前占位提示）
    const excelCalcEntry = this.state.excelcalcConfig.find(entry => entry.worksheetId === worksheetId);
    const excelcalcBtns = !excelCalcEntry
      ? []
      : excelCalcEntry.opType === 'template'
        ? [buildConfigButton(() => this.setState({ excelcalcVisible: true }))]
        : [buildFillButton(() => this.setState({ fillVisible: true }))];
    if (iseditting) return <div className="flex" style={{ lineHeight: 1, overflowX: 'hidden' }}></div>;
    return (
      <React.Fragment>
        <div className="flex" style={{ lineHeight: 1, overflowX: 'hidden' }} ref={this.customButtonsCon}>
          <div className="customButtons">
            <CustomButtonsAutoWidth
              type="button"
              isCharge={isCharge}
              iseditting={iseditting}
              viewId={viewId}
              appId={appId}
              worksheetId={worksheetId}
              recordId={recordId}
              {..._.pick(recordinfo, ['projectId', 'entityName'])}
              buttons={[...customBtns, ...excelcalcBtns]}
              detailgroup={advancedSetting.detailgroup}
              detailbtns={advancedSetting.detailbtns}
              btnDisable={btnDisable}
              reloadRecord={reloadRecord}
              isRecordLock={isRecordLock}
              loadBtns={this.loadBtns}
              onUpdate={onUpdate}
              hideRecordInfo={hideRecordInfo}
              onHideMoreBtn={() => {}}
              onButtonClick={this.disableCustomButton}
              triggerCallback={customBtnTriggerCb}
              sheetSwitchPermit={sheetSwitchPermit}
              isDraft={isDraft}
              isEditLock={!!recordbase.editLockedUser}
            />
          </div>
        </div>
        {excelcalcBtns.length > 0 && (
          <React.Fragment>
            <ExcelCalcEntry
              visible={!!this.state.excelcalcVisible && excelCalcEntry.opType === 'template'}
              worksheetId={worksheetId}
              recordId={recordId}
              appId={appId}
              projectId={recordinfo.projectId}
              onClose={() => this.setState({ excelcalcVisible: false })}
            />
            <FillDataDialog
              visible={!!this.state.fillVisible && excelCalcEntry.opType === 'excel'}
              worksheetId={worksheetId}
              recordId={recordId}
              appId={appId}
              onClose={() => {
                this.setState({ fillVisible: false });
                // 输出回填已写库：详情表单从服务端重拉，避免显示旧值
                reloadRecord && reloadRecord();
              }}
            />
          </React.Fragment>
        )}
      </React.Fragment>
    );
  }
}
