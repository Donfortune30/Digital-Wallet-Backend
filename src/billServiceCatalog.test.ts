import test from "node:test";
import assert from "node:assert/strict";
import { catalogueCode, catalogueName, classifyBillService, extractCatalogueItems } from "./billServiceCatalog";

test("classifies only the supported bill-payment service families", () => {
  assert.equal(classifyBillService("AIRTIME", "Mobile Airtime"), "airtime");
  assert.equal(classifyBillService("DATA", "Internet data bundles"), "data");
  assert.equal(classifyBillService("POWER", "Electricity prepaid"), "electricity");
  assert.equal(classifyBillService("TV", "Cable TV subscription"), "tv");
  assert.equal(classifyBillService("EDU", "WAEC examination PIN"), "education");
  assert.equal(classifyBillService("OTHER", "Unrelated merchant service"), null);
});

test("extracts provider catalogue arrays from common envelope shapes", () => {
  const items = extractCatalogueItems({ responseBody: { data: { content: [{ categoryCode: "AIR", categoryName: "Airtime" }] } } });
  assert.equal(items.length, 1);
  assert.equal(catalogueCode(items[0]!, "category"), "AIR");
  assert.equal(catalogueName(items[0]!, "category"), "Airtime");
});
