import { LightningElement, track } from "lwc";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import { NavigationMixin } from "lightning/navigation";
import { loadScript } from "lightning/platformResourceLoader";
import SHEETJS from "@salesforce/resourceUrl/SheetJS";
import createReconciliation from "@salesforce/apex/AgenticDocReconciliationController.createReconciliation";
import attachCsv from "@salesforce/apex/AgenticDocReconciliationController.attachCsv";
import markCleaned from "@salesforce/apex/AgenticDocReconciliationController.markCleaned";
import { parseWorkbook, cleanSheet, toCsv } from "./xlsCleaner";

const XLS_MIMES = [
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel"
];
const MAX_FILES = 10;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

// LWS-safe UTF-8 → base64 via Blob + FileReader. The legacy
// `btoa(unescape(encodeURIComponent(s)))` idiom silently returned '' on this
// org under Lightning Web Security, which made the controller skip every
// ContentVersion insert. Async but reliable across LWS builds.
function utf8ToBase64(str) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([str], { type: "text/csv;charset=utf-8" });
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result || "";
      const idx = dataUrl.indexOf(",");
      resolve(idx >= 0 ? dataUrl.substring(idx + 1) : "");
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Stash parsed sheets for the record-page LWC to apply mapping later.
// sessionStorage is per-tab, which is exactly what we want — re-uploading
// the file in another tab is acceptable for the demo.
function persistParsedSheets(reconciliationId, files) {
  const payload = {};
  for (const f of files) {
    const stem = f.filename.replace(/\.xlsx?$/i, "");
    for (const s of f.sheets) {
      if (!s.kept) continue;
      const key = `${stem}__${s.name}`;
      payload[key] = {
        sheetName: key,
        headers: s.cleaned.headers,
        rows: s.cleaned.rows
      };
    }
  }
  try {
    sessionStorage.setItem(
      `agenticdoc.reconciliation.${reconciliationId}`,
      JSON.stringify({ supplierName: "", sheets: payload })
    );
  } catch (e) {
    // Quota or disabled — non-blocking.
    // eslint-disable-next-line no-console
    console.warn("[reconciliation] sessionStorage failed:", e);
  }
}

