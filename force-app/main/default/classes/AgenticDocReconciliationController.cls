public with sharing class AgenticDocReconciliationController {
  public interface LlmInvoker {
    String invoke(String csvSamples);
  }

  @TestVisible
  private static LlmInvoker invoker = new DefaultLlmInvoker();

  public class DefaultLlmInvoker implements LlmInvoker {
    public String invoke(String csvSamples) {
      ConnectApi.WrappedValue input = new ConnectApi.WrappedValue();
      input.value = csvSamples;
      Map<String, ConnectApi.WrappedValue> inputs = new Map<String, ConnectApi.WrappedValue>{
        'Input:csvSamples' => input
      };
      ConnectApi.EinsteinPromptTemplateGenerationsInput req = new ConnectApi.EinsteinPromptTemplateGenerationsInput();
      req.inputParams = inputs;
      req.additionalConfig = new ConnectApi.EinsteinLlmAdditionalConfigInput();
      req.additionalConfig.applicationName = 'PromptTemplateGenerationsInvocable';
      req.additionalConfig.maxTokens = 4096;
      req.isPreview = false;

      ConnectApi.EinsteinPromptTemplateGenerationsRepresentation res = ConnectApi.EinsteinLLM.generateMessagesForPromptTemplate(
        'AgenticDoc_ReconcileSchema',
        req
      );
      return res.generations[0].text;
    }
  }

  private static final Integer BATCH_MAX = 200;

  @AuraEnabled
  public static Id createReconciliation(String supplierName, Integer csvCount) {
    if (String.isBlank(supplierName)) {
      throw mkException('Supplier name is required.');
    }
    if (csvCount == null || csvCount <= 0) {
      throw mkException('At least one CSV is required.');
    }
    SupplierReconciliation__c rec = new SupplierReconciliation__c(
      SupplierName__c = supplierName,
      Status__c = 'Draft',
      CsvCount__c = csvCount
    );
    insert rec;
    return rec.Id;
  }

  @AuraEnabled
  public static void attachCsv(
    Id reconciliationId,
    String filename,
    String base64Csv
  ) {
    if (reconciliationId == null) {
      throw mkException('Reconciliation id is required.');
    }
    if (String.isBlank(filename)) {
      throw mkException('Filename is required.');
    }
    if (String.isBlank(base64Csv)) {
      throw mkException('CSV payload is empty for ' + filename + '.');
    }
    insert new ContentVersion(
      Title = filename,
      PathOnClient = filename,
      VersionData = EncodingUtil.base64Decode(base64Csv),
      FirstPublishLocationId = reconciliationId
    );
  }

  @AuraEnabled
  public static void markCleaned(Id reconciliationId) {
    if (reconciliationId == null) {
      throw mkException('Reconciliation id is required.');
    }
    update new SupplierReconciliation__c(
      Id = reconciliationId,
      Status__c = 'Cleaned'
    );
  }

  @AuraEnabled
  public static String analyzeSchema(Id reconciliationId, String csvSamples) {
    if (reconciliationId == null) {
      throw mkException('Reconciliation id is required.');
    }
    if (String.isBlank(csvSamples)) {
      throw mkException('CSV samples are required.');
    }
    SupplierReconciliation__c rec = [
      SELECT Id
      FROM SupplierReconciliation__c
      WHERE Id = :reconciliationId
    ];
    try {
      update new SupplierReconciliation__c(
        Id = rec.Id,
        Status__c = 'Analyzing',
        AnalysisStartedAt__c = Datetime.now()
      );

      String response = invoker.invoke(csvSamples);

      Map<String, Object> parsed = (Map<String, Object>) JSON.deserializeUntyped(
        response
      );
      Integer expected = extractPrimaryTotalRows(parsed);
      Object sampleProduct = parsed.get('sampleProduct');

      update new SupplierReconciliation__c(
        Id = rec.Id,
        Status__c = 'Mapped',
        AnalysisFinishedAt__c = Datetime.now(),
        MappingJson__c = response,
        SampleProductJson__c = sampleProduct == null
          ? null
          : JSON.serializePretty(sampleProduct),
        ProductsExpected__c = expected
      );
      return response;
    } catch (Exception e) {
      update new SupplierReconciliation__c(
        Id = rec.Id,
        Status__c = 'Failed',
        AnalysisFinishedAt__c = Datetime.now(),
        ErrorMessage__c = e.getMessage() + '\n' + e.getStackTraceString()
      );
      throw mkException(e.getMessage());
    }
  }

  @AuraEnabled
  public static Integer createProductsBatch(
    Id reconciliationId,
    String productsJson
  ) {
    if (reconciliationId == null) {
      throw mkException('Reconciliation id is required.');
    }
    if (String.isBlank(productsJson)) {
      throw mkException('Empty product batch.');
    }

    List<Object> rawProducts;
    try {
      rawProducts = (List<Object>) JSON.deserializeUntyped(productsJson);
    } catch (Exception e) {
      throw mkException('Invalid productsJson: ' + e.getMessage());
    }
    if (rawProducts == null || rawProducts.isEmpty()) {
      throw mkException('Empty product batch.');
    }
    if (rawProducts.size() > BATCH_MAX) {
      throw mkException(
        'Batch size ' + rawProducts.size() + ' exceeds ' + BATCH_MAX + '.'
      );
    }

    System.debug('[recon] batch size=' + rawProducts.size());
    System.debug('[recon] first row=' + JSON.serialize(rawProducts[0]));

    List<Product__c> toInsert = new List<Product__c>();
    for (Object o : rawProducts) {
      Map<String, Object> p = (Map<String, Object>) o;
      Product__c rec = new Product__c();
      rec.Code__c = (String) p.get('Code__c');
      rec.Label__c = (String) p.get('Label__c');
      rec.Description__c = (String) p.get('Description__c');
      rec.Brand__c = (String) p.get('Brand__c');
      rec.SupplierName__c = (String) p.get('SupplierName__c');
      rec.Category__c = (String) p.get('Category__c');
      rec.EAN__c = (String) p.get('EAN__c');
      rec.Unit__c = (String) p.get('Unit__c');
      rec.PriceHT__c = toDecimal(p.get('PriceHT__c'));
      rec.put('Currency__c', p.get('Currency__c'));
      rec.Weight__c = toDecimal(p.get('Weight__c'));
      rec.WeightRaw__c = (String) p.get('WeightRaw__c');
      Object active = p.get('IsActive__c');
      rec.IsActive__c = active == null ? true : toBool(active);
      rec.ImageUrl__c = (String) p.get('ImageUrl__c');
      rec.RawJson__c = (String) p.get('RawJson__c');
      rec.Reconciliation__c = reconciliationId;
      toInsert.add(rec);
    }

    Database.SaveResult[] results = Database.insert(toInsert, false);
    Integer ok = 0;
    Integer ko = 0;
    for (Database.SaveResult r : results) {
      if (r.isSuccess()) {
        ok++;
      } else {
        ko++;
      }
    }

    SupplierReconciliation__c rec = [
      SELECT ProductsCreated__c, ProductsFailed__c, Status__c
      FROM SupplierReconciliation__c
      WHERE Id = :reconciliationId
    ];
    rec.ProductsCreated__c =
      (rec.ProductsCreated__c == null ? 0 : rec.ProductsCreated__c) + ok;
    rec.ProductsFailed__c =
      (rec.ProductsFailed__c == null ? 0 : rec.ProductsFailed__c) + ko;
    if (rec.Status__c != 'Processing') {
      rec.Status__c = 'Processing';
    }
    update rec;

    return ok;
  }

  @AuraEnabled
  public static void markProcessed(Id reconciliationId) {
    if (reconciliationId == null) {
      throw mkException('Reconciliation id is required.');
    }
    SupplierReconciliation__c rec = [
      SELECT ProductsCreated__c, ProductsFailed__c, ProductsExpected__c
      FROM SupplierReconciliation__c
      WHERE Id = :reconciliationId
    ];
    Decimal created = rec.ProductsCreated__c == null
      ? 0
      : rec.ProductsCreated__c;
    Decimal failed = rec.ProductsFailed__c == null ? 0 : rec.ProductsFailed__c;
    Decimal expected = rec.ProductsExpected__c == null
      ? 0
      : rec.ProductsExpected__c;
    String status = (failed > 0 ||
      created < expected)
      ? 'PartiallyProcessed'
      : 'Processed';
    update new SupplierReconciliation__c(
      Id = reconciliationId,
      Status__c = status,
      AnalysisFinishedAt__c = Datetime.now()
    );
  }

  private static Integer extractPrimaryTotalRows(Map<String, Object> mapping) {
    List<Object> sheets = (List<Object>) mapping.get('sheets');
    if (sheets == null) {
      return 0;
    }
    for (Object s : sheets) {
      Map<String, Object> sheet = (Map<String, Object>) s;
      if ('primary'.equals(sheet.get('role'))) {
        Object total = sheet.get('totalRows');
        return total == null ? 0 : Integer.valueOf(total);
      }
    }
    return 0;
  }

  private static Decimal toDecimal(Object v) {
    if (v == null) return null;
    if (v instanceof Decimal) return (Decimal) v;
    if (v instanceof Integer) return Decimal.valueOf((Integer) v);
    if (v instanceof Long) return Decimal.valueOf((Long) v);
    if (v instanceof Double) return Decimal.valueOf((Double) v);
    String s = String.valueOf(v);
    try {
      return Decimal.valueOf(s);
    } catch (Exception e) {
      return null;
    }
  }

  private static Boolean toBool(Object v) {
    if (v == null) return false;
    if (v instanceof Boolean) return (Boolean) v;
    String s = String.valueOf(v).toLowerCase().trim();
    return s == 'true' || s == '1' || s == 'oui' || s == 'yes';
  }

  private static AuraHandledException mkException(String msg) {
    AuraHandledException ex = new AuraHandledException(msg);
    ex.setMessage(msg);
    return ex;
  }
}
