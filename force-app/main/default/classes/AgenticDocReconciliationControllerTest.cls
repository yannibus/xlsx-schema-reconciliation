@IsTest
private class AgenticDocReconciliationControllerTest {
    private static String b64(String body) {
        return EncodingUtil.base64Encode(Blob.valueOf(body));
    }

    private class StubInvoker implements AgenticDocReconciliationController.LlmInvoker {
        public String response;
        public String received;
        public Boolean shouldThrow = false;
        public String invoke(String csvSamples) {
            this.received = csvSamples;
            if (shouldThrow)
                throw new CalloutException('boom');
            return response;
        }
    }

    @IsTest
    static void createReconciliation_happyPath_createsShell() {
        Test.startTest();
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 3);
        Test.stopTest();

        SupplierReconciliation__c rec = [
            SELECT SupplierName__c, Status__c, CsvCount__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals('ACME Supplies', rec.SupplierName__c);
        System.assertEquals('Draft', rec.Status__c);
        System.assertEquals(3, rec.CsvCount__c);
    }

    @IsTest
    static void createReconciliation_blankSupplier_throws() {
        try {
            AgenticDocReconciliationController.createReconciliation('', 1);
            System.assert(false, 'expected exception');
        } catch (AuraHandledException ex) {
            /* expected */
        }
    }

    @IsTest
    static void createReconciliation_zeroCount_throws() {
        try {
            AgenticDocReconciliationController.createReconciliation('ACME Supplies', 0);
            System.assert(false, 'expected exception');
        } catch (AuraHandledException ex) {
            /* expected */
        }
    }

