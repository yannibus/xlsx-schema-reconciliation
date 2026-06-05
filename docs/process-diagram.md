# Process — XLSX → Product records

```mermaid
flowchart TD
    Start([Supplier XLSX file]):::io

    subgraph PREP["Preparation"]
        Clean["Clean the file"]
        Interpret["Interpret the schema (AI)"]
    end

    subgraph APPLY["Apply mapping"]
        Map["Map columns to fields"]
        Transform["Transform values"]
        BulkInsert["Bulk-create records"]
    end

    Done([Product records created]):::io

    Start --> Clean --> Interpret --> Map
    Map --> Transform --> BulkInsert --> Done

    classDef io fill:#e8eaf6,stroke:#3f51b5,stroke-width:2px,color:#1a237e
```

- **Preparation** — the raw, multi-sheet supplier file is cleaned; the AI
  interprets its *schema* (which sheet is the catalog, what each column means).
- **Apply mapping** — Salesforce deterministically maps columns to `Product__c`
  fields, transforms values, and bulk-creates the records.
