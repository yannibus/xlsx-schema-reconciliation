import { toCsv, detectHeaderRow, cleanSheet } from "../xlsCleaner";

describe("toCsv", () => {
  test("basic header + row", () => {
    expect(toCsv(["a", "b"], [["1", "2"]])).toBe("a,b\r\n1,2\r\n");
  });

  test("quotes values containing commas", () => {
    expect(toCsv(["x"], [["hello, world"]])).toBe('x\r\n"hello, world"\r\n');
  });

  test("quotes values containing double quotes and doubles them", () => {
    expect(toCsv(["x"], [['say "hi"']])).toBe('x\r\n"say ""hi"""\r\n');
  });

  test("quotes values containing newlines", () => {
    expect(toCsv(["x"], [["line1\nline2"]])).toBe('x\r\n"line1\nline2"\r\n');
  });

  test("handles null and undefined as empty string", () => {
    expect(toCsv(["a", "b"], [[null, undefined]])).toBe("a,b\r\n,\r\n");
  });

  test("numbers are stringified", () => {
    expect(toCsv(["n"], [[42]])).toBe("n\r\n42\r\n");
  });
});

describe("detectHeaderRow", () => {
  test("row 0 when sheet starts with headers and data", () => {
    const aoa = [
      ["ean", "name", "price"],
      ["9760", "Hose", "12.5"],
      ["9761", "Pruner", "8.99"]
    ];
    expect(detectHeaderRow(aoa)).toBe(0);
  });

  test("row 3 with title rows above (supplier title-row pattern)", () => {
    const aoa = [
      ["PRICE LIST 2026 ACME SUPPLIES", "", "", ""],
      ["Supplier code 00185", "", "", ""],
      ["", "", "", ""],
      ["Barcode", "Brand", "Product name", "Pack"],
      ["9760", "GardenPro", "Hose 5L", "4"],
      ["9761", "GardenPro", "Pruner 1L", "6"]
    ];
    expect(detectHeaderRow(aoa)).toBe(3);
  });

  test("returns 0 fallback when no row matches", () => {
    const aoa = [["x"], ["y"]];
    expect(detectHeaderRow(aoa)).toBe(0);
  });

  test("skips a row where cells are too long (likely descriptions)", () => {
    const aoa = [
      [
        "A long marketing pitch that nobody would put as a column header anywhere ever",
        "Another long sentence",
        "And one more long blah blah"
      ],
      ["ean", "name", "price"],
      ["9760", "Hose", "12.5"]
    ];
    expect(detectHeaderRow(aoa)).toBe(1);
  });

  test("rejects header candidates with too few distinct cells", () => {
    const aoa = [
      ["x", "x"], // 1 distinct, rejected
      ["ean", "name"], // 2 distinct... still rejected (need >= 3)
      ["ean", "name", "price"],
      ["9760", "Hose", "12.5"]
    ];
    expect(detectHeaderRow(aoa)).toBe(2);
  });
});

describe("cleanSheet", () => {
  test("basic — header on row 0, no cleanup needed", () => {
    const aoa = [
      ["ean", "name"],
      ["9760", "Hose"],
      ["9761", "Pruner"]
    ];
    expect(cleanSheet(aoa)).toEqual({
      headers: ["ean", "name"],
      rows: [
        ["9760", "Hose"],
        ["9761", "Pruner"]
      ]
    });
  });

  test("drops fully-empty rows", () => {
    const aoa = [
      ["ean", "name"],
      ["", ""],
      ["9760", "Hose"],
      [null, null],
      ["9761", "Pruner"]
    ];
    const r = cleanSheet(aoa);
    expect(r.rows).toEqual([
      ["9760", "Hose"],
      ["9761", "Pruner"]
    ]);
  });

  test("drops fully-empty columns", () => {
    const aoa = [
      ["ean", "", "name", ""],
      ["9760", "", "Hose", ""],
      ["9761", "", "Pruner", ""]
    ];
    const r = cleanSheet(aoa);
    expect(r.headers).toEqual(["ean", "name"]);
    expect(r.rows).toEqual([
      ["9760", "Hose"],
      ["9761", "Pruner"]
    ]);
  });

  test("collapses multi-line headers to single line", () => {
    const aoa = [
      ["Product\nname\nline", "Net\n(price)"],
      ["Hose", "12.5"]
    ];
    expect(cleanSheet(aoa).headers).toEqual([
      "Product name line",
      "Net (price)"
    ]);
  });

  test("generates col_<idx> for columns with empty header but data present", () => {
    const aoa = [
      ["ean", "", "name"],
      ["9760", "extra", "Hose"],
      ["9761", "extra2", "Pruner"]
    ];
    const r = cleanSheet(aoa);
    expect(r.headers).toEqual(["ean", "col_1", "name"]);
    expect(r.rows[0]).toEqual(["9760", "extra", "Hose"]);
  });

  test("skips title rows above the header (supplier title-row pattern)", () => {
    const aoa = [
      ["PRICE LIST 2026 ACME SUPPLIES", "", "", ""],
      ["", "", "", ""],
      ["Barcode", "Brand", "Product name", "Pack"],
      ["9760", "GardenPro", "Hose", "4"]
    ];
    const r = cleanSheet(aoa);
    expect(r.headers).toEqual(["Barcode", "Brand", "Product name", "Pack"]);
    expect(r.rows).toEqual([["9760", "GardenPro", "Hose", "4"]]);
  });
});
