/**
 * Pure helpers shared between agenticdocReconciliationPortal (parses XLSX) and
 * agenticdocReconciliationJsonViewer (renders mapping + applies it to rows).
 *
 * applyTransform — primitive value transforms keyed by name
 * applyMapping — orchestrator: takes parsed sheets + LLM mapping → ProductDto[]
 * buildCsvSamples — converts parsed sheets into the LLM input string
 */

const NEEDS_QUOTE = /[",\n\r]/;

function escapeCsvCell(v) {
  if (v == null) return "";
  const s = String(v);
  return NEEDS_QUOTE.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function applyTransform(name, value) {
  if (value == null) return null;
  const s = String(value);

  if (name === "trim") return s.trim();
  if (name === "upper") return s.toUpperCase();
  if (name === "lower") return s.toLowerCase();

  if (name === "currencyToNumber:fr") {
    const cleaned = s
      .replace(/[€\s]/g, "")
      .replace(/\./g, "")
      .replace(",", ".");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  if (name === "currencyToNumber:en") {
    const cleaned = s.replace(/[$£\s,]/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  if (name === "numberFr") {
    const cleaned = s.replace(/\s/g, "").replace(/\./g, "").replace(",", ".");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  if (name === "numberEn") {
    const cleaned = s.replace(/[\s,]/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }

  if (name === "extractWeightKg") {
    const m = s.replace(",", ".").match(/(\d+(?:\.\d+)?)\s*(kg|g|l)\b/i);
    if (!m) return null;
    const num = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === "kg") return num;
    if (unit === "g") return num / 1000;
    if (unit === "l") return num; // 1L ≈ 1kg approx (paint density)
    return null;
  }

  if (name === "unitMap") {
    const t = s.toLowerCase().trim();
    // Strip leading number (e.g. "5L" → "l", "1.2 kg" → "kg")
    const stripped = t.replace(/^\s*\d+(?:[.,]\d+)?\s*/, "").trim();
    if (/^l(itre|iter|iters)?s?$/.test(stripped) || stripped === "l")
      return "L";
    if (/^k(ilo)?g(ramme)?s?$/.test(stripped) || stripped === "kg") return "kg";
    if (/^m\^?2$|^m²$|^metres? carres?$|^square meters?$/.test(stripped))
      return "m2";
    if (/^pi[eè]ces?$|^pcs?$|^pieces?$|^each$|^ea$/.test(stripped))
      return "piece";
    if (/^m$|^m[eè]tres?$|^meters?$/.test(stripped)) return "m";
    return "other";
  }

  if (name === "ean13") {
    const digits = s.replace(/\D/g, "");
    return digits.length === 13 ? digits : null;
  }

  if (name === "boolean") {
    const t = s.toLowerCase().trim();
    if (["oui", "yes", "true", "1", "vrai"].includes(t)) return true;
    if (["non", "no", "false", "0", "faux"].includes(t)) return false;
    return null;
  }

  if (name && name.startsWith("removeAll:")) {
    const chars = name.slice("removeAll:".length);
    const escaped = chars.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return s.replace(new RegExp("[" + escaped + "]", "g"), "");
  }

  // Unknown transform → safe fallback
  return s.trim();
}

function rowToObject(headers, row) {
  const obj = {};
  for (let i = 0; i < headers.length; i++) {
    obj[headers[i]] = row[i];
  }
  return obj;
}

function isRowEmpty(row) {
  return row.every((v) => v == null || String(v).trim() === "");
}

function shouldSkip(row, headers, skipRules) {
  if (!skipRules) return false;
  for (const rule of skipRules) {
    if (rule.rule === "rowEmpty" && isRowEmpty(row)) return true;
    if (rule.rule === "headerRepeat" && rule.matches) {
      const obj = rowToObject(headers, row);
      const target = String(rule.matches).trim();
      if (Object.values(obj).some((v) => String(v).trim() === target)) {
        return true;
      }
    }
  }
  return false;
}

function buildEnrichmentLookup(parsedSheets, sheetMapping) {
  const sheet = parsedSheets[sheetMapping.name];
  if (!sheet) return new Map();
  const map = new Map();
  for (const row of sheet.rows) {
    const obj = rowToObject(sheet.headers, row);
    const key = obj[sheetMapping.joinKey];
    if (key != null && String(key).trim() !== "") {
      map.set(String(key).trim(), obj);
    }
  }
  return map;
}

function applyColumnMappings(sourceObj, columnMappings) {
  const product = {};
  if (!columnMappings) return product;
  for (const [field, spec] of Object.entries(columnMappings)) {
    if (spec.source == null) {
      product[field] = spec.default !== undefined ? spec.default : null;
      continue;
    }
    const raw = sourceObj[spec.source];
    product[field] = applyTransform(spec.transform || "trim", raw);
  }
  return product;
}

export function applyMapping(parsedSheets, mapping) {
  const sheets = mapping.sheets || [];
  const primary = sheets.find((s) => s.role === "primary");
  if (!primary) return { products: [], primaryRowCount: 0 };

  const primarySheet = parsedSheets[primary.name];
  if (!primarySheet) return { products: [], primaryRowCount: 0 };

  const enrichmentLookups = [];
  for (const join of mapping.joins || []) {
    if (join.from !== primary.name) continue;
    const targetMapping = sheets.find(
      (s) => s.name === join.to && s.role === "enrichment"
    );
    if (!targetMapping) continue;
    enrichmentLookups.push({
      targetMapping,
      joinFromKey: join.fromKey,
      lookup: buildEnrichmentLookup(parsedSheets, targetMapping)
    });
  }

  const products = [];
  for (const row of primarySheet.rows) {
    if (shouldSkip(row, primarySheet.headers, primary.skipRules)) continue;
    const obj = rowToObject(primarySheet.headers, row);

    const merged = { ...obj };
    for (const e of enrichmentLookups) {
      const key = obj[e.joinFromKey];
      if (key != null) {
        const enrich = e.lookup.get(String(key).trim());
        if (enrich) Object.assign(merged, enrich);
      }
    }

    const product = applyColumnMappings(merged, primary.columnMappings);
    for (const e of enrichmentLookups) {
      Object.assign(
        product,
        applyColumnMappings(merged, e.targetMapping.columnMappings)
      );
    }

    product.RawJson__c = JSON.stringify(merged);
    products.push(product);
  }

  return { products, primaryRowCount: primarySheet.rows.length };
}

export function buildCsvSamples(parsedSheets, maxRowsPerSheet = 5) {
  const chunks = [];
  for (const [name, sheet] of Object.entries(parsedSheets)) {
    const lines = [];
    lines.push(`=== SHEET: ${name} ===`);
    lines.push(sheet.headers.map(escapeCsvCell).join(","));
    const cap = Math.min(sheet.rows.length, maxRowsPerSheet);
    for (let i = 0; i < cap; i++) {
      lines.push(sheet.rows[i].map(escapeCsvCell).join(","));
    }
    chunks.push(lines.join("\n"));
  }
  return chunks.join("\n\n");
}
