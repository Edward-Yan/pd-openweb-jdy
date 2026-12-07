import React, { Component } from 'react';
import _ from 'lodash';
import PropTypes from 'prop-types';
import ExcelCalcEntry, { buildConfigButton } from 'src/pages/worksheet/components/ExcelCalc';
import excelCalcApi from 'src/api/excelCalc';
import RecordInfoContext from '../RecordInfoContext';
import CustomButtonsAutoWidth from './CustomButtonsAutoWidth';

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
    // 当前应用在执行应用配置表中登记的「模板表id」列表（后端 GET /excel/template-tables 读取）
    excelcalcTemplateIds: [],
  };

  componentDidMount() {
    this.loadBtns();
    this.loadExcelCalcTemplateIds();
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

      // 切换到其他应用的记录详情时，重新拉取该应用登记的模板表
      if (this.props.recordbase.appId !== prevProps.recordbase.appId) {
        this.loadExcelCalcTemplateIds();
      }
    }
  }

  /** 拉取当前应用在执行应用配置表中登记的模板表 id；无配置记录时后端报错，视为非模板表 */
  loadExcelCalcTemplateIds() {
    const appId = this.props.recordbase && this.props.recordbase.appId;
    if (!appId) return;

    excelCalcApi
      .listTemplateTables({ appId })
      .then(res => {
        this.setState({ excelcalcTemplateIds: (res && res.templateTableIds) || [] });
      })
      .catch(() => {
        this.setState({ excelcalcTemplateIds: [] });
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
    // 自定义 EXCEL 计算：当前工作表是该应用在执行应用配置表中登记的「模板表」时，注入「配置模板」按钮
    const excelcalcBtns = this.state.excelcalcTemplateIds.includes(worksheetId)
      ? [buildConfigButton(() => this.setState({ excelcalcVisible: true }))]
      : [];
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
          <ExcelCalcEntry
            visible={!!this.state.excelcalcVisible}
            worksheetId={worksheetId}
            recordId={recordId}
            appId={appId}
            projectId={recordinfo.projectId}
            onClose={() => this.setState({ excelcalcVisible: false })}
          />
        )}
      </React.Fragment>
    );
  }
}
