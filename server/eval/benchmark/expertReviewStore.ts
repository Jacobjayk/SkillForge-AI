import fs from 'node:fs';
import path from 'node:path';
import type {
  AIBenchmarkCase,
  AIBenchmarkCaseReviewDecision,
  AIBenchmarkCaseReviewRecord,
  AIBenchmarkHumanScoreRecord,
  AIBenchmarkReferenceVerificationStatus,
} from '../../../shared/types';
import { resolveDefaultDataDir } from '../../data/repository';

const MAX_REVIEW_RECORDS = 500;

interface ExpertReviewStoreFile {
  userId: string;
  caseReviews: AIBenchmarkCaseReviewRecord[];
  humanScores: AIBenchmarkHumanScoreRecord[];
}

function sanitizeUid(uid: string): string {
  return uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96) || 'user-primary';
}

function reviewStorePath(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return path.join(
    resolveDefaultDataDir(env),
    'ai-benchmarks',
    `${sanitizeUid(userId)}-reviews.json`
  );
}

function readReviewStore(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): ExpertReviewStoreFile {
  const filePath = reviewStorePath(userId, env);
  if (!fs.existsSync(filePath)) {
    return { userId, caseReviews: [], humanScores: [] };
  }
  try {
    const parsed = JSON.parse(
      fs.readFileSync(filePath, 'utf-8')
    ) as Partial<ExpertReviewStoreFile>;
    return {
      userId,
      caseReviews: Array.isArray(parsed.caseReviews) ? parsed.caseReviews : [],
      humanScores: Array.isArray(parsed.humanScores) ? parsed.humanScores : [],
    };
  } catch {
    return { userId, caseReviews: [], humanScores: [] };
  }
}

function writeReviewStore(
  store: ExpertReviewStoreFile,
  env: NodeJS.ProcessEnv = process.env
): void {
  const filePath = reviewStorePath(store.userId, env);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

export function listCaseReviewsForUser(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): AIBenchmarkCaseReviewRecord[] {
  return readReviewStore(userId, env).caseReviews;
}

export function listHumanScoresForUser(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): AIBenchmarkHumanScoreRecord[] {
  return readReviewStore(userId, env).humanScores;
}

export function recordCaseReviewDecision(params: {
  ownerUserId: string;
  benchCase: AIBenchmarkCase;
  decision: AIBenchmarkCaseReviewDecision;
  approveReferenceAnswer: boolean;
  reviewerUserId: string;
  reviewerEmail: string;
  rationale: string;
  disagreements?: string | null;
  updatedKeyPoints?: string[];
  updatedAlternatives?: string[];
  env?: NodeJS.ProcessEnv;
}): AIBenchmarkCaseReviewRecord {
  const env = params.env ?? process.env;
  const store = readReviewStore(params.ownerUserId, env);
  const previousStatus: AIBenchmarkReferenceVerificationStatus =
    params.benchCase.referenceAnswer?.verificationStatus ?? 'none';

  const newStatus: AIBenchmarkReferenceVerificationStatus =
    params.decision === 'approved' && params.approveReferenceAnswer
      ? 'human_verified'
      : params.decision === 'rejected'
        ? 'none'
        : 'ai_draft_unverified';

  const record: AIBenchmarkCaseReviewRecord = {
    id: `case-rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    caseId: params.benchCase.id,
    caseVersion: params.benchCase.version,
    decision: params.decision,
    approveReferenceAnswer: params.approveReferenceAnswer,
    reviewerUserId: params.reviewerUserId,
    reviewerEmail: params.reviewerEmail,
    rationale: params.rationale,
    disagreements: params.disagreements ?? null,
    ...(params.updatedKeyPoints ? { updatedKeyPoints: params.updatedKeyPoints } : {}),
    ...(params.updatedAlternatives
      ? { updatedAlternatives: params.updatedAlternatives }
      : {}),
    previousVerificationStatus: previousStatus,
    newVerificationStatus: newStatus,
    createdAt: new Date().toISOString(),
  };

  // Preserve full immutable history (prepend newest)
  store.caseReviews = [record, ...store.caseReviews].slice(0, MAX_REVIEW_RECORDS);
  writeReviewStore(store, env);
  return record;
}

export function recordHumanResponseScore(params: {
  ownerUserId: string;
  entry: Omit<AIBenchmarkHumanScoreRecord, 'id' | 'createdAt'>;
  env?: NodeJS.ProcessEnv;
}): AIBenchmarkHumanScoreRecord {
  const env = params.env ?? process.env;
  const store = readReviewStore(params.ownerUserId, env);
  const record: AIBenchmarkHumanScoreRecord = {
    ...params.entry,
    id: `human-score-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
  };
  store.humanScores = [record, ...store.humanScores].slice(0, MAX_REVIEW_RECORDS);
  writeReviewStore(store, env);
  return record;
}

/**
 * Applies the latest human-expert review decisions non-destructively onto
 * benchmark cases (preserving historical review records in the store).
 */
export function applyCaseReviewsToCases(
  cases: readonly AIBenchmarkCase[],
  reviews: readonly AIBenchmarkCaseReviewRecord[]
): AIBenchmarkCase[] {
  if (reviews.length === 0) return [...cases];

  // Reviews are ordered newest-first; take latest per caseId
  const latestByCase = new Map<string, AIBenchmarkCaseReviewRecord>();
  for (const r of reviews) {
    if (!latestByCase.has(r.caseId)) {
      latestByCase.set(r.caseId, r);
    }
  }

  return cases.map((c) => {
    const rev = latestByCase.get(c.id);
    if (!rev) return c;
    return {
      ...c,
      curationTier:
        rev.newVerificationStatus === 'human_verified'
          ? 'expert_curated'
          : c.curationTier,
      referenceAnswer: {
        ...c.referenceAnswer,
        verificationStatus: rev.newVerificationStatus,
        reviewedBy:
          rev.newVerificationStatus === 'human_verified'
            ? rev.reviewerEmail
            : null,
        reviewedAt:
          rev.newVerificationStatus === 'human_verified' ? rev.createdAt : null,
        ...(rev.updatedKeyPoints && rev.updatedKeyPoints.length > 0
          ? { expectedKeyPoints: rev.updatedKeyPoints }
          : {}),
        ...(rev.updatedAlternatives && rev.updatedAlternatives.length > 0
          ? { acceptableAlternatives: rev.updatedAlternatives }
          : {}),
      },
    };
  });
}
