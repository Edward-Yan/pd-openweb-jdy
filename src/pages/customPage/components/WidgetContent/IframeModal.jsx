import React from 'react';
import { CloseOutlined } from '@ant-design/icons';
import { Modal } from 'antd';
import styled from 'styled-components';

const BodyWrap = styled.div`
  position: relative;
`;

const CloseBtn = styled.button`
  position: absolute;
  top: -24px;
  right: -24px;
  z-index: 10;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: rgba(0, 0, 0, 0.45);
  font-size: 16px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    color 0.2s,
    background 0.2s;

  &:hover {
    color: rgba(0, 0, 0, 0.85);
    background: rgba(0, 0, 0, 0.04);
  }

  &:focus {
    outline: none;
  }
`;

const IframeWrap = styled.div`
  width: 100%;
  height: 90vh;
  border: 1px solid var(--color-border-secondary, #e8e8e8);
  border-radius: 4px;
  overflow: hidden;
  background-color: var(--color-background-primary);

  iframe {
    width: 100%;
    height: 100%;
    border: none;
    display: block;
  }
`;

/**
 * 弹框 + iframe 组件（仅网页端使用）
 *
 * 居中 90% 宽弹框，右上角 × / 遮罩点击 / ESC 键关闭
 * 移动端已改为直接打开认证中心页面，不再使用 iframe 弹框
 *
 * @param {object} props
 * @param {boolean} props.visible - 是否显示
 * @param {string} props.src - iframe 地址
 * @param {string} [props.title] - 标题
 * @param {() => void} props.onClose - 关闭回调（遮罩/ESC/关闭按钮都会触发）
 * @param {() => void} [props.afterClose] - 关闭后额外回调（用于刷新列表等）
 */
export default function IframeModal({ visible, src, title = '详情', onClose, afterClose }) {
  const handleClose = () => {
    onClose && onClose();
    afterClose && afterClose();
  };

  return (
    <Modal
      open={visible}
      closable={false}
      width="90%"
      footer={null}
      onCancel={handleClose}
      maskClosable={true}
      keyboard={true}
      destroyOnHidden={true}
      centered={true}
      style={{ maxWidth: 1680 }}
      styles={{ body: { borderRadius: 5, padding: 5 } }}
    >
      <BodyWrap>
        <CloseBtn type="button" onClick={handleClose} title={_l('关闭')}>
          <CloseOutlined />
        </CloseBtn>
        {visible && src && (
          <IframeWrap>
            <iframe src={src} allow="fullscreen" allowFullScreen title={title} />
          </IframeWrap>
        )}
      </BodyWrap>
    </Modal>
  );
}