    @IsTest
    static void attachCsv_happyPath_createsContentVersion() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);

        Test.startTest();
        AgenticDocReconciliationController.attachCsv(recId, 'a.csv', b64('h\nv'));
        Test.stopTest();

        Integer attached = [
            SELECT COUNT()
            FROM ContentDocumentLink
            WHERE LinkedEntityId = :recId
        ];
        System.assertEquals(1, attached);
    }

    @IsTest
    static void attachCsv_blankPayload_throws() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        try {
            AgenticDocReconciliationController.attachCsv(recId, 'a.csv', '');
            System.assert(false, 'expected exception');
        } catch (AuraHandledException ex) {
            /* expected */
        }
    }

    @IsTest
    static void markCleaned_happyPath_flipsStatus() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);

        Test.startTest();
        AgenticDocReconciliationController.markCleaned(recId);
        Test.stopTest();

        SupplierReconciliation__c rec = [
            SELECT Status__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals('Cleaned', rec.Status__c);
    }

    @IsTest
    static void analyzeSchema_happyPath_storesMappingAndSample() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        StubInvoker stub = new StubInvoker();
        stub.response = '{"sheets":[{"name":"a","role":"primary","totalRows":4823,"columnMappings":{}}],"joins":[],"sampleProduct":{"Code__c":"X1"}}';
        AgenticDocReconciliationController.invoker = stub;

        Test.startTest();
        String mapping = AgenticDocReconciliationController.analyzeSchema(recId, '=== SHEET: a ===\nh\nv');
        Test.stopTest();

        SupplierReconciliation__c rec = [
            SELECT Status__c, MappingJson__c, SampleProductJson__c, ProductsExpected__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals('Mapped', rec.Status__c);
        System.assertEquals(stub.response, rec.MappingJson__c);
        System.assert(rec.SampleProductJson__c.contains('X1'), 'sample persisted');
        System.assertEquals(4823, rec.ProductsExpected__c);
        System.assertEquals(stub.response, mapping);
    }

    @IsTest
    static void analyzeSchema_invokerThrows_setsFailedStatus() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        StubInvoker stub = new StubInvoker();
        stub.shouldThrow = true;
        AgenticDocReconciliationController.invoker = stub;

        Test.startTest();
        try {
            AgenticDocReconciliationController.analyzeSchema(recId, 'samples');
            System.assert(false, 'expected exception');
        } catch (AuraHandledException ex) {
            /* expected */
        }
        Test.stopTest();

        SupplierReconciliation__c rec = [
            SELECT Status__c, ErrorMessage__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals('Failed', rec.Status__c);
        System.assert(rec.ErrorMessage__c.contains('boom'), 'error persisted');
    }

    @IsTest
    static void analyzeSchema_blankSamples_throws() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        try {
            AgenticDocReconciliationController.analyzeSchema(recId, '');
            System.assert(false, 'expected exception');
        } catch (AuraHandledException ex) {
            /* expected */
        }
    }

    @IsTest
    static void createProductsBatch_happyPath_insertsAndCounts() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        String productsJson = '[{"Code__c":"X1","Label__c":"Hose 5L","PriceHT__c":39.5,"Currency__c":"EUR","Weight__c":5,"WeightRaw__c":"5L","Unit__c":"L","IsActive__c":true,"RawJson__c":"{}"}]';

        Test.startTest();
        Integer inserted = AgenticDocReconciliationController.createProductsBatch(recId, productsJson);
        Test.stopTest();

        System.assertEquals(1, inserted);
        Product__c p = [
            SELECT Code__c, Label__c, PriceHT__c, Currency__c, Weight__c, Unit__c
            FROM Product__c
            WHERE Reconciliation__c = :recId
            LIMIT 1
        ];
        System.assertEquals('X1', p.Code__c);
        System.assertEquals('Hose 5L', p.Label__c);
        System.assertEquals(39.5, p.PriceHT__c);
        System.assertEquals(5, p.Weight__c);
        System.assertEquals('L', p.Unit__c);

        SupplierReconciliation__c rec = [
            SELECT ProductsCreated__c, Status__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals(1, rec.ProductsCreated__c);
        System.assertEquals('Processing', rec.Status__c);
    }

    @IsTest
    static void createProductsBatch_over200_throws() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        List<Map<String, Object>> tooMany = new List<Map<String, Object>>();
        for (Integer i = 0; i < 201; i++) {
            tooMany.add(new Map<String, Object>{ 'Code__c' => 'X' + i });
        }
        try {
            AgenticDocReconciliationController.createProductsBatch(recId, JSON.serialize(tooMany));
            System.assert(false, 'expected exception');
        } catch (AuraHandledException ex) {
            /* expected */
        }
    }

    @IsTest
    static void createProductsBatch_emptyList_throws() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        try {
            AgenticDocReconciliationController.createProductsBatch(recId, '[]');
            System.assert(false, 'expected exception');
        } catch (AuraHandledException ex) {
            /* expected */
        }
    }

    @IsTest
    static void markProcessed_allCreated_setsProcessed() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        update new SupplierReconciliation__c(
            Id = recId,
            ProductsExpected__c = 5,
            ProductsCreated__c = 5,
            ProductsFailed__c = 0
        );

        Test.startTest();
        AgenticDocReconciliationController.markProcessed(recId);
        Test.stopTest();

        SupplierReconciliation__c rec = [
            SELECT Status__c, AnalysisFinishedAt__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals('Processed', rec.Status__c);
        System.assertNotEquals(null, rec.AnalysisFinishedAt__c);
    }

    @IsTest
    static void markProcessed_someFailed_setsPartiallyProcessed() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        update new SupplierReconciliation__c(
            Id = recId,
            ProductsExpected__c = 5,
            ProductsCreated__c = 4,
            ProductsFailed__c = 1
        );

        Test.startTest();
        AgenticDocReconciliationController.markProcessed(recId);
        Test.stopTest();

        SupplierReconciliation__c rec = [
            SELECT Status__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals('PartiallyProcessed', rec.Status__c);
    }

    @IsTest
    static void markProcessed_underExpected_setsPartiallyProcessed() {
        Id recId = AgenticDocReconciliationController.createReconciliation('ACME Supplies', 1);
        update new SupplierReconciliation__c(
            Id = recId,
            ProductsExpected__c = 10,
            ProductsCreated__c = 8,
            ProductsFailed__c = 0
        );

        Test.startTest();
        AgenticDocReconciliationController.markProcessed(recId);
        Test.stopTest();

        SupplierReconciliation__c rec = [
            SELECT Status__c
            FROM SupplierReconciliation__c
            WHERE Id = :recId
        ];
        System.assertEquals('PartiallyProcessed', rec.Status__c);
    }
}
