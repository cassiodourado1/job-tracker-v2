-- AlterTable
ALTER TABLE "EmailBatchItem" ADD COLUMN     "adjustments" JSONB NOT NULL DEFAULT '{}';
