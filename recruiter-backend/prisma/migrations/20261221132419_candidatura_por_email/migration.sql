-- CreateEnum
CREATE TYPE "EmailItemState" AS ENUM ('bloqueado', 'pronto', 'na_fila', 'enviando', 'aceito', 'recusado', 'incerto', 'cancelado');

-- CreateEnum
CREATE TYPE "EmailBatchStatus" AS ENUM ('previa', 'confirmado', 'cancelado', 'substituido');

-- CreateEnum
CREATE TYPE "EmailTemplateLanguage" AS ENUM ('pt', 'en', 'es');

-- CreateTable
CREATE TABLE "EmailApplicationSettings" (
    "profileId" TEXT NOT NULL,
    "senderName" TEXT NOT NULL,
    "senderAddress" TEXT NOT NULL,
    "signature" TEXT NOT NULL DEFAULT '',
    "dailyLimit" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailApplicationSettings_pkey" PRIMARY KEY ("profileId")
);

-- CreateTable
CREATE TABLE "EmailTemplate" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "language" "EmailTemplateLanguage" NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "resumeFileId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResumeFile" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResumeFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailBatch" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "status" "EmailBatchStatus" NOT NULL DEFAULT 'previa',
    "revision" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailBatchItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "state" "EmailItemState" NOT NULL,
    "blocks" JSONB NOT NULL,
    "jobUrl" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "evidence" JSONB,
    "templateId" TEXT,
    "senderName" TEXT,
    "senderAddress" TEXT,
    "recipient" TEXT,
    "subject" TEXT,
    "body" TEXT,
    "resumeFileId" TEXT,
    "resumeSha256" TEXT,
    "reservationKey" TEXT,
    "reservedAt" TIMESTAMP(3),
    "attemptId" TEXT,
    "sendingAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "failure" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailBatchItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailTemplate_profileId_name_idx" ON "EmailTemplate"("profileId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeFile_profileId_version_key" ON "ResumeFile"("profileId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeFile_profileId_sha256_key" ON "ResumeFile"("profileId", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "EmailBatch_idempotencyKey_key" ON "EmailBatch"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EmailBatch_profileId_status_createdAt_idx" ON "EmailBatch"("profileId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailBatchItem_reservationKey_key" ON "EmailBatchItem"("reservationKey");

-- CreateIndex
CREATE INDEX "EmailBatchItem_profileId_reservedAt_idx" ON "EmailBatchItem"("profileId", "reservedAt");

-- CreateIndex
CREATE INDEX "EmailBatchItem_state_reservedAt_idx" ON "EmailBatchItem"("state", "reservedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailBatchItem_batchId_jobUrl_key" ON "EmailBatchItem"("batchId", "jobUrl");

-- AddForeignKey
ALTER TABLE "EmailApplicationSettings" ADD CONSTRAINT "EmailApplicationSettings_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_resumeFileId_fkey" FOREIGN KEY ("resumeFileId") REFERENCES "ResumeFile"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeFile" ADD CONSTRAINT "ResumeFile_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailBatch" ADD CONSTRAINT "EmailBatch_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailBatchItem" ADD CONSTRAINT "EmailBatchItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "EmailBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailBatchItem" ADD CONSTRAINT "EmailBatchItem_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailBatchItem" ADD CONSTRAINT "EmailBatchItem_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "EmailTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailBatchItem" ADD CONSTRAINT "EmailBatchItem_resumeFileId_fkey" FOREIGN KEY ("resumeFileId") REFERENCES "ResumeFile"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
