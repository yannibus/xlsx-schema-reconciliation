# xlsx-schema-reconciliation

> An AI interprets the **schema** of a heterogeneous supplier XLSX file;
> Salesforce applies the mapping **deterministically** to bulk-create product
> records. The LLM understands structure — it never reads thousands of rows.

## What it does

Drop a supplier price-list spreadsheet (multiple sheets, inconsistent headers,
title rows, mixed languages) onto a Lightning page. The component:

1. **Parses & cleans** the workbook in-browser (SheetJS) — detects header rows,
   drops noise.
2. **Asks an LLM to interpret the schema** — from a few sample rows, the model
   returns a mapping (which column → which target field) and a sample product.
3. **Applies the mapping in Apex** — transforms values and bulk-inserts
   `Product__c` records. Salesforce does the heavy lifting at scale; the AI only
   ever saw a handful of samples.

## Architecture

See [`docs/process-diagram.md`](docs/process-diagram.md) for the flow diagram
(rendered natively by GitHub's Mermaid support). Core idea:
**the LLM comprehends, Salesforce executes deterministically.**

| Layer | Component |
|---|---|
| Objects | `SupplierReconciliation__c` (batch), `Product__c` (output records) |
| Apex | `AgenticDocReconciliationController` (+ `LlmInvoker` seam) |
| AI | `AgenticDoc_ReconcileSchema` GenAiPromptTemplate |
| LWC | `agenticdocReconciliationPortal`, `agenticdocReconciliationJsonViewer`, `agenticdocXlsHelpers` |

## Requirements

- A Salesforce org with **Einstein Prompt Templates** enabled and a model
  (e.g. Bedrock Anthropic Claude) activated.
- Salesforce CLI (`sf`) v2.
- Node 18+ (for Jest tests).

## Quickstart

```bash
# 1. Deploy metadata
sf project deploy start --target-org <your-org>

# 2. Assign the permission set
sf org assign permset --name AgenticDoc_Reconciliation_User --target-org <your-org>

# 3. Open the Reconciliation tab (App Launcher → Reconciliation)
sf org open --target-org <your-org> --path /lightning/n/AgenticDoc_Reconciliation

# 4. Drag data/sample-acme-catalog.xlsx onto the portal
```

## How the AI step works

`AgenticDocReconciliationController` calls the LLM through a small interface:

```apex
public interface LlmInvoker {
    String invoke(String csvSamples);
}
```

The default implementation (`DefaultLlmInvoker`) calls the
`AgenticDoc_ReconcileSchema` prompt template. For tests, inject a stub — see
`AgenticDocReconciliationControllerTest`. This means the deterministic parts
(parsing, transform, bulk insert) are fully unit-tested **without** an org or
any LLM access:

```bash
npm install
npm run test:unit
```

## Limitations

This is a **demonstrator (VISION mode)**, not a production product:

- No bulkification beyond the demo batch size, minimal error recovery.
- The sample catalog is fictional; bring your own target schema by editing the
  prompt template and `Product__c` fields.
- LLM output size is capped by the prompt template's `maxTokens`; very large
  catalogs may need chunking.

## License

MIT — see [LICENSE](LICENSE).
