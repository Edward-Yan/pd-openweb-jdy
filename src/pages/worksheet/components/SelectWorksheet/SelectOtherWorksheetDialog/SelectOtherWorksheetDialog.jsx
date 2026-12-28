import React, { Component } from 'react';
import cx from 'classnames';
import _ from 'lodash';
import PropTypes from 'prop-types';
import { Button, Dialog, Dropdown } from 'ming-ui';
import homeAppAjax from 'src/api/homeApp';
import syncTaskApi from 'src/pages/integration/api/syncTask';
import { canEditApp } from 'src/pages/worksheet/redux/actions/util';
import './SelectOtherWorksheetDialog.less';

export default class extends Component {
  static propTypes = {
    projectId: PropTypes.string,
    worksheetType: PropTypes.number, // 工作表类型 0: 工作表 1: 自定义页面 2: 聚合表
    selectedAppId: PropTypes.string, // 已选中的应用id
    selectedWorksheetId: PropTypes.string, // 已选中的工作表id
    visible: PropTypes.bool,
    onOk: PropTypes.func,
    onHide: PropTypes.func,
    onlyApp: PropTypes.bool, // 仅选择应用
    title: PropTypes.string, // 标题
    description: PropTypes.string, // 描述
    hideAppLabel: PropTypes.bool, // 隐藏应用标题
    filterAppIds: PropTypes.array, // 应用白名单（归一化比对：去连字符小写）；不传或为空则不过滤
    ignoreAppRole: PropTypes.bool, // 跳过「管理员/开发者」应用级角色过滤（有权限访问即可选）
    loadAllowedWorksheetIds: PropTypes.func, // (appId) => Promise<string[]|null>：工作表白名单（按所选应用查询）；不传则不过滤
  };
  constructor(props) {
    super(props);
    this.state = {
      myApps: [],
      selectedAppId: props.selectedAppId,
      worksheetsOfSelectedApp: [],
      selectedWorksheetId: props.selectedWorksheetId,
    };
  }
  componentDidMount() {
    const { projectId, currentAppId, filterAppIds, ignoreAppRole } = this.props;
    homeAppAjax.getAllHomeApp().then(data => {
      let apps = [];

      if (projectId) {
        apps = _.flatten(
          data.validProject.filter(project => project.projectId === projectId).map(project => project.projectApps),
        ).concat(data.externalApps.filter(app => app.projectId === projectId));
      } else {
        apps = data.aloneApps;
      }

      // 应用白名单过滤（与执行应用配置表登记应用取交集）：appId 归一化后比对
      const allowedAppIds = (filterAppIds || []).map(id => String(id).replace(/-/g, '').toLowerCase());
      this.setState({
        myApps: apps
          .filter(app => (ignoreAppRole || canEditApp(app.permissionType)) && !app.isLock)
          .filter(app => !allowedAppIds.length || allowedAppIds.includes(String(app.id).replace(/-/g, '').toLowerCase()))
          .map(app =>
            app.id === currentAppId
              ? { text: _l('%0  (本应用)', app.name), value: app.id }
              : { text: app.name, value: app.id },
          ),
      });
    });
    if (this.props.selectedAppId) {
      this.loadWorksheetsOfApp(this.props.selectedAppId);
    }
  }
  loadWorksheetsOfApp(appId) {
    const { projectId, worksheetType, loadAllowedWorksheetIds } = this.props;

    if (worksheetType === 2) {
      syncTaskApi
        .list({ projectId, appId, pageNo: 0, pageSize: 9999, taskType: 1 }, { isAggTable: true })
        .then(data => {
          this.setState({
            worksheetsOfSelectedApp: data.content
              .filter(o => o.aggTableTaskStatus !== 0)
              .map(({ name, worksheetId }) => ({ text: name, value: worksheetId })),
          });
        });
    } else {
      // 工作表白名单（如执行应用配置登记的 opType=excel 数据表）与工作表列表并行获取后过滤；
      // 白名单获取失败/返回 null 时不过滤（fail-open）
      const fetchAllowed = loadAllowedWorksheetIds
        ? Promise.resolve(loadAllowedWorksheetIds(appId)).catch(() => null)
        : Promise.resolve(null);
      Promise.all([homeAppAjax.getWorksheetsByAppId({ appId, type: worksheetType }), fetchAllowed])
        .then(([data, allowedIds]) => {
          const allowed = Array.isArray(allowedIds) ? allowedIds : [];
          this.setState({
            worksheetsOfSelectedApp: data
              .filter(o => o.createType !== 1)
              .filter(o => !allowed.length || allowed.includes(o.workSheetId))
              .map(sheet => ({ text: sheet.workSheetName, value: sheet.workSheetId })),
          });
        });
    }
  }
  render() {
    const { visible, onHide, worksheetType, onOk, className, onlyApp, title, description, hideAppLabel, disabled } =
      this.props;
    const { myApps, worksheetsOfSelectedApp, selectedAppId, selectedWorksheetId } = this.state;
    const worksheetTypeName =
      worksheetType === 1 ? _l('自定义页面') : worksheetType === 2 ? _l('聚合表') : _l('工作表');

    return (
      <Dialog
        dialogClasses={className}
        className={cx('selectWorksheetDialog')}
        visible={visible}
        anim={false}
        title={title || _l('选择其他应用下的%0', worksheetTypeName)}
        description={description}
        footer={null}
        width={480}
        onCancel={onHide}
        onOk={() => {}}
      >
        <div className="formItem">
          {!hideAppLabel && <div className="label">{_l('应用')}</div>}
          <div className="content">
            <Dropdown
              isAppendToBody
              border
              openSearch
              className="w100"
              disabled={disabled}
              menuClass="selectWorksheetDropdownMenu"
              placeholder={_l('请选择你作为管理员或开发者的应用')}
              noData={_l('没有可选的应用')}
              defaultValue={selectedAppId}
              data={myApps}
              onChange={value => {
                this.setState({ selectedAppId: value, selectedWorksheetId: undefined });
                !onlyApp && this.loadWorksheetsOfApp(value);
              }}
            />
          </div>
        </div>
        {!onlyApp && (
          <div className="formItem">
            <div className="label">{worksheetTypeName}</div>
            <div className="content">
              <Dropdown
                isAppendToBody
                border
                openSearch
                disabled={!selectedAppId}
                className="w100"
                menuClass="selectWorksheetDropdownMenu"
                placeholder={_l('选择') + worksheetTypeName}
                noData={_l('没有可选的') + worksheetTypeName}
                value={
                  selectedWorksheetId && _.find(worksheetsOfSelectedApp, w => w.value === selectedWorksheetId)
                    ? selectedWorksheetId
                    : undefined
                }
                data={worksheetsOfSelectedApp}
                onChange={value => {
                  this.setState({ selectedWorksheetId: value });
                }}
              />
            </div>
          </div>
        )}

        <div className="btns TxtRight mTop32">
          <Button
            type="link"
            onClick={e => {
              e.stopPropagation();
              onHide();
            }}
          >
            {_l('取消')}
          </Button>
          <Button
            disabled={!selectedAppId || (!onlyApp && !_.find(worksheetsOfSelectedApp, w => w.value === selectedWorksheetId))}
            onClick={e => {
              e.stopPropagation();
              const selectedWrorkesheet = _.find(worksheetsOfSelectedApp, w => w.value === selectedWorksheetId);
              onOk(
                selectedAppId,
                selectedWorksheetId,
                selectedWrorkesheet && {
                  workSheetName: selectedWrorkesheet.text,
                  workSheetId: selectedWrorkesheet.value,
                  appName: myApps.find(item => item.value === selectedAppId).text,
                },
              );
              onHide();
            }}
          >
            {_l('确定')}
          </Button>
        </div>
      </Dialog>
    );
  }
}
