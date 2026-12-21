-- Inbound routing per workspace, review queue for unmatched messages, link revocation,
-- arrival confirmation, pre-offer engagement signals, response-time escalation and
-- HRMS connectors.
-- Hand-written to only ADD columns/tables (D1 always enforces foreign keys, so a
-- table rebuild would cascade-delete related rows). Existing data is not changed.

ALTER TABLE "Candidate" ADD COLUMN "portalTokenRevokedAt" DATETIME;
ALTER TABLE "Candidate" ADD COLUMN "arrivalReportedAt" DATETIME;
ALTER TABLE "Candidate" ADD COLUMN "priorEngagement" TEXT;
ALTER TABLE "Candidate" ADD COLUMN "hrmsProvider" TEXT;
ALTER TABLE "Candidate" ADD COLUMN "hrmsEmployeeId" TEXT;
ALTER TABLE "Candidate" ADD COLUMN "hrmsSyncedAt" DATETIME;
ALTER TABLE "WelcomeMessage" ADD COLUMN "revokedAt" DATETIME;
ALTER TABLE "Concern" ADD COLUMN "escalatedAt" DATETIME;

-- CreateTable
CREATE TABLE "ChannelEndpoint" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChannelEndpoint_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ChannelEndpoint_channel_address_key" ON "ChannelEndpoint"("channel", "address");

-- CreateTable
CREATE TABLE "InboundReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT,
    "channel" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "toAddress" TEXT,
    "body" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "candidateIds" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME,
    CONSTRAINT "InboundReview_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "InboundReview_orgId_resolvedAt_idx" ON "InboundReview"("orgId", "resolvedAt");

-- CreateTable
CREATE TABLE "HrmsConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "settings" TEXT NOT NULL DEFAULT '{}',
    "credentials" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "HrmsConnection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "HrmsConnection_orgId_key" ON "HrmsConnection"("orgId");
