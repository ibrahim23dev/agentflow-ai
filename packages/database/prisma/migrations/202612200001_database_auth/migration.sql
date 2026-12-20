BEGIN;
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'QUALIFIED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "QuotationStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('SYSTEM', 'USER', 'ASSISTANT', 'TOOL');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'COMPLETED', 'FAILED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'INVALIDATED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email" VARCHAR(254) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "passwordVersion" INTEGER NOT NULL DEFAULT 1,
    "disabledAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Organization" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "name" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Membership" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Membership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshSession" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID NOT NULL,
    "familyId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "parentId" UUID,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "rotatedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "RefreshSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "email" VARCHAR(254),
    "externalReference" VARCHAR(100),
    "deletedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "customerId" UUID,
    "summary" TEXT NOT NULL,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "idempotencyKey" VARCHAR(128),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "sku" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "unit" VARCHAR(50) NOT NULL,
    "unitPrice" DECIMAL(19,4) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" VARCHAR(128),
    "requestHash" CHAR(64),

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Quotation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "leadId" UUID,
    "createdByMembershipId" UUID NOT NULL,
    "quoteGroupId" UUID NOT NULL DEFAULT gen_random_uuid(),
    "number" VARCHAR(100) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
    "currency" VARCHAR(3) NOT NULL,
    "subtotal" DECIMAL(19,4) NOT NULL,
    "total" DECIMAL(19,4) NOT NULL,
    "idempotencyKey" VARCHAR(128),

    CONSTRAINT "Quotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationItem" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "quotationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "sku" VARCHAR(100) NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(19,6) NOT NULL,
    "unitPrice" DECIMAL(19,4) NOT NULL,
    "lineTotal" DECIMAL(19,4) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,

    CONSTRAINT "QuotationItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "customerId" UUID,
    "leadId" UUID,
    "subject" VARCHAR(200) NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "authorMembershipId" UUID,
    "role" "MessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "externalReference" VARCHAR(200),
    "redactedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentRun" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "promptVersionId" UUID NOT NULL,
    "workflowRunId" UUID NOT NULL,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'QUEUED',
    "model" VARCHAR(100),
    "correlationId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentStep" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "agentRunId" UUID NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "position" INTEGER NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'QUEUED',
    "input" JSONB NOT NULL DEFAULT '{}',
    "output" JSONB,
    "fencingToken" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "AgentStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolCall" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "agentStepId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "arguments" JSONB NOT NULL DEFAULT '{}',
    "result" JSONB,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'QUEUED',
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ToolCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Workflow" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "definition" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Workflow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowRun" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "workflowId" UUID NOT NULL,
    "conversationId" UUID,
    "initiatedByMembershipId" UUID NOT NULL,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'QUEUED',
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "correlationId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "nextActionAt" TIMESTAMPTZ(3),

    CONSTRAINT "WorkflowRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Approval" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "workflowRunId" UUID NOT NULL,
    "quotationId" UUID NOT NULL,
    "quotationVersion" INTEGER NOT NULL,
    "requestedByMembershipId" UUID NOT NULL,
    "decidedByMembershipId" UUID,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "decisionKey" VARCHAR(128),
    "requestHash" CHAR(64),
    "reason" VARCHAR(2000),
    "decidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "actorMembershipId" UUID,
    "action" VARCHAR(100) NOT NULL,
    "resourceType" VARCHAR(100) NOT NULL,
    "resourceId" UUID NOT NULL,
    "correlationId" VARCHAR(128) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIUsage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "agentRunId" UUID,
    "workflowRunId" UUID,
    "provider" VARCHAR(50) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "providerRequestId" VARCHAR(200),
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "estimatedCost" DECIMAL(19,8),
    "currency" VARCHAR(3) NOT NULL,

    CONSTRAINT "AIUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromptVersion" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "systemPrompt" TEXT NOT NULL,
    "model" VARCHAR(100),

    CONSTRAINT "PromptVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationId" UUID NOT NULL,
    "workflowRunId" UUID,
    "type" VARCHAR(100) NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "aggregateId" UUID NOT NULL,
    "aggregateVersion" INTEGER NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "publishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");

