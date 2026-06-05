import {
  applyTransform,
  applyMapping,
  buildCsvSamples
} from "../transformEngine";

describe("applyTransform — primitive transforms", () => {
  test("trim strips whitespace", () => {
    expect(applyTransform("trim", "  hello  ")).toBe("hello");
  });
  test("upper", () => {
    expect(applyTransform("upper", "abc")).toBe("ABC");
  });
  test("lower", () => {
    expect(applyTransform("lower", "ABC")).toBe("abc");
  });
  test("unknown name falls back to trim", () => {
    expect(applyTransform("nope", "  x  ")).toBe("x");
  });
  test("null/undefined inputs return null", () => {
    expect(applyTransform("trim", null)).toBeNull();
    expect(applyTransform("trim", undefined)).toBeNull();
  });
});

describe("applyTransform — numbers and currency", () => {
  test("currencyToNumber:fr handles € and comma decimal", () => {
    expect(applyTransform("currencyToNumber:fr", "39,50 €")).toBe(39.5);
    expect(applyTransform("currencyToNumber:fr", "1 234,56 €")).toBe(1234.56);
  });
  test("currencyToNumber:en handles $ and dot decimal", () => {
    expect(applyTransform("currencyToNumber:en", "$39.50")).toBe(39.5);
    expect(applyTransform("currencyToNumber:en", "£1,234.56")).toBe(1234.56);
  });
  test("numberFr converts comma decimal", () => {
    expect(applyTransform("numberFr", "39,50")).toBe(39.5);
  });
  test("numberEn passes through dot decimal", () => {
    expect(applyTransform("numberEn", "39.50")).toBe(39.5);
  });
  test("invalid number returns null", () => {
    expect(applyTransform("numberFr", "abc")).toBeNull();
  });
});

describe("applyTransform — weight, unit, EAN, boolean, removeAll", () => {
  test("extractWeightKg from grams", () => {
    expect(applyTransform("extractWeightKg", "1500g")).toBe(1.5);
    expect(applyTransform("extractWeightKg", "750 g")).toBe(0.75);
  });
  test("extractWeightKg from kg", () => {
    expect(applyTransform("extractWeightKg", "1.2kg")).toBe(1.2);
    expect(applyTransform("extractWeightKg", "1,2 kg")).toBe(1.2);
  });
  test("extractWeightKg from L", () => {
    expect(applyTransform("extractWeightKg", "5L")).toBe(5);
    expect(applyTransform("extractWeightKg", "1 l")).toBe(1);
  });
  test("extractWeightKg returns null when no number", () => {
    expect(applyTransform("extractWeightKg", "n/a")).toBeNull();
  });
  test("unitMap normalizes liters", () => {
    expect(applyTransform("unitMap", "litre")).toBe("L");
    expect(applyTransform("unitMap", "L")).toBe("L");
    expect(applyTransform("unitMap", "Liters")).toBe("L");
  });
  test("unitMap normalizes weight", () => {
    expect(applyTransform("unitMap", "kg")).toBe("kg");
    expect(applyTransform("unitMap", "Kilogramme")).toBe("kg");
  });
  test("unitMap unknown → other", () => {
    expect(applyTransform("unitMap", "wat")).toBe("other");
  });
  test("ean13 keeps digits and validates length", () => {
    expect(applyTransform("ean13", "9 993-456-789012")).toBe("9993456789012");
    expect(applyTransform("ean13", "abc")).toBeNull();
  });
  test("boolean true forms", () => {
    expect(applyTransform("boolean", "oui")).toBe(true);
    expect(applyTransform("boolean", "yes")).toBe(true);
    expect(applyTransform("boolean", "1")).toBe(true);
    expect(applyTransform("boolean", "true")).toBe(true);
  });
  test("boolean false forms", () => {
    expect(applyTransform("boolean", "non")).toBe(false);
    expect(applyTransform("boolean", "no")).toBe(false);
    expect(applyTransform("boolean", "0")).toBe(false);
  });
  test("removeAll:- strips dashes", () => {
    expect(applyTransform("removeAll:-", "AB-CD-EF")).toBe("ABCDEF");
  });
  test("removeAll:- strips multiple chars", () => {
    expect(applyTransform("removeAll:- ", "AB-CD EF")).toBe("ABCDEF");
  });
});

