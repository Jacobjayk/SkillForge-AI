import type {
  AdaptiveContextInteractionSummary,
  AdaptiveContextMisconceptionSummary,
  AdaptiveContextPrerequisiteSummary,
  AdaptiveLearnerContext,
  AdaptiveSubjectFormat,
  Competency,
  CompetencyEvidenceInput,
  LearningPath,
  Lesson,
  Module,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PrerequisiteRequirement,
  TeachingInteractionLog,
  TeachingStrategyId,
  WorkspaceSnapshot,
} from '../../shared/types';
import {
  classifyEvidenceProvenance,
  compareEvidenceByCreatedAt,
  didEvidencePass,
} from './freshness';
import {
  evaluatePrerequisiteHealth,
  isMisconceptionActive,
} from './knowledgeModel';
import {
  buildPersistedKnowledgeNodeProjection,
  mapMisconceptionStatusToStage,
} from './knowledgeProjectionService';
import {
  defaultSubjectAdapterRegistry,
  type SubjectAdapterRegistry,
} from './subjectAdapters';

const MAX_RECENT_INTERACTIONS = 8;
const MAX_RECENT_FAILED_ATTEMPTS = 5;
const MAX_ACTIVE_MISCONCEPTIONS = 6;
const MAX_LESSON_EXCERPT_CHARS = 600;
const MAX_SUMMARY_CHARS = 240;

export const TEACHING_STRATEGY_IDS: readonly TeachingStrategyId[] = [
  'foundation_first',
  'conceptual_explanation',
  'analogy_based',
  'step_by_step_breakdown',
  'worked_example',
  'compare_and_contrast',
  'misconception_correction',
  'guided_walkthrough',
  'practical_application',
  'alternative_explanation',
  'challenge_explanation',
] as const;

const STRATEGY_ID_SET = new Set<string>(TEACHING_STRATEGY_IDS);

