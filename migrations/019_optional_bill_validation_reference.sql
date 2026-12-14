-- Monnify returns validation references only for products that require them.
-- Keep a successful validation record even when vendInstruction.requireValidationRef is false.
ALTER TABLE bill_payment_customer_validations
  ALTER COLUMN validation_reference DROP NOT NULL;

-- Explicitly keep transaction validation references optional for no-reference products.
ALTER TABLE bill_payment_transactions
  ALTER COLUMN validation_reference DROP NOT NULL;