-- CreateIndex
CREATE INDEX "Membership_userId_active_idx" ON "Membership"("userId", "active");

-- CreateIndex
CREATE INDEX "Membership_organizationId_role_active_idx" ON "Membership"("organizationId", "role", "active");

-- CreateIndex
CREATE INDEX "Membership_organizationId_createdAt_id_idx" ON "Membership"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Membership_organizationId_userId_key" ON "Membership"("organizationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Membership_organizationId_id_key" ON "Membership"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshSession_tokenHash_key" ON "RefreshSession"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshSession_parentId_key" ON "RefreshSession"("parentId");

-- CreateIndex
CREATE INDEX "RefreshSession_userId_revokedAt_expiresAt_idx" ON "RefreshSession"("userId", "revokedAt", "expiresAt");

-- CreateIndex
CREATE INDEX "RefreshSession_familyId_idx" ON "RefreshSession"("familyId");

-- CreateIndex
CREATE INDEX "RefreshSession_expiresAt_idx" ON "RefreshSession"("expiresAt");

-- CreateIndex
CREATE INDEX "Customer_organizationId_email_idx" ON "Customer"("organizationId", "email");

-- CreateIndex
CREATE INDEX "Customer_organizationId_createdAt_id_idx" ON "Customer"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_organizationId_externalReference_key" ON "Customer"("organizationId", "externalReference");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_organizationId_id_key" ON "Customer"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Lead_organizationId_customerId_idx" ON "Lead"("organizationId", "customerId");

-- CreateIndex
CREATE INDEX "Lead_organizationId_status_createdAt_idx" ON "Lead"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_organizationId_createdAt_id_idx" ON "Lead"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_organizationId_idempotencyKey_key" ON "Lead"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_organizationId_id_key" ON "Lead"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Product_organizationId_active_idx" ON "Product"("organizationId", "active");

-- CreateIndex
CREATE INDEX "Product_organizationId_createdAt_id_idx" ON "Product"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Product_organizationId_sku_key" ON "Product"("organizationId", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "Product_organizationId_idempotencyKey_key" ON "Product"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Product_organizationId_id_key" ON "Product"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Quotation_organizationId_customerId_idx" ON "Quotation"("organizationId", "customerId");

-- CreateIndex
CREATE INDEX "Quotation_organizationId_leadId_idx" ON "Quotation"("organizationId", "leadId");

