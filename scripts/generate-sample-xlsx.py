#!/usr/bin/env python3
"""
Generate a fictional multi-sheet supplier catalog XLSX for the demo.
Mimics a real supplier price list: a title row, a blank row, then headers,
then product rows. Two sheets: a main catalog + a secondary range.

Usage: python3 scripts/generate-sample-xlsx.py
Output: data/sample-acme-catalog.xlsx
"""
from openpyxl import Workbook

OUT = "data/sample-acme-catalog.xlsx"


def ean(n: int) -> str:
    """Fictional 13-digit barcode starting 999 (guaranteed non-real GTIN)."""
    base = f"999{n:09d}"
    digits = [int(c) for c in base]
    checksum = (10 - sum(d * (3 if i % 2 else 1)
                for i, d in enumerate(digits)) % 10) % 10
    return base + str(checksum)


def write_sheet(ws, title, headers, rows):
    ws.append([title] + [""] * (len(headers) - 1))   # row 1: title
    ws.append([""] * len(headers))                    # row 2: blank
    ws.append(headers)                                # row 3: headers
    for r in rows:
        ws.append(r)


wb = Workbook()

# Sheet 1: main catalog (garden tools)
ws1 = wb.active
ws1.title = "Catalog"
write_sheet(
    ws1,
    "PRICE LIST 2026 ACME SUPPLIES",
    ["Code", "Brand", "Category", "Product name", "Pack", "Barcode", "Price HT"],
    [
        ["GP-1001", "GardenPro", "Hoses", "Flexi Hose 15m", "6", ean(1001), "24.90"],
        ["GP-1002", "GardenPro", "Hoses", "Flexi Hose 25m", "6", ean(1002), "34.90"],
        ["GP-1003", "GardenPro", "Pruners", "Bypass Pruner", "12", ean(1003), "12.50"],
        ["GP-1004", "GardenPro", "Pruners", "Anvil Pruner", "12", ean(1004), "13.90"],
        ["GP-1005", "GardenPro", "Sprayers", "Pressure Sprayer 5L", "4", ean(1005), "29.00"],
    ],
)

# Sheet 2: secondary range (accessories) — deliberately mixed FR-ish/EN headers
ws2 = wb.create_sheet("Accessories")
write_sheet(
    ws2,
    "ACCESSORIES 2026 ACME SUPPLIES",
    ["Ref", "Marque", "Type", "Designation", "Cond.", "Barcode", "PU HT"],
    [
        ["AC-2001", "GardenPro", "Nozzles", "Adjustable Nozzle", "24", ean(2001), "6.90"],
        ["AC-2002", "GardenPro", "Connectors", "Quick Connector Set", "24", ean(2002), "8.40"],
        ["AC-2003", "GardenPro", "Gloves", "Garden Gloves M", "48", ean(2003), "4.20"],
    ],
)

wb.save(OUT)
print(f"Wrote {OUT}: {len(wb.sheetnames)} sheets")
