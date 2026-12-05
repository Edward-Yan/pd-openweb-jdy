/**
 * Excel 地址工具（纯函数）
 *
 * 说明：Filez SDK 在当前版本（v8.3.1.0）的 Range 对象上未发现 getAddress 方法（sdk.js 全文检索为 0），
 * 因此地址一律本地由 row/column 计算；INDEX_BASE 为行列基数，需以 PoC 实测校准（见实施计划步骤 4）。
 */

/**
 * Filez SelectionChange 回传的 row/column 基数（0 = 从 0 起，1 = 从 1 起）。
 * 实测前先按 1 处理；PoC 输出打印实际值后校准。
 */
export const INDEX_BASE = 1;

/** 列号转字母：1 -> A, 26 -> Z, 27 -> AA */
export function colToLetter(col) {
  let n = Math.max(1, Math.floor(col));
  let s = '';

  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }

  return s;
}

/** (row, col) -> 'A1'（含 INDEX_BASE 偏移） */
export function a1FromRowCol(row, col) {
  return `${colToLetter(col - (INDEX_BASE - 1))}${row - (INDEX_BASE - 1)}`;
}

/** 解析 'C4' -> { col: 3, row: 4 }（不含 INDEX_BASE 偏移，纯 A1 语义） */
export function parseA1(a1) {
  const m = /^([A-Za-z]+)(\d+)$/.exec(String(a1 || '').trim());
  if (!m) return null;
  let col = 0;

  for (const ch of m[1].toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }

  return { col, row: parseInt(m[2], 10) };
}

/** 'C4' -> 'D4' 之类：行内右移 offset 列 */
export function shiftCol(a1, offset) {
  const p = parseA1(a1);
  if (!p) return a1;
  return `${colToLetter(p.col + offset)}${p.row}`;
}

/** 'C4:D4' -> 左上角锚点 'C4'；非法/单格返回原值 */
export function anchorOfRange(a1OrRange) {
  return String(a1OrRange || '')
    .split(':')[0]
    .toUpperCase();
}

/** 'C4:D4' -> 'C4:D4'；'C4' -> null（非区域） */
export function rangePart(a1OrRange) {
  const s = String(a1OrRange || '').toUpperCase();
  return s.includes(':') ? s : null;
}

/** (row, col, endRow, endColumn) -> 'C4:D4'；单格返回 'C4' */
export function rangeA1(row, col, endRow = row, endColumn = col) {
  const start = a1FromRowCol(Math.min(row, endRow), Math.min(col, endColumn));
  const end = a1FromRowCol(Math.max(row, endRow), Math.max(col, endColumn));
  return start === end ? start : `${start}:${end}`;
}

/** 判断 a1 是否落在区域内（含边界） */
export function inRange(a1, range) {
  const p = parseA1(anchorOfRange(a1));
  if (!p || !range) return false;
  const [start, end] = String(range).split(':');
  const ps = parseA1(start);
  const pe = parseA1(end || start);
  if (!ps || !pe) return false;
  return (
    p.row >= Math.min(ps.row, pe.row) &&
    p.row <= Math.max(ps.row, pe.row) &&
    p.col >= Math.min(ps.col, pe.col) &&
    p.col <= Math.max(ps.col, pe.col)
  );
}

/** 两个区域是否相交（含重叠、包含） */
export function rangesIntersect(rangeA, rangeB) {
  if (!rangeA || !rangeB) return false;
  const [aS, aE] = String(rangeA).split(':');
  const [bS, bE] = String(rangeB).split(':');
  const as = parseA1(aS);
  const ae = parseA1(aE || aS);
  const bs = parseA1(bS);
  const be = parseA1(bE || bS);
  if (!as || !ae || !bs || !be) return false;
  return (
    Math.min(as.row, ae.row) <= Math.max(bs.row, be.row) &&
    Math.max(as.row, ae.row) >= Math.min(bs.row, be.row) &&
    Math.min(as.col, ae.col) <= Math.max(bs.col, be.col) &&
    Math.max(as.col, ae.col) >= Math.min(bs.col, be.col)
  );
}
