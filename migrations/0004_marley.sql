-- Marley, the recruiter-facing assistant (src/lib/marley). Everything is behind MARLEY_*
-- flags that are off by default; with them off these tables stay empty.
-- Hand-written to only ADD columns/tables (D1 always enforces foreign keys, so a table
-- rebuild would cascade-delete related rows). Existing data is not changed.

-- A journey step that applies only to one recruiter's joiners (personal step set up by Marley).
ALTER TABLE "CampaignStep" ADD COLUMN "ownerUserId" TEXT;
-- Which recruiter wrote a recruiter message (to notice repeated manual work).
ALTER TABLE "Message" ADD COLUMN "authorUserId" TEXT;

CREATE TABLE "MarleySuggestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "recruiterId" TEXT,
    "kind" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "urgency" TEXT NOT NULL DEFAULT 'normal',
    "urgencyReason" TEXT,
    "facts" TEXT NOT NULL DEFAULT '{}',
    "params" TEXT NOT NULL DEFAULT '{}',
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "decidedAt" DATETIME,
    "decidedBy" TEXT,
    "executedAt" DATETIME,
    "result" TEXT,
    "notifiedAt" DATETIME,
    "digestedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarleySuggestion_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MarleySuggestion_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "MarleySuggestion_orgId_dedupeKey_key" ON "MarleySuggestion"("orgId", "dedupeKey");
CREATE INDEX "MarleySuggestion_orgId_status_idx" ON "MarleySuggestion"("orgId", "status");
CREATE INDEX "MarleySuggestion_orgId_recruiterId_status_idx" ON "MarleySuggestion"("orgId", "recruiterId", "status");
CREATE INDEX "MarleySuggestion_orgId_decidedBy_kind_decidedAt_idx" ON "MarleySuggestion"("orgId", "decidedBy", "kind", "decidedAt");

CREATE TABLE "MarleyHeldSend" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "suggestionId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL DEFAULT '',
    "sendAt" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'held',
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" DATETIME,
    "cancelledAt" DATETIME,
    CONSTRAINT "MarleyHeldSend_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MarleyHeldSend_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MarleyHeldSend_status_sendAt_idx" ON "MarleyHeldSend"("status", "sendAt");

CREATE TABLE "MarleyActivity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL DEFAULT '',
    "candidateId" TEXT,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '{}',
    "undoKind" TEXT,
    "undoRef" TEXT,
    "undoneAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarleyActivity_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MarleyActivity_orgId_userId_createdAt_idx" ON "MarleyActivity"("orgId", "userId", "createdAt");

CREATE TABLE "MarleyPreference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL DEFAULT '',
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarleyPreference_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "MarleyPreference_orgId_userId_key_key" ON "MarleyPreference"("orgId", "userId", "key");

CREATE TABLE "MarleyTrustOffer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "streak" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" DATETIME,
    CONSTRAINT "MarleyTrustOffer_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MarleyTrustOffer_orgId_userId_kind_idx" ON "MarleyTrustOffer"("orgId", "userId", "kind");

CREATE TABLE "MarleyDigest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarleyDigest_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "MarleyDigest_orgId_userId_localDate_key" ON "MarleyDigest"("orgId", "userId", "localDate");

CREATE TABLE "MarleyAsk" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "intentKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarleyAsk_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MarleyAsk_orgId_userId_createdAt_idx" ON "MarleyAsk"("orgId", "userId", "createdAt");

CREATE TABLE "MarleyStandingRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "intentKey" TEXT NOT NULL,
    "cadence" TEXT NOT NULL,
    "weekday" INTEGER,
    "time" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'offered',
    "message" TEXT NOT NULL,
    "offeredAt" DATETIME,
    "decidedAt" DATETIME,
    "nextRunAt" DATETIME,
    "lastRunAt" DATETIME,
    "lastResult" TEXT,
    "cooldownUntil" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarleyStandingRequest_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MarleyStandingRequest_status_nextRunAt_idx" ON "MarleyStandingRequest"("status", "nextRunAt");
CREATE INDEX "MarleyStandingRequest_orgId_userId_idx" ON "MarleyStandingRequest"("orgId", "userId");

CREATE TABLE "MarleyAutomationOffer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "patternKey" TEXT NOT NULL,
    "anchor" TEXT NOT NULL,
    "offset" INTEGER NOT NULL,
    "template" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "evidence" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'offered',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" DATETIME,
    "cooldownUntil" DATETIME,
    CONSTRAINT "MarleyAutomationOffer_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MarleyAutomationOffer_orgId_userId_idx" ON "MarleyAutomationOffer"("orgId", "userId");