describe("applyMapping — orchestration", () => {
  const parsedSheets = {
    "PRICE MATRIX": {
      headers: ["Code", "Label", "Net price", "Pack"],
      rows: [
        ["X1", "Hose 5L", "39,50 €", "5L"],
        ["X2", "Pruner 1L", "12,00 €", "1L"]
      ]
    },
    Classification: {
      headers: ["Ref", "Brand", "Family", "EAN13"],
      rows: [
        ["X1", "GardenPro", "Hoses", "9993456789012"],
        ["X2", "GardenPro", "Pruners", "9993456789013"]
      ]
    }
  };

  const mapping = {
    sheets: [
      {
        name: "PRICE MATRIX",
        role: "primary",
        joinKey: "Code",
        columnMappings: {
          Code__c: { source: "Code", transform: "trim" },
          Label__c: { source: "Label", transform: "trim" },
          PriceHT__c: {
            source: "Net price",
            transform: "currencyToNumber:fr"
          },
          Currency__c: { source: null, default: "EUR" },
          Unit__c: { source: "Pack", transform: "unitMap" },
          WeightRaw__c: { source: "Pack", transform: "trim" },
          Weight__c: { source: "Pack", transform: "extractWeightKg" }
        },
        skipRules: [{ rule: "rowEmpty" }]
      },
      {
        name: "Classification",
        role: "enrichment",
        joinKey: "Ref",
        columnMappings: {
          Brand__c: { source: "Brand", transform: "trim" },
          Category__c: { source: "Family", transform: "trim" },
          EAN__c: { source: "EAN13", transform: "ean13" }
        }
      }
    ],
    joins: [
      {
        from: "PRICE MATRIX",
        to: "Classification",
        fromKey: "Code",
        toKey: "Ref",
        type: "left"
      }
    ]
  };

  test("transforms primary rows", () => {
    const out = applyMapping(parsedSheets, mapping);
    expect(out.products).toHaveLength(2);
    expect(out.products[0].Code__c).toBe("X1");
    expect(out.products[0].Label__c).toBe("Hose 5L");
    expect(out.products[0].PriceHT__c).toBe(39.5);
    expect(out.products[0].Currency__c).toBe("EUR");
    expect(out.products[0].Unit__c).toBe("L");
    expect(out.products[0].Weight__c).toBe(5);
    expect(out.products[0].WeightRaw__c).toBe("5L");
  });

  test("applies enrichment via join", () => {
    const out = applyMapping(parsedSheets, mapping);
    expect(out.products[0].Brand__c).toBe("GardenPro");
    expect(out.products[0].Category__c).toBe("Hoses");
    expect(out.products[0].EAN__c).toBe("9993456789012");
    expect(out.products[1].Brand__c).toBe("GardenPro");
    expect(out.products[1].Category__c).toBe("Pruners");
  });

  test("primaryRowCount equals primary sheet rows", () => {
    const out = applyMapping(parsedSheets, mapping);
    expect(out.primaryRowCount).toBe(2);
  });

  test("skips empty rows when skipRule rowEmpty", () => {
    const sheets = {
      A: {
        headers: ["Code"],
        rows: [["X1"], ["", null, undefined], ["X2"]]
      }
    };
    const m = {
      sheets: [
        {
          name: "A",
          role: "primary",
          columnMappings: { Code__c: { source: "Code", transform: "trim" } },
          skipRules: [{ rule: "rowEmpty" }]
        }
      ],
      joins: []
    };
    const out = applyMapping(sheets, m);
    expect(out.products).toHaveLength(2);
  });

  test("RawJson__c packs full enriched row", () => {
    const out = applyMapping(parsedSheets, mapping);
    expect(out.products[0].RawJson__c).toBeTruthy();
    const raw = JSON.parse(out.products[0].RawJson__c);
    expect(raw.Code).toBe("X1");
    expect(raw.Brand).toBe("GardenPro");
  });

  test("returns empty when no primary sheet", () => {
    const out = applyMapping(parsedSheets, { sheets: [], joins: [] });
    expect(out.products).toHaveLength(0);
    expect(out.primaryRowCount).toBe(0);
  });
});

describe("buildCsvSamples", () => {
  test("emits === SHEET: name === then header + N rows in CSV", () => {
    const sheets = {
      A: {
        headers: ["X", "Y"],
        rows: [
          ["1", "2"],
          ["3", "4"],
          ["5", "6"]
        ]
      }
    };
    const out = buildCsvSamples(sheets, 2);
    expect(out).toContain("=== SHEET: A ===");
    expect(out).toContain("X,Y");
    expect(out).toContain("1,2");
    expect(out).toContain("3,4");
    expect(out).not.toContain("5,6");
  });
  test("escapes commas, quotes, newlines", () => {
    const sheets = { A: { headers: ["x"], rows: [['a, "b"']] } };
    const out = buildCsvSamples(sheets, 1);
    expect(out).toContain('"a, ""b"""');
  });
  test("multiple sheets separated", () => {
    const sheets = {
      A: { headers: ["x"], rows: [["1"]] },
      B: { headers: ["y"], rows: [["2"]] }
    };
    const out = buildCsvSamples(sheets, 1);
    expect(out.indexOf("=== SHEET: B ===")).toBeGreaterThan(
      out.indexOf("=== SHEET: A ===")
    );
  });
});
