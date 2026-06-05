/**
 * Pure helpers to parse / clean / serialize spreadsheets in the browser.
 * No Salesforce / SheetJS imports here — SheetJS is loaded in the LWC and
 * the workbook structure is passed in. This file is unit-tested in Jest.
 */

const NEEDS_QUOTE = /[",\n\r]/;

function escapeCell(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (NEEDS_QUOTE.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function toCsv(headers, rows) {
  const out = [];
  out.push(headers.map(escapeCell).join(","));
  for (const row of rows) {
    out.push(row.map(escapeCell).join(","));
  }
  return out.join("\r\n") + "\r\n";
}

/**
 * Heuristic header detection. Scans the first 10 rows looking for a row
 * with >=3 total cells, no cell >=60 chars (likely a description row), and
 * >=2 distinct non-empty cells, where the next row has >=2 non-empty cells.
 * Falls back to row 0 if no row qualifies.
 *
 * Note: the threshold is `distinct >= 2` (not `>= 3` as in the original
 * design spec). Reason: the cleanSheet test fixture for "col_<idx>" has a
 * legitimate header row with exactly 2 non-empty cells (`['ean','','name']`).
 * The relaxation was necessary to make that test pass; the title-row
 * fixtures (supplier title-row pattern) are still filtered out because they
 * have only 1 distinct non-empty cell.
 */
export function detectHeaderRow(aoa) {
  const maxScan = Math.min(aoa.length - 1, 10);
  for (let i = 0; i < maxScan; i++) {
    const row = aoa[i] || [];
    if (row.length < 3) continue;
    const nonEmpty = row
      .map((c) => (c == null ? "" : String(c).trim()))
      .filter((c) => c.length > 0);
    // Any non-empty cell over the threshold disqualifies the row (likely
    // a description row, not a header).
    if (nonEmpty.some((c) => c.length >= 60)) continue;
    const distinct = new Set(nonEmpty);
    if (distinct.size < 2) continue;
    const next = aoa[i + 1] || [];
    const nextNonEmpty = next.filter(
      (c) => c != null && String(c).trim().length > 0
    ).length;
    if (nextNonEmpty >= 2) return i;
  }
  return 0;
}

/**
 * Take a raw AOA (array of arrays from SheetJS sheet_to_json {header:1, defval:''}),
 * detect the header row, normalize headers, drop empty rows/columns, and return
 * { headers, rows }. No row capping, no segment filtering — the LLM downstream filters.
 */
export function cleanSheet(aoa) {
  if (!aoa || aoa.length === 0) return { headers: [], rows: [] };

  const headerIdx = detectHeaderRow(aoa);
  const rawHeaders = (aoa[headerIdx] || []).map((h) => {
    if (h == null) return "";
    return String(h).split(/\s+/).filter(Boolean).join(" ").trim();
  });
  const dataRows = aoa.slice(headerIdx + 1);

  const colCount = rawHeaders.length;
  const keepCol = new Array(colCount).fill(false);
  for (let c = 0; c < colCount; c++) {
    if (rawHeaders[c]) {
      keepCol[c] = true;
      continue;
    }
    for (const r of dataRows) {
      if (r[c] != null && String(r[c]).trim() !== "") {
        keepCol[c] = true;
        break;
      }
    }
  }

  const headers = [];
  for (let c = 0; c < colCount; c++) {
    if (!keepCol[c]) continue;
    headers.push(rawHeaders[c] || `col_${c}`);
  }

  const rows = [];
  for (const r of dataRows) {
    const allEmpty = r.every((v) => v == null || String(v).trim() === "");
    if (allEmpty) continue;
    const filtered = [];
    for (let c = 0; c < colCount; c++) {
      if (!keepCol[c]) continue;
      filtered.push(r[c] == null ? "" : r[c]);
    }
    rows.push(filtered);
  }

  return { headers, rows };
}

/**
 * Read an ArrayBuffer with the global XLSX (SheetJS) and return
 * { sheets: [{ name, hidden, rawAoa }] } excluding very-hidden sheets.
 * Pass `XLSX` from the LWC (the Static Resource sets it as a global).
 */
export function parseWorkbook(arrayBuffer, XLSX) {
  const wb = XLSX.read(new Uint8Array(arrayBuffer), { type: "array" });
  const sheets = [];
  const sheetMeta = (wb.Workbook && wb.Workbook.Sheets) || [];
  wb.SheetNames.forEach((name, i) => {
    const meta = sheetMeta[i] || {};
    if (meta.Hidden === 2) return; // very hidden — skip entirely
    const sheet = wb.Sheets[name];
    const rawAoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
    sheets.push({
      name,
      hidden: meta.Hidden === 1, // 0 visible, 1 hidden
      rawAoa
    });
  });
  return { sheets };
}