-- CreateIndex
CREATE INDEX "Quotation_organizationId_status_createdAt_idx" ON "Quotation"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Quotation_organizationId_createdAt_id_idx" ON "Quotation"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_organizationId_quoteGroupId_revision_key" ON "Quotation"("organizationId", "quoteGroupId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_organizationId_number_revision_key" ON "Quotation"("organizationId", "number", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_organizationId_idempotencyKey_key" ON "Quotation"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_organizationId_id_key" ON "Quotation"("organizationId", "id");

-- CreateIndex
CREATE INDEX "QuotationItem_organizationId_productId_idx" ON "QuotationItem"("organizationId", "productId");

-- CreateIndex
CREATE INDEX "QuotationItem_organizationId_createdAt_id_idx" ON "QuotationItem"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "QuotationItem_organizationId_quotationId_lineNumber_key" ON "QuotationItem"("organizationId", "quotationId", "lineNumber");

-- CreateIndex
CREATE UNIQUE INDEX "QuotationItem_organizationId_id_key" ON "QuotationItem"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Conversation_organizationId_customerId_idx" ON "Conversation"("organizationId", "customerId");

-- CreateIndex
CREATE INDEX "Conversation_organizationId_leadId_idx" ON "Conversation"("organizationId", "leadId");

-- CreateIndex
CREATE INDEX "Conversation_organizationId_createdAt_id_idx" ON "Conversation"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_organizationId_id_key" ON "Conversation"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Message_organizationId_conversationId_createdAt_idx" ON "Message"("organizationId", "conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "Message_organizationId_createdAt_id_idx" ON "Message"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Message_organizationId_externalReference_key" ON "Message"("organizationId", "externalReference");

-- CreateIndex
CREATE UNIQUE INDEX "Message_organizationId_id_key" ON "Message"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Agent_organizationId_createdAt_id_idx" ON "Agent"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_organizationId_key_key" ON "Agent"("organizationId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_organizationId_id_key" ON "Agent"("organizationId", "id");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_workflowRunId_idx" ON "AgentRun"("organizationId", "workflowRunId");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_agentId_createdAt_idx" ON "AgentRun"("organizationId", "agentId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_promptVersionId_idx" ON "AgentRun"("organizationId", "promptVersionId");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_createdAt_id_idx" ON "AgentRun"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_organizationId_idempotencyKey_key" ON "AgentRun"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_organizationId_id_key" ON "AgentRun"("organizationId", "id");

-- CreateIndex
CREATE INDEX "AgentStep_organizationId_status_leaseUntil_idx" ON "AgentStep"("organizationId", "status", "leaseUntil");

-- CreateIndex
CREATE INDEX "AgentStep_organizationId_createdAt_id_idx" ON "AgentStep"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AgentStep_organizationId_agentRunId_key_attempt_key" ON "AgentStep"("organizationId", "agentRunId", "key", "attempt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentStep_organizationId_id_key" ON "AgentStep"("organizationId", "id");

-- CreateIndex
CREATE INDEX "ToolCall_organizationId_agentStepId_idx" ON "ToolCall"("organizationId", "agentStepId");

-- CreateIndex
CREATE INDEX "ToolCall_organizationId_createdAt_id_idx" ON "ToolCall"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ToolCall_organizationId_idempotencyKey_key" ON "ToolCall"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ToolCall_organizationId_id_key" ON "ToolCall"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Workflow_organizationId_createdAt_id_idx" ON "Workflow"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Workflow_organizationId_key_version_key" ON "Workflow"("organizationId", "key", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Workflow_organizationId_id_key" ON "Workflow"("organizationId", "id");

-- CreateIndex
CREATE INDEX "WorkflowRun_organizationId_status_nextActionAt_idx" ON "WorkflowRun"("organizationId", "status", "nextActionAt");

-- CreateIndex
CREATE INDEX "WorkflowRun_organizationId_workflowId_idx" ON "WorkflowRun"("organizationId", "workflowId");

-- CreateIndex
CREATE INDEX "WorkflowRun_organizationId_conversationId_idx" ON "WorkflowRun"("organizationId", "conversationId");

-- CreateIndex
CREATE INDEX "WorkflowRun_organizationId_initiatedByMembershipId_idx" ON "WorkflowRun"("organizationId", "initiatedByMembershipId");

-- CreateIndex
CREATE INDEX "WorkflowRun_organizationId_createdAt_id_idx" ON "WorkflowRun"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowRun_organizationId_idempotencyKey_key" ON "WorkflowRun"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowRun_organizationId_id_key" ON "WorkflowRun"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Approval_organizationId_status_createdAt_idx" ON "Approval"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Approval_organizationId_quotationId_idx" ON "Approval"("organizationId", "quotationId");

-- CreateIndex
CREATE INDEX "Approval_organizationId_requestedByMembershipId_idx" ON "Approval"("organizationId", "requestedByMembershipId");

-- CreateIndex
CREATE INDEX "Approval_organizationId_decidedByMembershipId_idx" ON "Approval"("organizationId", "decidedByMembershipId");

-- CreateIndex
CREATE INDEX "Approval_organizationId_createdAt_id_idx" ON "Approval"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Approval_organizationId_workflowRunId_quotationId_key" ON "Approval"("organizationId", "workflowRunId", "quotationId");

-- CreateIndex
CREATE UNIQUE INDEX "Approval_organizationId_decisionKey_key" ON "Approval"("organizationId", "decisionKey");

-- CreateIndex
CREATE UNIQUE INDEX "Approval_organizationId_id_key" ON "Approval"("organizationId", "id");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_resourceType_resourceId_createdAt_idx" ON "AuditLog"("organizationId", "resourceType", "resourceId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_actorMembershipId_idx" ON "AuditLog"("organizationId", "actorMembershipId");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_createdAt_id_idx" ON "AuditLog"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_organizationId_id_key" ON "AuditLog"("organizationId", "id");

-- CreateIndex
CREATE INDEX "AIUsage_organizationId_createdAt_idx" ON "AIUsage"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "AIUsage_organizationId_agentRunId_idx" ON "AIUsage"("organizationId", "agentRunId");

-- CreateIndex
CREATE INDEX "AIUsage_organizationId_workflowRunId_idx" ON "AIUsage"("organizationId", "workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "AIUsage_organizationId_provider_providerRequestId_key" ON "AIUsage"("organizationId", "provider", "providerRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "AIUsage_organizationId_id_key" ON "AIUsage"("organizationId", "id");

-- CreateIndex
CREATE INDEX "PromptVersion_organizationId_createdAt_id_idx" ON "PromptVersion"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PromptVersion_organizationId_agentId_version_key" ON "PromptVersion"("organizationId", "agentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "PromptVersion_organizationId_id_key" ON "PromptVersion"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PromptVersion_organizationId_id_agentId_key" ON "PromptVersion"("organizationId", "id", "agentId");

-- CreateIndex
CREATE INDEX "OutboxEvent_organizationId_workflowRunId_idx" ON "OutboxEvent"("organizationId", "workflowRunId");

-- CreateIndex
CREATE INDEX "OutboxEvent_publishedAt_availableAt_leaseUntil_idx" ON "OutboxEvent"("publishedAt", "availableAt", "leaseUntil");

-- CreateIndex
CREATE INDEX "OutboxEvent_organizationId_createdAt_id_idx" ON "OutboxEvent"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_organizationId_idempotencyKey_key" ON "OutboxEvent"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_organizationId_id_key" ON "OutboxEvent"("organizationId", "id");

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshSession" ADD CONSTRAINT "RefreshSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshSession" ADD CONSTRAINT "RefreshSession_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "RefreshSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_organizationId_customerId_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_organizationId_customerId_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_organizationId_leadId_fkey" FOREIGN KEY ("organizationId", "leadId") REFERENCES "Lead"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_organizationId_createdByMembershipId_fkey" FOREIGN KEY ("organizationId", "createdByMembershipId") REFERENCES "Membership"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationItem" ADD CONSTRAINT "QuotationItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationItem" ADD CONSTRAINT "QuotationItem_organizationId_quotationId_fkey" FOREIGN KEY ("organizationId", "quotationId") REFERENCES "Quotation"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationItem" ADD CONSTRAINT "QuotationItem_organizationId_productId_fkey" FOREIGN KEY ("organizationId", "productId") REFERENCES "Product"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_organizationId_customerId_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_organizationId_leadId_fkey" FOREIGN KEY ("organizationId", "leadId") REFERENCES "Lead"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_organizationId_conversationId_fkey" FOREIGN KEY ("organizationId", "conversationId") REFERENCES "Conversation"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_organizationId_authorMembershipId_fkey" FOREIGN KEY ("organizationId", "authorMembershipId") REFERENCES "Membership"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_organizationId_agentId_fkey" FOREIGN KEY ("organizationId", "agentId") REFERENCES "Agent"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_organizationId_promptVersionId_agentId_fkey" FOREIGN KEY ("organizationId", "promptVersionId", "agentId") REFERENCES "PromptVersion"("organizationId", "id", "agentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_organizationId_workflowRunId_fkey" FOREIGN KEY ("organizationId", "workflowRunId") REFERENCES "WorkflowRun"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentStep" ADD CONSTRAINT "AgentStep_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentStep" ADD CONSTRAINT "AgentStep_organizationId_agentRunId_fkey" FOREIGN KEY ("organizationId", "agentRunId") REFERENCES "AgentRun"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolCall" ADD CONSTRAINT "ToolCall_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolCall" ADD CONSTRAINT "ToolCall_organizationId_agentStepId_fkey" FOREIGN KEY ("organizationId", "agentStepId") REFERENCES "AgentStep"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_organizationId_workflowId_fkey" FOREIGN KEY ("organizationId", "workflowId") REFERENCES "Workflow"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_organizationId_conversationId_fkey" FOREIGN KEY ("organizationId", "conversationId") REFERENCES "Conversation"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_organizationId_initiatedByMembershipId_fkey" FOREIGN KEY ("organizationId", "initiatedByMembershipId") REFERENCES "Membership"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_organizationId_workflowRunId_fkey" FOREIGN KEY ("organizationId", "workflowRunId") REFERENCES "WorkflowRun"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_organizationId_quotationId_fkey" FOREIGN KEY ("organizationId", "quotationId") REFERENCES "Quotation"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_organizationId_requestedByMembershipId_fkey" FOREIGN KEY ("organizationId", "requestedByMembershipId") REFERENCES "Membership"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_organizationId_decidedByMembershipId_fkey" FOREIGN KEY ("organizationId", "decidedByMembershipId") REFERENCES "Membership"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_actorMembershipId_fkey" FOREIGN KEY ("organizationId", "actorMembershipId") REFERENCES "Membership"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIUsage" ADD CONSTRAINT "AIUsage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIUsage" ADD CONSTRAINT "AIUsage_organizationId_agentRunId_fkey" FOREIGN KEY ("organizationId", "agentRunId") REFERENCES "AgentRun"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIUsage" ADD CONSTRAINT "AIUsage_organizationId_workflowRunId_fkey" FOREIGN KEY ("organizationId", "workflowRunId") REFERENCES "WorkflowRun"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromptVersion" ADD CONSTRAINT "PromptVersion_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromptVersion" ADD CONSTRAINT "PromptVersion_organizationId_agentId_fkey" FOREIGN KEY ("organizationId", "agentId") REFERENCES "Agent"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxEvent" ADD CONSTRAINT "OutboxEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxEvent" ADD CONSTRAINT "OutboxEvent_organizationId_workflowRunId_fkey" FOREIGN KEY ("organizationId", "workflowRunId") REFERENCES "WorkflowRun"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Tenant isolation and runtime privileges are part of the migration, not ORM-only conventions.

CREATE FUNCTION public.af_is_member(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
 SELECT EXISTS (
  SELECT 1 FROM public."Membership" m JOIN public."User" u ON u.id = m."userId"
  WHERE m."organizationId" = target AND m."userId" = NULLIF(current_setting('app.user_id', true), '')::uuid
    AND m.active AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL
 );
$$;
REVOKE ALL ON FUNCTION public.af_is_member(uuid) FROM PUBLIC;

ALTER TABLE public."Organization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Organization" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_member ON public."Organization" FOR SELECT
 USING ("deletedAt" IS NULL AND public.af_is_member(id));
ALTER TABLE public."Membership" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Membership" FORCE ROW LEVEL SECURITY;
CREATE POLICY own_memberships ON public."Membership" FOR SELECT
 USING ("userId" = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE public."Customer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Customer" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Customer" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Customer"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Customer"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Lead" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Lead" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Lead" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Lead"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Lead"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Product" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Product" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Product" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Product"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Product"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Quotation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Quotation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Quotation" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Quotation"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Quotation"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."QuotationItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."QuotationItem" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."QuotationItem" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "QuotationItem"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "QuotationItem"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Conversation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Conversation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Conversation" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Conversation"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Conversation"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Message" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Message" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Message" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Message"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Message"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Agent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Agent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Agent" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Agent"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Agent"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."AgentRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AgentRun" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."AgentRun" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AgentRun"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AgentRun"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."AgentStep" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AgentStep" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."AgentStep" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AgentStep"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AgentStep"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."ToolCall" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ToolCall" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."ToolCall" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "ToolCall"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "ToolCall"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Workflow" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Workflow" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Workflow" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Workflow"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Workflow"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."WorkflowRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."WorkflowRun" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."WorkflowRun" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "WorkflowRun"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "WorkflowRun"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."Approval" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Approval" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."Approval" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Approval"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "Approval"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."AuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AuditLog" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."AuditLog" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AuditLog"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AuditLog"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."AIUsage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AIUsage" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."AIUsage" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AIUsage"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "AIUsage"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."PromptVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PromptVersion" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."PromptVersion" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "PromptVersion"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "PromptVersion"."organizationId" AND o."deletedAt" IS NULL));

ALTER TABLE public."OutboxEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OutboxEvent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public."OutboxEvent" USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "OutboxEvent"."organizationId" AND o."deletedAt" IS NULL)) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid
 AND public.af_is_member("organizationId")
 AND EXISTS (SELECT 1 FROM public."Organization" o WHERE o.id = "OutboxEvent"."organizationId" AND o."deletedAt" IS NULL));

CREATE POLICY execution_lookup ON public."Organization" FOR SELECT USING (
 current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = 'public."Organization"'::regclass))
 AND current_setting('app.execution_lookup', true) = 'on'
);

CREATE POLICY execution_lookup ON public."Membership" FOR SELECT USING (
 current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = 'public."Membership"'::regclass))
 AND current_setting('app.execution_lookup', true) = 'on'
);

CREATE POLICY execution_lookup ON public."WorkflowRun" FOR SELECT USING (
 current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = 'public."WorkflowRun"'::regclass))
 AND current_setting('app.execution_lookup', true) = 'on'
);

CREATE POLICY execution_lookup ON public."OutboxEvent" FOR SELECT USING (
 current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = 'public."OutboxEvent"'::regclass))
 AND current_setting('app.execution_lookup', true) = 'on'
);

CREATE FUNCTION public.af_resolve_execution(event_id uuid)
RETURNS TABLE ("organizationId" uuid, "userId" uuid, "membershipId" uuid, "workflowRunId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public SET app.execution_lookup = 'on' AS $$
 SELECT e."organizationId", m."userId", m.id, r.id
 FROM public."OutboxEvent" e
 JOIN public."WorkflowRun" r ON r.id = e."workflowRunId" AND r."organizationId" = e."organizationId"
 JOIN public."Membership" m ON m.id = r."initiatedByMembershipId" AND m."organizationId" = r."organizationId"
 JOIN public."User" u ON u.id = m."userId"
 JOIN public."Organization" o ON o.id = m."organizationId"
 WHERE e.id = event_id AND e.type = 'workflow.execute.v1' AND e."schemaVersion" = 1
   AND e."aggregateId" = r.id AND e."aggregateVersion" = r.version
   AND r.status IN ('QUEUED', 'RUNNING') AND m.active AND m.role <> 'VIEWER'
   AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL AND o."deletedAt" IS NULL;
$$;
REVOKE ALL ON FUNCTION public.af_resolve_execution(uuid) FROM PUBLIC;

CREATE FUNCTION public.af_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW."updatedAt" = clock_timestamp(); RETURN NEW; END;
$$;
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."User" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Organization" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Membership" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."RefreshSession" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Customer" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Lead" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Product" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Quotation" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."QuotationItem" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Conversation" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Message" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Agent" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."AgentRun" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."AgentStep" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."ToolCall" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Workflow" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."WorkflowRun" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."Approval" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."AuditLog" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."AIUsage" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."PromptVersion" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public."OutboxEvent" FOR EACH ROW EXECUTE FUNCTION public.af_touch_updated_at();
ALTER TABLE public."Product" ADD CONSTRAINT "Product_money_check" CHECK ("unitPrice" >= 0);
ALTER TABLE public."Product" ADD CONSTRAINT "Product_currency_check" CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE public."Quotation" ADD CONSTRAINT "Quotation_money_check" CHECK (subtotal >= 0 AND total >= 0 AND revision > 0);
ALTER TABLE public."Quotation" ADD CONSTRAINT "Quotation_currency_check" CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE public."QuotationItem" ADD CONSTRAINT "QuotationItem_money_check" CHECK (quantity > 0 AND "unitPrice" >= 0 AND "lineTotal" >= 0 AND "lineNumber" > 0);
ALTER TABLE public."QuotationItem" ADD CONSTRAINT "QuotationItem_currency_check" CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE public."AIUsage" ADD CONSTRAINT "AIUsage_money_check" CHECK ("inputTokens" >= 0 AND "outputTokens" >= 0 AND ("estimatedCost" IS NULL OR "estimatedCost" >= 0));
ALTER TABLE public."AIUsage" ADD CONSTRAINT "AIUsage_currency_check" CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE public."Organization" ADD CONSTRAINT "Organization_version_check" CHECK (version > 0);
ALTER TABLE public."Membership" ADD CONSTRAINT "Membership_version_check" CHECK (version > 0);
ALTER TABLE public."Customer" ADD CONSTRAINT "Customer_version_check" CHECK (version > 0);
ALTER TABLE public."Lead" ADD CONSTRAINT "Lead_version_check" CHECK (version > 0);
ALTER TABLE public."Product" ADD CONSTRAINT "Product_version_check" CHECK (version > 0);
ALTER TABLE public."Quotation" ADD CONSTRAINT "Quotation_version_check" CHECK (version > 0);
ALTER TABLE public."Agent" ADD CONSTRAINT "Agent_version_check" CHECK (version > 0);
ALTER TABLE public."AgentRun" ADD CONSTRAINT "AgentRun_version_check" CHECK (version > 0);
ALTER TABLE public."AgentStep" ADD CONSTRAINT "AgentStep_version_check" CHECK (version > 0);
ALTER TABLE public."ToolCall" ADD CONSTRAINT "ToolCall_version_check" CHECK (version > 0);
ALTER TABLE public."Workflow" ADD CONSTRAINT "Workflow_version_check" CHECK (version > 0);
ALTER TABLE public."WorkflowRun" ADD CONSTRAINT "WorkflowRun_version_check" CHECK (version > 0);
ALTER TABLE public."Approval" ADD CONSTRAINT "Approval_version_check" CHECK (version > 0);
ALTER TABLE public."PromptVersion" ADD CONSTRAINT "PromptVersion_version_check" CHECK (version > 0);

ALTER TABLE public."User" ADD CONSTRAINT user_email_normalized CHECK (email = lower(btrim(email)));
ALTER TABLE public."RefreshSession" ADD CONSTRAINT session_lifetime_check CHECK ("expiresAt" > "createdAt");
ALTER TABLE public."AgentStep" ADD CONSTRAINT step_attempt_check CHECK (attempt > 0 AND position >= 0 AND "fencingToken" >= 0);
ALTER TABLE public."OutboxEvent" ADD CONSTRAINT outbox_attempt_check CHECK (attempts >= 0 AND "schemaVersion" > 0 AND "aggregateVersion" > 0);
ALTER TABLE public."Approval" ADD CONSTRAINT approval_decision_check CHECK (
 (status IN ('APPROVED','REJECTED') AND "decidedByMembershipId" IS NOT NULL AND "decidedAt" IS NOT NULL AND "decidedByMembershipId" <> "requestedByMembershipId")
 OR (status IN ('PENDING','INVALIDATED') AND "decidedByMembershipId" IS NULL AND "decidedAt" IS NULL)
);
CREATE UNIQUE INDEX approval_one_pending_quote ON public."Approval" ("organizationId", "quotationId") WHERE status = 'PENDING';
CREATE INDEX outbox_pending_delivery ON public."OutboxEvent" ("availableAt", "leaseUntil") WHERE "publishedAt" IS NULL;

CREATE FUNCTION public.af_immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Historical records are immutable' USING ERRCODE = '23514'; END;
$$;
CREATE TRIGGER immutable_audit BEFORE UPDATE OR DELETE ON public."AuditLog" FOR EACH ROW EXECUTE FUNCTION public.af_immutable_history();
CREATE TRIGGER immutable_prompt BEFORE UPDATE OR DELETE ON public."PromptVersion" FOR EACH ROW EXECUTE FUNCTION public.af_immutable_history();
CREATE FUNCTION public.af_approval_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status IN ('APPROVED','REJECTED','INVALIDATED') OR NEW.version <> OLD.version + 1
    OR (NEW."organizationId",NEW."workflowRunId",NEW."quotationId",NEW."quotationVersion",NEW."requestedByMembershipId")
       IS DISTINCT FROM (OLD."organizationId",OLD."workflowRunId",OLD."quotationId",OLD."quotationVersion",OLD."requestedByMembershipId")
 THEN RAISE EXCEPTION 'Invalid approval transition' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER approval_transition BEFORE UPDATE ON public."Approval" FOR EACH ROW EXECUTE FUNCTION public.af_approval_transition();
CREATE FUNCTION public.af_quote_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status <> 'DRAFT' AND
 (NEW.currency,NEW.subtotal,NEW.total,NEW."customerId",NEW."leadId",NEW."quoteGroupId",NEW.number,NEW.revision,NEW."createdByMembershipId")
 IS DISTINCT FROM
 (OLD.currency,OLD.subtotal,OLD.total,OLD."customerId",OLD."leadId",OLD."quoteGroupId",OLD.number,OLD.revision,OLD."createdByMembershipId")
 THEN RAISE EXCEPTION 'Submitted quotation content is immutable' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER quote_snapshot BEFORE UPDATE ON public."Quotation" FOR EACH ROW EXECUTE FUNCTION public.af_quote_snapshot();
CREATE FUNCTION public.af_quote_item_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q_status public."QuotationStatus"; q_currency text;
BEGIN
 SELECT status,currency INTO q_status,q_currency FROM public."Quotation"
 WHERE id = COALESCE(NEW."quotationId",OLD."quotationId") AND "organizationId" = COALESCE(NEW."organizationId",OLD."organizationId");
 IF q_status IS DISTINCT FROM 'DRAFT' OR (TG_OP <> 'DELETE' AND NEW.currency <> q_currency)
 THEN RAISE EXCEPTION 'Quotation items require a draft with matching currency' USING ERRCODE = '23514'; END IF;
 IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER quote_item_snapshot BEFORE INSERT OR UPDATE OR DELETE ON public."QuotationItem" FOR EACH ROW EXECUTE FUNCTION public.af_quote_item_snapshot();

-- The runtime role is provisioned outside migrations; do not create users or embed credentials here.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentflow_app') THEN
 GRANT USAGE ON SCHEMA public TO agentflow_app;
 GRANT SELECT ON public."User", public."Organization", public."Membership" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."RefreshSession" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Customer" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Lead" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Product" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Quotation" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."QuotationItem" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Conversation" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Message" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Agent" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."AgentRun" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."AgentStep" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."ToolCall" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Workflow" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."WorkflowRun" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."Approval" TO agentflow_app;
 GRANT SELECT,INSERT ON public."AuditLog" TO agentflow_app;
 GRANT SELECT,INSERT ON public."AIUsage" TO agentflow_app;
 GRANT SELECT,INSERT ON public."PromptVersion" TO agentflow_app;
 GRANT SELECT,INSERT,UPDATE ON public."OutboxEvent" TO agentflow_app;
 GRANT EXECUTE ON FUNCTION public.af_is_member(uuid), public.af_resolve_execution(uuid) TO agentflow_app;
 END IF;
END $$;
COMMIT;
