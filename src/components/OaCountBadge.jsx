import React from 'react';
import styled from 'styled-components';

const Badge = styled.span`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  margin-left: 6px;
  border-radius: 8px;
  background: #f44336;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  flex-shrink: 0;
  box-sizing: border-box;
  vertical-align: middle;
`;

/**
 * OA 侧栏数量角标（红底白字圆角）
 */
export default function OaCountBadge({ count, className }) {
  if (count == null || count === '') return null;
  const num = Number(count);
  if (!Number.isFinite(num) || num <= 0) return null;
  const text = num > 99 ? '99+' : String(num);
  return <Badge className={className}>{text}</Badge>;
}
