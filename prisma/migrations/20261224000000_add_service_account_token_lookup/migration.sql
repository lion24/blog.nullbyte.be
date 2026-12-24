-- AlterTable
ALTER TABLE "ServiceAccount" ADD COLUMN "tokenLookup" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "ServiceAccount_tokenLookup_key" ON "ServiceAccount"("tokenLookup");