export default class AgenticdocReconciliationPortal extends NavigationMixin(
  LightningElement
) {
  @track supplierName = "";
  @track files = [];
  @track uploading = false;
  @track dragOver = false;

  sheetJsLoaded = false;

  get dropzoneClass() {
    return this.dragOver ? "dropzone over" : "dropzone";
  }

  get hasFiles() {
    return this.files.length > 0;
  }

  get canCreate() {
    return (
      this.supplierName.trim().length > 0 &&
      this.files.some((f) => f.sheets.some((s) => s.kept))
    );
  }

  get createDisabled() {
    return this.uploading || !this.canCreate;
  }

  async renderedCallback() {
    if (this.sheetJsLoaded) return;
    try {
      await loadScript(this, SHEETJS);
      this.sheetJsLoaded = true;
    } catch (e) {
      // Silent for the user; surfaced as a friendly toast via ingestFiles
      // when they actually try to drop a file. Logged for browser-devtools.
      // eslint-disable-next-line no-console
      console.error("SheetJS load failed:", e);
    }
  }

  handleSupplierChange(event) {
    this.supplierName = event.target.value;
  }

  handleDragOver(event) {
    event.preventDefault();
    this.dragOver = true;
  }

  handleDragLeave() {
    this.dragOver = false;
  }

  async handleDrop(event) {
    event.preventDefault();
    this.dragOver = false;
    const dropped = Array.from(event.dataTransfer?.files || []);
    await this.ingestFiles(dropped);
  }

  async handleFilePicker(event) {
    const picked = Array.from(event.target?.files || []);
    await this.ingestFiles(picked);
  }

  async ingestFiles(fileList) {
    if (!this.sheetJsLoaded) {
      this.toast("error", "Spreadsheet engine not ready, retry in a second.");
      return;
    }
    if (this.files.length + fileList.length > MAX_FILES) {
      this.toast("error", `Max ${MAX_FILES} files total.`);
      return;
    }
    const accepted = fileList.filter((f) => {
      if (f.size > MAX_FILE_BYTES) {
        this.toast("error", `${f.name}: too large (max 10 MB).`);
        return false;
      }
      const ok = XLS_MIMES.includes(f.type) || /\.xlsx?$/i.test(f.name || "");
      if (!ok) this.toast("error", `${f.name}: not an XLS/XLSX.`);
      return ok;
    });

    for (const file of accepted) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const buf = await file.arrayBuffer();
        // eslint-disable-next-line no-undef
        const wb = parseWorkbook(buf, XLSX);
        const enriched = wb.sheets.map((s) => {
          const cleaned = cleanSheet(s.rawAoa);
          return {
            name: s.name,
            hidden: s.hidden,
            rows: cleaned.rows.length,
            cols: cleaned.headers.length,
            kept: !s.hidden && cleaned.rows.length > 0,
            cleaned
          };
        });
        this.files = [...this.files, { filename: file.name, sheets: enriched }];
      } catch (e) {
        this.toast("error", `${file.name}: parse failed (${e.message || e}).`);
      }
    }
  }

  handleSheetToggle(event) {
    const fileIdx = parseInt(event.target.dataset.fileIdx, 10);
    const sheetIdx = parseInt(event.target.dataset.sheetIdx, 10);
    const checked = event.target.checked;
    const next = this.files.map((f, fi) => {
      if (fi !== fileIdx) return f;
      return {
        ...f,
        sheets: f.sheets.map((s, si) => {
          if (si !== sheetIdx) return s;
          return { ...s, kept: checked };
        })
      };
    });
    this.files = next;
  }

  handleRemoveFile(event) {
    const fileIdx = parseInt(event.currentTarget.dataset.fileIdx, 10);
    this.files = this.files.filter((_, i) => i !== fileIdx);
  }

  async handleCreate() {
    this.uploading = true;
    try {
      // Step 1: build the kept-sheet list (no encoding yet — fail fast on selection).
      const keptSheets = [];
      for (const f of this.files) {
        const stem = f.filename.replace(/\.xlsx?$/i, "");
        for (const s of f.sheets) {
          if (!s.kept) continue;
          keptSheets.push({
            filename: `${stem}__${s.name}.csv`,
            csv: toCsv(s.cleaned.headers, s.cleaned.rows)
          });
        }
      }
      if (keptSheets.length === 0) {
        this.toast("error", "No sheet selected to keep.");
        return;
      }

      // Step 2: create the reconciliation shell.
      const id = await createReconciliation({
        supplierName: this.supplierName.trim(),
        csvCount: keptSheets.length
      });

      // Step 3: attach each CSV in its own Apex call. Big sheets (e.g. 1.5MB
      // base64) can't share a single Aura request payload — they get coerced
      // to null by the framework, which is what bit us before.
      let i = 0;
      for (const k of keptSheets) {
        i++;
        // eslint-disable-next-line no-await-in-loop
        const b64 = await utf8ToBase64(k.csv);
        // eslint-disable-next-line no-console
        console.log(
          `[reconciliation] ${i}/${keptSheets.length} ${k.filename} csvLen=${k.csv.length} b64Len=${b64.length}`
        );
        // eslint-disable-next-line no-await-in-loop
        await attachCsv({
          reconciliationId: id,
          filename: k.filename,
          base64Csv: b64
        });
      }

      // Step 4: flip status to Cleaned.
      await markCleaned({ reconciliationId: id });

      // Step 5: stash parsed rows in sessionStorage so the record-page LWC
      // can apply the LLM mapping without re-parsing the XLSX.
      persistParsedSheets(id, this.files);

      this.toast(
        "success",
        `Reconciliation created with ${keptSheets.length} CSV(s).`
      );
      this[NavigationMixin.Navigate]({
        type: "standard__recordPage",
        attributes: {
          recordId: id,
          objectApiName: "SupplierReconciliation__c",
          actionName: "view"
        }
      });
    } catch (e) {
      this.toast("error", e?.body?.message || e?.message || "Create failed.");
    } finally {
      this.uploading = false;
    }
  }

  toast(variant, message) {
    this.dispatchEvent(
      new ShowToastEvent({
        title: "AgenticDoc Reconciliation",
        message,
        variant,
        mode: "dismissable"
      })
    );
  }
}