export class AdaptiveContextError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 404, code = 'CONTEXT_NOT_FOUND') {
    super(message);
    this.name = 'AdaptiveContextError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function truncateText(text: string | undefined | null, maxChars: number): string | undefined {
  if (typeof text !== 'string') return undefined;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 3)}...`;
}

export function isValidTeachingStrategyId(value: unknown): value is TeachingStrategyId {
  return typeof value === 'string' && STRATEGY_ID_SET.has(value);
}

export function parseAdaptiveStrategyFromInteractionLog(log: TeachingInteractionLog): {
  strategyId?: TeachingStrategyId;
  previousUnsuccessfulStrategyId?: TeachingStrategyId;
  unsuccessful?: boolean;
} {
  let strategyId: TeachingStrategyId | undefined;
  let previousUnsuccessfulStrategyId: TeachingStrategyId | undefined;

  if (typeof log.ruleId === 'string') {
    const parts = log.ruleId.split(':');
    const candidate = parts.length > 1 ? parts[parts.length - 1] : log.ruleId;
    if (isValidTeachingStrategyId(candidate)) {
      strategyId = candidate;
    }
  }

  const tagMatch = log.reasonSummary.match(/\[adaptive:([^\]]+)\]/i);
  if (tagMatch?.[1]) {
    const kvPairs = tagMatch[1].split(';');
    for (const pair of kvPairs) {
      const [rawKey, rawVal] = pair.split('=');
      const key = rawKey?.trim();
      const val = rawVal?.trim();
      if (key === 'strategy' && isValidTeachingStrategyId(val)) {
        strategyId = val;
      }
      if (key === 'prevUnsuccessful' && isValidTeachingStrategyId(val)) {
        previousUnsuccessfulStrategyId = val;
      }
    }
  }

  const unsuccessful =
    Boolean(previousUnsuccessfulStrategyId) ||
    /unsuccessful=true|marked_unsuccessful/i.test(log.reasonSummary);

  return {
    strategyId,
    previousUnsuccessfulStrategyId,
    unsuccessful,
  };
}

export function encodeAdaptiveExplanationLogSummary(params: {
  strategyId: TeachingStrategyId;
  requestMode: string;
  previousStrategyId?: TeachingStrategyId | null;
  markPreviousUnsuccessful?: boolean;
  rationale: string;
}): string {
  const prevUnsuccessful =
    params.markPreviousUnsuccessful && params.previousStrategyId
      ? params.previousStrategyId
      : 'none';
  const tag = `[adaptive:strategy=${params.strategyId};mode=${params.requestMode};prevUnsuccessful=${prevUnsuccessful}]`;
  const cleanRationale = params.rationale.replace(/\s+/g, ' ').trim();
  const combined = `${tag} ${cleanRationale}`;
  return combined.length <= 480 ? combined : `${combined.slice(0, 477)}...`;
}

function findLessonLocation(
  learningPath: LearningPath,
  moduleId: string,
  lessonId: string
): { module: Module; lesson: Lesson } | null {
  for (const ms of learningPath.milestones) {
    const mod = ms.modules.find((m) => m.id === moduleId);
    if (mod) {
      const lesson = mod.lessons.find((l) => l.id === lessonId);
      if (lesson) {
        return { module: mod, lesson };
      }
    }
  }
  return null;
}

function resolveTargetCompetency(params: {
  snapshot: WorkspaceSnapshot;
  learningPath: LearningPath;
  module: Module;
  requestedCompetencyId?: string;
}): Competency {
  const pathCompetencies = params.snapshot.competencies.filter(
    (c) => c.learningPathId === params.learningPath.id
  );

  if (params.requestedCompetencyId) {
    const explicit = params.snapshot.competencies.find(
      (c) => c.id === params.requestedCompetencyId
    );
    if (!explicit) {
      throw new AdaptiveContextError(
        'Competency not found for active learner.',
        404,
        'COMPETENCY_NOT_FOUND'
      );
    }
    if (explicit.learningPathId !== params.learningPath.id) {
      throw new AdaptiveContextError(
        'Selected competency does not belong to the specified learning path.',
        400,
        'COMPETENCY_PATH_MISMATCH'
      );
    }
    if (
      params.module.competencyIds.length > 0 &&
      !params.module.competencyIds.includes(explicit.id)
    ) {
      throw new AdaptiveContextError(
        'Selected competency does not belong to the specified module.',
        400,
        'COMPETENCY_MODULE_MISMATCH'
      );
    }
    return explicit;
  }

  for (const compId of params.module.competencyIds) {
    const matched = pathCompetencies.find((c) => c.id === compId);
    if (matched) return matched;
  }

  if (pathCompetencies.length === 1) {
    return pathCompetencies[0];
  }

  throw new AdaptiveContextError(
    'Unable to resolve target competency for this module. Please select a module competency explicitly.',
    400,
    'COMPETENCY_UNRESOLVED'
  );
}

function collectPrerequisiteCompetencyIds(
  learningPath: LearningPath,
  targetModule: Module,
  targetCompetencyId: string,
  ownedPathCompetencyIds: ReadonlySet<string>
): string[] {
  const prereqIds = new Set<string>();
  const modulesById = new Map<string, Module>();
  for (const ms of learningPath.milestones) {
    for (const mod of ms.modules) {
      modulesById.set(mod.id, mod);
    }
  }

  for (const prereqModId of targetModule.prerequisiteModuleIds ?? []) {
    const prereqMod = modulesById.get(prereqModId);
    if (!prereqMod) continue;
    for (const compId of prereqMod.competencyIds) {
      if (compId !== targetCompetencyId && ownedPathCompetencyIds.has(compId)) {
        prereqIds.add(compId);
      }
    }
  }

  // Also treat any earlier competencies inside the same module (ordered before target) as intra-module prerequisites
  const idxInMod = targetModule.competencyIds.indexOf(targetCompetencyId);
  if (idxInMod > 0) {
    for (const compId of targetModule.competencyIds.slice(0, idxInMod)) {
      if (ownedPathCompetencyIds.has(compId)) {
        prereqIds.add(compId);
      }
    }
  }

  return Array.from(prereqIds);
}

function resolvePersistedOrProjectedNode(params: {
  userId: string;
  competency: Competency;
  subject: string;
  persistedNodeByCompId: ReadonlyMap<string, PersistedKnowledgeNode>;
  evidenceByCompId: ReadonlyMap<string, CompetencyEvidenceInput[]>;
  misconceptionsByCompId: ReadonlyMap<string, PersistedMisconceptionRecord[]>;
  nowIso: string;
}): { node: PersistedKnowledgeNode; isProjectedFallback: boolean } {
  const existing = params.persistedNodeByCompId.get(params.competency.id);
  const compEvidence = params.evidenceByCompId.get(params.competency.id) ?? [];
  const compMisconceptions =
    params.misconceptionsByCompId.get(params.competency.id) ?? [];

  if (existing) {
    return { node: existing, isProjectedFallback: false };
  }

  const projected = buildPersistedKnowledgeNodeProjection({
    userId: params.userId,
    competency: params.competency,
    subject: params.subject,
    evidence: compEvidence,
    misconceptions: compMisconceptions,
    nowIso: params.nowIso,
    learnerIntroduced: params.competency.status === 'introduced',
  });
  return { node: projected, isProjectedFallback: true };
}

export function buildAdaptiveLearnerContext(params: {
  snapshot: WorkspaceSnapshot;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  nowIso?: string;
  adapterRegistry?: SubjectAdapterRegistry;
}): AdaptiveLearnerContext {
  const { snapshot, learningPathId, moduleId, lessonId } = params;
  const userId = snapshot.user.id;
  const nowIso = params.nowIso ?? new Date().toISOString();
  const registry = params.adapterRegistry ?? defaultSubjectAdapterRegistry;

  const learningPath = snapshot.learningPaths.find(
    (p) => p.id === learningPathId && p.userId === userId
  );
  if (!learningPath) {
    throw new AdaptiveContextError(
      'Learning path not found for active learner.',
      404,
      'LEARNING_PATH_NOT_FOUND'
    );
  }

  const location = findLessonLocation(learningPath, moduleId, lessonId);
  if (!location) {
    throw new AdaptiveContextError(
      'Module or lesson not found in the specified learning path.',
      404,
      'LESSON_NOT_FOUND'
    );
  }

  const { module, lesson } = location;
  const targetCompetency = resolveTargetCompetency({
    snapshot,
    learningPath,
    module,
    requestedCompetencyId: params.competencyId,
  });

  const ownedPathCompetencies = snapshot.competencies.filter(
    (c) => c.learningPathId === learningPath.id
  );
  const ownedPathCompById = new Map(ownedPathCompetencies.map((c) => [c.id, c]));
  const ownedPathCompIds = new Set(ownedPathCompById.keys());

  const persistedNodeByCompId = new Map<string, PersistedKnowledgeNode>();
  for (const kn of snapshot.knowledgeNodes ?? []) {
    if (kn.userId === userId && ownedPathCompIds.has(kn.competencyId)) {
      persistedNodeByCompId.set(kn.competencyId, kn);
    }
  }

  const evidenceByCompId = new Map<string, CompetencyEvidenceInput[]>();
  for (const ev of snapshot.competencyEvidence) {
    if (ev.userId && ev.userId !== userId) continue;
    if (!ownedPathCompIds.has(ev.competencyId)) continue;
    const list = evidenceByCompId.get(ev.competencyId) ?? [];
    list.push(ev);
    evidenceByCompId.set(ev.competencyId, list);
  }

  const misconceptionsByCompId = new Map<string, PersistedMisconceptionRecord[]>();
  for (const m of snapshot.misconceptions ?? []) {
    if (m.userId && m.userId !== userId) continue;
    if (!ownedPathCompIds.has(m.competencyId)) continue;
    const list = misconceptionsByCompId.get(m.competencyId) ?? [];
    list.push(m);
    misconceptionsByCompId.set(m.competencyId, list);
  }

  // Target competency node & provenance summary
  const targetResolved = resolvePersistedOrProjectedNode({
    userId,
    competency: targetCompetency,
    subject: learningPath.subject,
    persistedNodeByCompId,
    evidenceByCompId,
    misconceptionsByCompId,
    nowIso,
  });

  const targetEvidence = [
    ...(evidenceByCompId.get(targetCompetency.id) ?? []),
  ].sort(compareEvidenceByCreatedAt);

  let validEvidenceCount = 0;
  let richUnaidedPassCount = 0;
  let assistedOnlyCount = 0;
  let objectiveOnlyCount = 0;
  let ambiguousOrLegacyCount = 0;
  let failedAttemptCount = 0;

  const failedItems: {
    sourceType: string;
    verificationType: string;
    score: number;
    assisted: boolean;
    summary: string;
    createdAt: string;
  }[] = [];

  for (const ev of targetEvidence) {
    const prov = classifyEvidenceProvenance(ev, targetCompetency.id);
    if (prov.sourceWeight > 0) {
      validEvidenceCount += 1;
    }
    const passed = didEvidencePass(ev);
    if (prov.sourceWeight > 0 && !passed) {
      failedAttemptCount += 1;
      failedItems.push({
        sourceType: String(ev.sourceType),
        verificationType: String(ev.verificationType ?? 'missing'),
        score: Math.round(ev.score),
        assisted: Boolean(ev.assisted),
        summary: truncateText(
          (ev as { summary?: string }).summary || `${ev.sourceType} attempt`,
          MAX_SUMMARY_CHARS
        )!,
        createdAt: ev.createdAt,
      });
    }
    if (prov.richness === 'rich' && prov.independence === 'unaided' && passed) {
      richUnaidedPassCount += 1;
    }
    if (prov.sourceWeight > 0 && prov.independence === 'assisted') {
      assistedOnlyCount += 1;
    }
    if (prov.sourceWeight > 0 && prov.richness === 'objective_only') {
      objectiveOnlyCount += 1;
    }
    if (
      prov.richness === 'ambiguous_legacy' ||
      prov.richness === 'non_verified_self_check' ||
      prov.richness === 'unsupported' ||
      prov.independence === 'unknown'
    ) {
      ambiguousOrLegacyCount += 1;
    }
  }

  // Prerequisite health evaluation via Phase 4.0A knowledgeModel + SubjectAdapter policy
  const prereqCompIds = collectPrerequisiteCompetencyIds(
    learningPath,
    module,
    targetCompetency.id,
    ownedPathCompIds
  );

  const nodeMapForPrereqs = new Map<string, PersistedKnowledgeNode>();
  for (const prereqId of prereqCompIds) {
    const comp = ownedPathCompById.get(prereqId);
    if (!comp) continue;
    const resolved = resolvePersistedOrProjectedNode({
      userId,
      competency: comp,
      subject: learningPath.subject,
      persistedNodeByCompId,
      evidenceByCompId,
      misconceptionsByCompId,
      nowIso,
    });
    nodeMapForPrereqs.set(prereqId, resolved.node);
  }

  const instructionalFormat: AdaptiveSubjectFormat =
    lesson.format || module.format || 'applied_case_and_analysis';
  const adapter = registry.getAdapter(instructionalFormat);
  const requirements: PrerequisiteRequirement[] = prereqCompIds.map((id) => ({
    competencyId: id,
  }));

  const prerequisiteHealth = evaluatePrerequisiteHealth(
    requirements,
    nodeMapForPrereqs,
    adapter.prerequisitePolicy
  );

  const unhealthyById = new Map(
    prerequisiteHealth.unhealthyPrerequisites.map((u) => [u.competencyId, u])
  );

  const prerequisites: AdaptiveContextPrerequisiteSummary[] = prereqCompIds
    .map((id) => {
      const comp = ownedPathCompById.get(id);
      const node = nodeMapForPrereqs.get(id);
      if (!comp || !node) return null;
      const unhealthy = unhealthyById.get(id);
      return {
        competencyId: id,
        code: comp.code,
        title: comp.title,
        status: unhealthy ? unhealthy.status : ('healthy' as const),
        proficiency: node.proficiency,
        confidenceScore: node.confidenceScore,
        freshnessScale: node.freshnessScale,
        ...(unhealthy ? { reason: unhealthy.reason } : {}),
      };
    })
    .filter((item): item is AdaptiveContextPrerequisiteSummary => item !== null);

  // Active & recurred misconceptions strictly for target competency + user
  const severityWeight = { high: 3, medium: 2, low: 1 } as const;
  const activeMisconceptions: AdaptiveContextMisconceptionSummary[] = (
    misconceptionsByCompId.get(targetCompetency.id) ?? []
  )
    .filter(isMisconceptionActive)
    .sort((a, b) => {
      const recA = a.status === 'recurred' ? 1 : 0;
      const recB = b.status === 'recurred' ? 1 : 0;
      if (recA !== recB) return recB - recA;
      return severityWeight[b.severity] - severityWeight[a.severity];
    })
    .slice(0, MAX_ACTIVE_MISCONCEPTIONS)
    .map((m) => ({
      id: m.id,
      label: m.label,
      description: truncateText(m.description, MAX_SUMMARY_CHARS) || m.label,
      severity: m.severity,
      status: m.status,
      lifecycleStage: m.lifecycleStage ?? mapMisconceptionStatusToStage(m.status),
      occurrenceCount: m.occurrenceCount,
    }));

  // Bounded recent interactions strictly for target competency + user + path
  const rawInteractions = (snapshot.teachingInteractions ?? [])
    .filter(
      (t) =>
        t.userId === userId &&
        t.competencyId === targetCompetency.id &&
        (!t.learningPathId || t.learningPathId === learningPath.id)
    )
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .slice(0, MAX_RECENT_INTERACTIONS);

  const recentInteractions: AdaptiveContextInteractionSummary[] = [];
  const attemptedStrategiesSet = new Set<TeachingStrategyId>();
  const unsuccessfulStrategiesSet = new Set<TeachingStrategyId>();
  let lastStrategyUsed: TeachingStrategyId | null = null;

  for (const log of rawInteractions) {
    const parsed = parseAdaptiveStrategyFromInteractionLog(log);
    if (parsed.strategyId) {
      attemptedStrategiesSet.add(parsed.strategyId);
      if (!lastStrategyUsed) {
        lastStrategyUsed = parsed.strategyId;
      }
    }
    if (parsed.previousUnsuccessfulStrategyId) {
      unsuccessfulStrategiesSet.add(parsed.previousUnsuccessfulStrategyId);
    }
    recentInteractions.push({
      id: log.id,
      occurredAt: log.occurredAt,
      eventType: log.eventType,
      ...(log.ruleId ? { ruleId: log.ruleId } : {}),
      ...(log.action ? { action: log.action } : {}),
      ...(parsed.strategyId ? { strategyId: parsed.strategyId } : {}),
      ...(parsed.unsuccessful ? { unsuccessful: true } : {}),
      reasonSummary:
        truncateText(log.reasonSummary, MAX_SUMMARY_CHARS) || log.eventType,
    });
  }

  return {
    userId,
    learningPathId: learningPath.id,
    learningPathTitle: learningPath.title,
    subject: learningPath.subject,
    desiredProficiency: learningPath.desiredProficiency,
    moduleId: module.id,
    moduleTitle: module.title,
    moduleRationale: truncateText(module.rationale, MAX_SUMMARY_CHARS) || module.title,
    lessonId: lesson.id,
    lessonTitle: lesson.title,
    instructionalFormat,
    lessonObjectives: lesson.objectives.slice(0, 5),
    existingLessonExcerpt: {
      motivation: truncateText(lesson.motivation, MAX_LESSON_EXCERPT_CHARS),
      conceptualExplanation: truncateText(
        lesson.conceptualExplanation,
        MAX_LESSON_EXCERPT_CHARS
      ),
      internalMechanics: truncateText(
        lesson.internalMechanics,
        MAX_LESSON_EXCERPT_CHARS
      ),
      summary: truncateText(lesson.summary, MAX_LESSON_EXCERPT_CHARS),
    },
    targetCompetency: {
      id: targetCompetency.id,
      code: targetCompetency.code,
      title: targetCompetency.title,
      description: targetCompetency.description,
    },
    knowledgeState: {
      proficiency: targetResolved.node.proficiency,
      evidenceMaturity: targetResolved.node.evidenceMaturity,
      transferStatus: targetResolved.node.transferStatus,
      confidenceScore: targetResolved.node.confidenceScore,
      freshnessScale: targetResolved.node.freshnessScale,
      freshnessStatus: targetResolved.node.freshnessStatus,
      lastDemonstratedAt: targetResolved.node.lastDemonstratedAt,
      retentionFailureStreak: targetResolved.node.retentionFailureStreak,
      hasVerifiedRichUnaidedPass: targetResolved.node.hasVerifiedRichUnaidedPass,
      appliedConfidenceCap: targetResolved.node.appliedConfidenceCap,
      isProjectedFallback: targetResolved.isProjectedFallback,
    },
    provenanceSummary: {
      totalEvidenceCount: targetEvidence.length,
      validEvidenceCount,
      richUnaidedPassCount,
      assistedOnlyCount,
      objectiveOnlyCount,
      ambiguousOrLegacyCount,
      failedAttemptCount,
    },
    prerequisites,
    prerequisiteHealth,
    activeMisconceptions,
    recentFailedAttempts: failedItems.slice(-MAX_RECENT_FAILED_ATTEMPTS).reverse(),
    recentInteractions,
    attemptedStrategies: Array.from(attemptedStrategiesSet),
    unsuccessfulStrategies: Array.from(unsuccessfulStrategiesSet),
    lastStrategyUsed,
  };
}
