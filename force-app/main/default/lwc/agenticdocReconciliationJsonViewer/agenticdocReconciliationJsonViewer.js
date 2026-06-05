import { LightningElement, api, wire, track } from "lwc";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import { getRecord, getFieldValue } from "lightning/uiRecordApi";
import { refreshApex } from "@salesforce/apex";
import analyzeSchema from "@salesforce/apex/AgenticDocReconciliationController.analyzeSchema";
import createProductsBatch from "@salesforce/apex/AgenticDocReconciliationController.createProductsBatch";
import markProcessed from "@salesforce/apex/AgenticDocReconciliationController.markProcessed";
import STATUS_FIELD from "@salesforce/schema/SupplierReconciliation__c.Status__c";
import MAPPING_FIELD from "@salesforce/schema/SupplierReconciliation__c.MappingJson__c";
import SAMPLE_FIELD from "@salesforce/schema/SupplierReconciliation__c.SampleProductJson__c";
import SUPPLIER_FIELD from "@salesforce/schema/SupplierReconciliation__c.SupplierName__c";
import { applyMapping, buildCsvSamples } from "c/agenticdocXlsHelpers";

const FIELDS = [STATUS_FIELD, MAPPING_FIELD, SAMPLE_FIELD, SUPPLIER_FIELD];
const BATCH_SIZE = 200;

// Apex parses the JSON string itself with deserializeUntyped. This avoids the
// Aura serializer dropping silently typed fields when the LWC sends a List of
// @AuraEnabled-decorated DTOs (observed: every property arrived null on this org).
function ensureSupplierName(p, supplierName) {
  if (!p.SupplierName__c && supplierName) {
    return { ...p, SupplierName__c: supplierName };
  }
  return p;
}

export default class AgenticdocReconciliationJsonViewer extends LightningElement {
  @api recordId;

  @track isBusy = false;
  @track isProcessing = false;
  @track progressPercent = 0;
  @track progressLabel = "";

  wiredRecord;

  @wire(getRecord, { recordId: "$recordId", fields: FIELDS })
  wiredFn(result) {
    this.wiredRecord = result;
  }

  get record() {
    return this.wiredRecord && this.wiredRecord.data;
  }

  get status() {
    return this.record ? getFieldValue(this.record, STATUS_FIELD) : null;
  }

  get supplierName() {
    return this.record ? getFieldValue(this.record, SUPPLIER_FIELD) : null;
  }

  get hasMapping() {
    return !!(this.record && getFieldValue(this.record, MAPPING_FIELD));
  }

  get prettyMapping() {
    if (!this.record) return "";
    const raw = getFieldValue(this.record, MAPPING_FIELD);
    return raw ? this.prettify(raw) : "";
  }

  get prettySample() {
    if (!this.record) return "";
    const raw = getFieldValue(this.record, SAMPLE_FIELD);
    return raw ? this.prettify(raw) : "";
  }

  prettify(raw) {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch (e) {
      return raw;
    }
  }

  get canAnalyze() {
    return (
      (this.status === "Cleaned" ||
        this.status === "Failed" ||
        this.status === "Mapped") &&
      !this.isBusy
    );
  }

  get canProcess() {
    return this.status === "Mapped" && !this.isBusy && this.hasSessionData();
  }

  hasSessionData() {
    try {
      return !!sessionStorage.getItem(
        `agenticdoc.reconciliation.${this.recordId}`
      );
    } catch (e) {
      return false;
    }
  }

  readSessionStash() {
    try {
      const raw = sessionStorage.getItem(
        `agenticdoc.reconciliation.${this.recordId}`
      );
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  async handleAnalyze() {
    this.isBusy = true;
    try {
      const stash = this.readSessionStash();
      if (!stash) {
        this.toast(
          "error",
          "Re-upload the XLSX in the portal — sample data not in this tab."
        );
        return;
      }
      const csvSamples = buildCsvSamples(stash.sheets, 5);
      // eslint-disable-next-line no-console
      console.log(
        `[reconciliation] analyzeSchema csvSamplesLen=${csvSamples.length}`
      );
      await analyzeSchema({
        reconciliationId: this.recordId,
        csvSamples
      });
      await refreshApex(this.wiredRecord);
      this.toast("success", "Schema mapping ready.");
    } catch (e) {
      this.toast(
        "error",
        e?.body?.message || e?.message || "Analyze failed."
      );
    } finally {
      this.isBusy = false;
    }
  }

  async handleProcess() {
    this.isBusy = true;
    this.isProcessing = true;
    this.progressPercent = 0;
    this.progressLabel = "Preparing...";
    try {
      const stash = this.readSessionStash();
      if (!stash) {
        this.toast(
          "error",
          "Re-upload the XLSX in the portal — parsed rows not in this tab."
        );
        return;
      }
      const mappingRaw = getFieldValue(this.record, MAPPING_FIELD);
      const mapping = JSON.parse(mappingRaw);

      const primary = (mapping.sheets || []).find((s) => s.role === "primary");
      // eslint-disable-next-line no-console
      console.log("[recon] primary:", JSON.stringify(primary && primary.name));
      // eslint-disable-next-line no-console
      console.log(
        "[recon] stash keys:",
        JSON.stringify(Object.keys(stash.sheets || {}))
      );
      const stashSheet = primary && stash.sheets[primary.name];
      // eslint-disable-next-line no-console
      console.log("[recon] stash headers:", JSON.stringify(stashSheet && stashSheet.headers));
      // eslint-disable-next-line no-console
      console.log("[recon] stash row[0]:", JSON.stringify(stashSheet && stashSheet.rows && stashSheet.rows[0]));
      // eslint-disable-next-line no-console
      console.log(
        "[recon] mapping sources:",
        JSON.stringify(primary && primary.columnMappings)
      );

      const { products } = applyMapping(stash.sheets, mapping);
      // eslint-disable-next-line no-console
      console.log("[recon] products[0]:", JSON.stringify(products[0]));
      // eslint-disable-next-line no-console
      console.log("[recon] products count:", products.length);
      const total = products.length;
      const supplier = this.supplierName;
      let done = 0;

      this.progressLabel = `0 / ${total} products created`;

      for (let i = 0; i < total; i += BATCH_SIZE) {
        const batch = products
          .slice(i, i + BATCH_SIZE)
          .map((p) => ensureSupplierName(p, supplier));
        const productsJson = JSON.stringify(batch);
        // eslint-disable-next-line no-await-in-loop
        const ok = await createProductsBatch({
          reconciliationId: this.recordId,
          productsJson
        });
        done += ok;
        this.progressPercent = Math.round((done / total) * 100);
        this.progressLabel = `${done} / ${total} products created`;
      }

      await markProcessed({ reconciliationId: this.recordId });
      await refreshApex(this.wiredRecord);
      this.toast("success", `Processed ${done} products.`);
    } catch (e) {
      this.toast(
        "error",
        e?.body?.message || e?.message || "Process failed."
      );
    } finally {
      this.isBusy = false;
      this.isProcessing = false;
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
