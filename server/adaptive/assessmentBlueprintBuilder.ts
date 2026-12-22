import type {
  AdaptiveAssessmentSession,
  AdaptiveAssessmentType,
  AssessmentBlueprint,
  AssessmentBlueprintCompetencyTarget,
  AssessmentBlueprintObjective,
  AssessmentBlueprintPrerequisite,
  AssessmentBlueprintSection,
  AssessmentDeliveryConditions,
  AssessmentItemSlotPlan,
  AssessmentScoringRules,
  Competency,
  CreateAssessmentBlueprintRequest,
  LearningPath,
  Module,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeDifficulty,
  PracticeExerciseFormat,
  PracticeSession,
  SubjectAdapter,
  WorkspaceSnapshot,
} from '../../shared/types';
import { evaluatePrerequisiteHealth, isMisconceptionActive } from './knowledgeModel';
import { buildPersistedKnowledgeNodeProjection } from './knowledgeProjectionService';
import {
  difficultyToIndex,
  indexToDifficulty,
  PRACTICE_DIFFICULTY_SCALE,
  selectExerciseFormatForContext,
} from './practiceSelector';
import { defaultSubjectAdapterRegistry } from './subjectAdapters';

export class AssessmentBlueprintError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(
    message: string,
    statusCode = 400,
    code = 'INVALID_ASSESSMENT_BLUEPRINT'
  ) {
    super(message);
    this.name = 'AssessmentBlueprintError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const PROGRAMMING_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'code_writing',
  'debugging',
]);

const OBJECTIVE_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'multiple_choice',
  'multiple_select',
  'fill_in_blank',
  'concept_check',
  'numerical',
]);

const VALID_ASSESSMENT_TYPES = new Set<AdaptiveAssessmentType>([
  'diagnostic',
  'module',
  'competency',
  'learning_path',
  'retention',
  'transfer',
  'final_mastery',
]);

function createEmptyDifficultyDistribution(): Record<PracticeDifficulty, number> {
  return {
    Beginner: 0,
    Developing: 0,
    Intermediate: 0,
    Advanced: 0,
    Expert: 0,
  };
}

function getAllModules(path: LearningPath): Module[] {
  return path.milestones.flatMap((ms) => ms.modules);
}

function resolveNodeForCompetency(
  snapshot: WorkspaceSnapshot,
  competency: Competency,
  nowIso: string
): PersistedKnowledgeNode {
  const existing = (snapshot.knowledgeNodes ?? []).find(
    (n) => n.competencyId === competency.id
  );
  if (existing) return existing;

  const path = snapshot.learningPaths.find(
    (p) => p.id === competency.learningPathId
  );
  const evidence = snapshot.competencyEvidence.filter(
    (e) => e.competencyId === competency.id
  );
  const misconceptions = (snapshot.misconceptions ?? []).filter(
    (m) => m.competencyId === competency.id
  );

  return buildPersistedKnowledgeNodeProjection({
    userId: snapshot.user.id,
    competency,
    subject: path?.subject,
    evidence,
    misconceptions,
    nowIso,
  });
}

function distributeIntegerWeights(rawWeights: number[], total = 100): number[] {
  if (rawWeights.length === 0) return [];
  const sum = rawWeights.reduce((acc, w) => acc + Math.max(0.01, w), 0);
  const exact = rawWeights.map((w) => (Math.max(0.01, w) / sum) * total);
  const floored = exact.map((v) => Math.floor(v));
  let remainder = total - floored.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - floored[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < remainder; k++) {
    floored[order[k % order.length].i] += 1;
  }
  return floored;
}

function defaultItemCountForType(
  type: AdaptiveAssessmentType,
  competencyCount: number,
  requestedCount?: number
): number {
  let base: number;
  switch (type) {
    case 'diagnostic':
      base = Math.min(6, Math.max(3, competencyCount));
      break;
    case 'competency':
      base = 3;
      break;
    case 'retention':
      base = Math.min(4, Math.max(3, competencyCount));
      break;
    case 'transfer':
      base = 3;
      break;
    case 'module':
      base = Math.min(5, Math.max(3, competencyCount + 1));
      break;
    case 'learning_path':
      base = Math.min(6, Math.max(4, competencyCount));
      break;
    case 'final_mastery':
      base = Math.min(6, Math.max(4, competencyCount + 1));
      break;
  }
  if (typeof requestedCount === 'number' && Number.isFinite(requestedCount)) {
    return Math.max(2, Math.min(8, Math.round(requestedCount)));
  }
  return Math.max(3, Math.min(6, base));
}

function buildScoringRulesAndConditions(params: {
  assessmentType: AdaptiveAssessmentType;
  requestedTimeLimitMinutes?: number;
  requestedHintsPermitted?: boolean;
  requestedReferencePermitted?: boolean;
  totalItems: number;
}): {
  scoringRules: AssessmentScoringRules;
  conditions: AssessmentDeliveryConditions;
  estimatedMinutes: number;
} {
  const { assessmentType, totalItems } = params;
  const estimatedMinutes = Math.max(6, totalItems * 4);

  const highStakes =
    assessmentType === 'final_mastery' ||
    assessmentType === 'transfer' ||
    assessmentType === 'retention';

  const defaultTimeLimit =
    assessmentType === 'final_mastery'
      ? Math.max(20, totalItems * 6)
      : assessmentType === 'retention'
        ? Math.max(12, totalItems * 4)
        : undefined;

  const timeLimitMinutes =
    typeof params.requestedTimeLimitMinutes === 'number' &&
    params.requestedTimeLimitMinutes > 0
      ? Math.min(180, Math.round(params.requestedTimeLimitMinutes))
      : defaultTimeLimit;

  const hintsPermitted =
    assessmentType === 'final_mastery' || assessmentType === 'transfer'
      ? false
      : typeof params.requestedHintsPermitted === 'boolean'
        ? params.requestedHintsPermitted
        : assessmentType === 'diagnostic';

  const referenceMaterialsPermitted =
    assessmentType === 'retention'
      ? false
      : typeof params.requestedReferencePermitted === 'boolean'
        ? params.requestedReferencePermitted
        : assessmentType === 'module' || assessmentType === 'learning_path';

  const scoringRules: AssessmentScoringRules = {
    weightedByBlueprint: true,
    partialCreditEnabled: true,
    unansweredCountsAsZero: true,
    uncertaintyTriggersReview: true,
    passThresholdPercent:
      assessmentType === 'final_mastery'
        ? 80
        : assessmentType === 'diagnostic'
          ? 70
          : 75,
    minimumIndependentSharePercent: highStakes ? 100 : 60,
    requireRichEvidenceForPass:
      assessmentType === 'final_mastery' ||
      assessmentType === 'transfer' ||
      assessmentType === 'competency',
  };

  const conditions: AssessmentDeliveryConditions = {
    allowNavigation: assessmentType !== 'retention',
    allowResume: assessmentType !== 'final_mastery',
    hintsPermitted,
    referenceMaterialsPermitted,
    independentCompletionRequired: highStakes || assessmentType === 'competency',
    ...(timeLimitMinutes ? { timeLimitMinutes } : {}),
    allowFinalizedEdits: false,
  };

  return { scoringRules, conditions, estimatedMinutes };
}

function buildPurposeAndInstructions(params: {
  assessmentType: AdaptiveAssessmentType;
  scopeSummary: string;
  conditions: AssessmentDeliveryConditions;
  scoringRules: AssessmentScoringRules;
}): { titlePrefix: string; purpose: string; instructions: string[] } {
  const { assessmentType, scopeSummary, conditions, scoringRules } = params;

  const metaByType: Record<
    AdaptiveAssessmentType,
    { titlePrefix: string; purpose: string }
  > = {
    diagnostic: {
      titlePrefix: 'Diagnostic Assessment',
      purpose: `Baseline calibration across ${scopeSummary} to identify verified strengths, missing prerequisites, and misconceptions without assuming prior mastery.`,
    },
    module: {
      titlePrefix: 'Module Assessment',
      purpose: `Structured verification of the learning objectives and competencies taught in ${scopeSummary}.`,
    },
    competency: {
      titlePrefix: 'Competency Verification',
      purpose: `Focused evidence-gathering assessment measuring independent understanding and application for ${scopeSummary}.`,
    },
    learning_path: {
      titlePrefix: 'Learning Path Assessment',
      purpose: `Cross-module synthesis verifying coherent mastery across ${scopeSummary}.`,
    },
    retention: {
      titlePrefix: 'Retention Assessment',
      purpose: `Closed-book recall and applied verification targeting competencies with aging or previously lapsed evidence in ${scopeSummary}.`,
    },
    transfer: {
      titlePrefix: 'Transfer Assessment',
      purpose: `Novel-context problem solving verifying whether knowledge in ${scopeSummary} transfers to unfamiliar constraints without cues.`,
    },
    final_mastery: {
      titlePrefix: 'Final Mastery Assessment',
      purpose: `Comprehensive independent demonstration across required objectives in ${scopeSummary}. Passing supplies high-rigor evidence to the mastery model without bypassing retention or transfer gates.`,
    },
  };

  const { titlePrefix, purpose } = metaByType[assessmentType];
  const instructions: string[] = [
    `Complete all items independently to maximize verified evidence quality (passing threshold: ${scoringRules.passThresholdPercent}%).`,
    conditions.hintsPermitted
      ? 'Hints are permitted for this assessment, but any hinted item is recorded as assisted evidence and cannot establish independent mastery.'
      : 'Hints are disabled for this assessment to preserve clean independent measurement.',
    conditions.allowNavigation
      ? 'You may move between questions and save progress before submitting. Once submitted, responses are finalized.'
      : 'Questions are delivered sequentially. Save and submit each response carefully before finishing.',
    conditions.timeLimitMinutes
      ? `Server-enforced time limit: ${conditions.timeLimitMinutes} minutes from assessment start.`
      : 'No strict countdown timer; take the time needed to explain your reasoning clearly.',
    'Unanswered items are tracked separately from incorrect answers and receive 0 points.',
  ];

  return { titlePrefix, purpose, instructions };
}

function selectFormatPoolForAssessment(params: {
  subject: string;
  adapter: SubjectAdapter;
  assessmentType: AdaptiveAssessmentType;
  totalItems: number;
}): PracticeExerciseFormat[] {
  const { subject, adapter, assessmentType, totalItems } = params;
  const formats: PracticeExerciseFormat[] = [];

  const modeSequence =
    assessmentType === 'diagnostic'
      ? (['foundational', 'application', 'misconception_targeted', 'guided'] as const)
      : assessmentType === 'transfer'
        ? (['transfer', 'challenge', 'application'] as const)
        : assessmentType === 'retention'
          ? (['retention', 'application', 'misconception_targeted'] as const)
          : assessmentType === 'final_mastery'
            ? (['application', 'transfer', 'challenge', 'misconception_targeted'] as const)
            : (['application', 'guided', 'misconception_targeted', 'foundational'] as const);

  for (let i = 0; i < totalItems; i++) {
    const mode = modeSequence[i % modeSequence.length];
    const picked = selectExerciseFormatForContext({
      subject,
      adapter,
      mode,
      difficulty: i === 0 ? 'Developing' : 'Intermediate',
      recentFormats: [...formats].reverse(),
    });
    formats.push(picked.format);
  }

  // Ensure every non-diagnostic assessment includes at least one rich (non-objective-only) format
  // and every assessment includes a realistic mix (at least one objective or concise check when >= 3 items)
  const hasRich = formats.some((f) => !OBJECTIVE_ONLY_FORMATS.has(f));
  if (!hasRich && formats.length > 0) {
    formats[formats.length - 1] = adapter.isProgrammingDomain
      ? 'debugging'
      : 'scenario';
  }
  const hasObjective = formats.some((f) => OBJECTIVE_ONLY_FORMATS.has(f));
  if (
    !hasObjective &&
    formats.length >= 3 &&
    assessmentType !== 'transfer' &&
    assessmentType !== 'final_mastery'
  ) {
    formats[0] = 'multiple_choice';
  }

  // Hard safeguard: non-programming subjects NEVER receive programming-only formats
  return formats.map((f) =>
    !adapter.isProgrammingDomain && PROGRAMMING_ONLY_FORMATS.has(f)
      ? 'scenario'
      : f
  );
}

/**
 * Validates an AssessmentBlueprint structurally and pedagogically before an assessment begins.
 */
export function validateAssessmentBlueprint(blueprint: AssessmentBlueprint): void {
  if (!VALID_ASSESSMENT_TYPES.has(blueprint.assessmentType)) {
    throw new AssessmentBlueprintError(
      `Unsupported assessment type "${blueprint.assessmentType}".`
    );
  }
  if (!blueprint.learningPathId || !blueprint.userId) {
    throw new AssessmentBlueprintError(
      'Assessment blueprint must specify valid userId and learningPathId.'
    );
  }
  if (blueprint.competencies.length === 0) {
    throw new AssessmentBlueprintError(
      'Assessment blueprint must target at least one persisted competency.'
    );
  }
  if (blueprint.objectives.length === 0) {
    throw new AssessmentBlueprintError(
      'Assessment blueprint must cover at least one curriculum learning objective.'
    );
  }
  if (blueprint.totalItems < 2 || blueprint.totalItems > 12) {
    throw new AssessmentBlueprintError(
      `Assessment blueprint totalItems (${blueprint.totalItems}) must be between 2 and 12.`
    );
  }

  const compWeightSum = blueprint.competencies.reduce(
    (acc, c) => acc + c.weightPercent,
    0
  );
  if (Math.abs(compWeightSum - 100) > 1) {
    throw new AssessmentBlueprintError(
      `Competency coverage weights must sum to 100 (found ${compWeightSum}).`
    );
  }

  const sectionItemsSum = blueprint.sections.reduce(
    (acc, s) => acc + s.itemCount,
    0
  );
  if (sectionItemsSum !== blueprint.totalItems) {
    throw new AssessmentBlueprintError(
      `Section item counts (${sectionItemsSum}) must match totalItems (${blueprint.totalItems}).`
    );
  }

  const sectionWeightSum = blueprint.sections.reduce(
    (acc, s) => acc + s.weightPercent,
    0
  );
  if (Math.abs(sectionWeightSum - 100) > 1) {
    throw new AssessmentBlueprintError(
      `Section weights must sum to 100 (found ${sectionWeightSum}).`
    );
  }

  const diffSum = Object.values(blueprint.difficultyDistribution).reduce(
    (a, b) => a + b,
    0
  );
  if (diffSum !== blueprint.totalItems) {
    throw new AssessmentBlueprintError(
      `Difficulty distribution total (${diffSum}) must equal totalItems (${blueprint.totalItems}).`
    );
  }

  if (blueprint.requiredFormats.length === 0) {
    throw new AssessmentBlueprintError(
      'Assessment blueprint must specify at least one required item format.'
    );
  }

  if (!blueprint.isProgrammingDomain) {
    const illegal = blueprint.requiredFormats.find((f) =>
      PROGRAMMING_ONLY_FORMATS.has(f)
    );
    if (illegal) {
      throw new AssessmentBlueprintError(
        `Non-programming subject "${blueprint.subject}" cannot require programming-only format "${illegal}".`
      );
    }
  }

  if (
    blueprint.scoringRules.passThresholdPercent < 50 ||
    blueprint.scoringRules.passThresholdPercent > 100
  ) {
    throw new AssessmentBlueprintError(
      'Pass threshold must be between 50% and 100%.'
    );
  }

  if (
    blueprint.assessmentType === 'final_mastery' &&
    blueprint.conditions.hintsPermitted
  ) {
    throw new AssessmentBlueprintError(
      'Final mastery assessments cannot permit hints.'
    );
  }
}

/**
 * Deterministically builds and validates an AssessmentBlueprint from authoritative
 * persisted curriculum and Phase 4.0 learner knowledge state.
 */
export function buildAssessmentBlueprint(
  snapshot: WorkspaceSnapshot,
  request: CreateAssessmentBlueprintRequest,
  options?: {
    userId?: string;
    nowIso?: string;
    blueprintId?: string;
  }
): AssessmentBlueprint {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const userId = options?.userId ?? snapshot.user.id;

  if (userId !== snapshot.user.id) {
    throw new AssessmentBlueprintError(
      'Authenticated user does not own the requested workspace snapshot.',
      403,
      'CROSS_TENANT_FORBIDDEN'
    );
  }

  if (!VALID_ASSESSMENT_TYPES.has(request.assessmentType)) {
    throw new AssessmentBlueprintError(
      `Unsupported assessment type "${request.assessmentType}".`
    );
  }

  const learningPath = snapshot.learningPaths.find(
    (p) => p.id === request.learningPathId
  );
  if (!learningPath) {
    throw new AssessmentBlueprintError(
      `Learning path "${request.learningPathId}" not found.`,
      404,
      'LEARNING_PATH_NOT_FOUND'
    );
  }

  const allModules = getAllModules(learningPath);
  const pathCompetencies = snapshot.competencies.filter(
    (c) => c.learningPathId === learningPath.id
  );
  if (pathCompetencies.length === 0) {
    throw new AssessmentBlueprintError(
      `Learning path "${learningPath.title}" has no persisted competencies to assess.`
    );
  }

  let scopedModules: Module[] = allModules;
  let scopedCompetencies: Competency[] = pathCompetencies;
  let scopeSummary = learningPath.title;

  if (request.moduleId) {
    const mod = allModules.find((m) => m.id === request.moduleId);
    if (!mod) {
      throw new AssessmentBlueprintError(
        `Module "${request.moduleId}" does not belong to learning path "${learningPath.title}".`,
        404,
        'MODULE_NOT_FOUND'
      );
    }
    scopedModules = [mod];
    const modComps = pathCompetencies.filter((c) =>
      mod.competencyIds.includes(c.id)
    );
    scopedCompetencies =
      modComps.length > 0 ? modComps : pathCompetencies.slice(0, 2);
    scopeSummary = `${mod.title} (${learningPath.title})`;
  }

  if (request.competencyId) {
    const comp = pathCompetencies.find((c) => c.id === request.competencyId);
    if (!comp) {
      throw new AssessmentBlueprintError(
        `Competency "${request.competencyId}" does not belong to learning path "${learningPath.title}".`,
        404,
        'COMPETENCY_NOT_FOUND'
      );
    }
    scopedCompetencies = [comp];
    const matchingMods = allModules.filter((m) =>
      m.competencyIds.includes(comp.id)
    );
    if (matchingMods.length > 0) {
      scopedModules = matchingMods;
    }
    scopeSummary = `${comp.code}: ${comp.title}`;
  }

  // For retention assessments without an explicit competency, prioritize competencies with aging/stale/lapsed evidence
  const nodeByCompId = new Map<string, PersistedKnowledgeNode>();
  for (const comp of pathCompetencies) {
    nodeByCompId.set(comp.id, resolveNodeForCompetency(snapshot, comp, nowIso));
  }

  if (
    request.assessmentType === 'retention' &&
    !request.competencyId &&
    scopedCompetencies.length > 1
  ) {
    scopedCompetencies = [...scopedCompetencies].sort((a, b) => {
      const na = nodeByCompId.get(a.id)!;
      const nb = nodeByCompId.get(b.id)!;
      const scoreA =
        (na.retentionFailureStreak > 0 ? 100 : 0) +
        (na.freshnessStatus === 'needs_reassessment'
          ? 60
          : na.freshnessStatus === 'stale'
            ? 40
            : 0) -
        na.freshnessScale * 20;
      const scoreB =
        (nb.retentionFailureStreak > 0 ? 100 : 0) +
        (nb.freshnessStatus === 'needs_reassessment'
          ? 60
          : nb.freshnessStatus === 'stale'
            ? 40
            : 0) -
        nb.freshnessScale * 20;
      return scoreB - scoreA;
    });
  }

  // Cap targeted competencies to at most 4 so each gets substantive item coverage
  const targetCompetencies = scopedCompetencies.slice(0, 4);

  // Resolve adapter from learning path subject & title
  const subjectLower = `${learningPath.subject} ${learningPath.title}`.toLowerCase();
  const inferredFormat = /(c#|typescript|javascript|python|go\b|golang|java\b|rust|asp\.net|react|node|sql|algorithm|programming|coding|software|api|backend|frontend)/i.test(
    subjectLower
  )
    ? 'coding_and_debugging'
    : /(architect|system design|distributed|microservice)/i.test(subjectLower)
      ? 'architecture_and_design'
      : /(aws|azure|gcp|kubernetes|docker|devops|cloud|linux|networking|sre)/i.test(
            subjectLower
          )
        ? 'cloud_and_operations'
        : /(math|calculus|algebra|statistics|probability|physics|chemistry|logic|proof)/i.test(
              subjectLower
            )
          ? 'conceptual_and_mathematical'
          : /(writing|communication|design|ux|product|leadership|marketing|storytelling)/i.test(
                subjectLower
              )
            ? 'creative_and_communication'
            : 'applied_case_and_analysis';
  const adapter = defaultSubjectAdapterRegistry.getAdapter(inferredFormat);

  // Extract authentic curriculum learning objectives from scoped modules & lessons
  const objectives: AssessmentBlueprintObjective[] = [];
  const seenObjectiveKeys = new Set<string>();

  for (const comp of targetCompetencies) {
    const compModules = scopedModules.filter((m) =>
      m.competencyIds.includes(comp.id)
    );
    const relevantModules =
      compModules.length > 0 ? compModules : scopedModules.slice(0, 1);

    for (const mod of relevantModules) {
      for (const lesson of mod.lessons) {
        const lessonObjTexts =
          lesson.objectives && lesson.objectives.length > 0
            ? lesson.objectives
                .map((o) => (o.statement || '').trim())
                .filter(Boolean)
            : [(lesson.title || '').trim()].filter(Boolean);
        for (const text of lessonObjTexts) {
          const dedupeKey = `${comp.id}:${text.toLowerCase()}`;
          if (text && !seenObjectiveKeys.has(dedupeKey)) {
            seenObjectiveKeys.add(dedupeKey);
            objectives.push({
              id: `obj-${comp.id}-${lesson.id}-${objectives.length + 1}`,
              competencyId: comp.id,
              competencyCode: comp.code,
              moduleId: mod.id,
              moduleTitle: mod.title,
              lessonId: lesson.id,
              text,
              requiredCoverageCount: 1,
            });
          }
        }
      }
    }

    // Ensure every targeted competency has at least one objective even if lessons lack explicit goals
    if (!objectives.some((o) => o.competencyId === comp.id)) {
      const fallbackMod = relevantModules[0] ?? allModules[0];
      objectives.push({
        id: `obj-${comp.id}-core`,
        competencyId: comp.id,
        competencyCode: comp.code,
        moduleId: fallbackMod?.id ?? 'mod-core',
        moduleTitle: fallbackMod?.title ?? learningPath.title,
        text: comp.description || `Demonstrate applied mastery of ${comp.title}.`,
        requiredCoverageCount: 1,
      });
    }
  }

  // Evaluate module-based prerequisites across targeted competencies
  const prerequisiteMap = new Map<string, AssessmentBlueprintPrerequisite>();
  const unmetPrereqIdsByComp = new Map<string, string[]>();
  const modulesById = new Map(allModules.map((m) => [m.id, m]));
  const ownedPathCompIds = new Set(pathCompetencies.map((c) => c.id));

  for (const comp of targetCompetencies) {
    const prereqIds = new Set<string>();
    const hostingModules = allModules.filter((m) =>
      m.competencyIds.includes(comp.id)
    );
    for (const hMod of hostingModules) {
      for (const pModId of hMod.prerequisiteModuleIds ?? []) {
        const pMod = modulesById.get(pModId);
        if (!pMod) continue;
        for (const pid of pMod.competencyIds) {
          if (pid !== comp.id && ownedPathCompIds.has(pid)) {
            prereqIds.add(pid);
          }
        }
      }
      const idxInMod = hMod.competencyIds.indexOf(comp.id);
      if (idxInMod > 0) {
        for (const pid of hMod.competencyIds.slice(0, idxInMod)) {
          if (ownedPathCompIds.has(pid)) prereqIds.add(pid);
        }
      }
    }

    const prereqIdList = [...prereqIds];
    const prereqs = prereqIdList.map((pid) => ({
      competencyId: pid,
      minProficiency: adapter.prerequisitePolicy.minPrerequisiteProficiency,
      minConfidence: adapter.prerequisitePolicy.minPrerequisiteConfidence,
    }));
    const health = evaluatePrerequisiteHealth(
      prereqs,
      nodeByCompId,
      adapter.prerequisitePolicy
    );
    unmetPrereqIdsByComp.set(
      comp.id,
      health.unhealthyPrerequisites.map((u) => u.competencyId)
    );
    for (const pid of prereqIdList) {
      const pComp = pathCompetencies.find((c) => c.id === pid);
      if (!pComp) continue;
      const unhealthy = health.unhealthyPrerequisites.find(
        (u) => u.competencyId === pid
      );
      if (!prerequisiteMap.has(pid)) {
        prerequisiteMap.set(pid, {
          competencyId: pComp.id,
          code: pComp.code,
          title: pComp.title,
          healthy: !unhealthy,
          reason: unhealthy
            ? unhealthy.reason
            : 'Prerequisite evidence is healthy.',
        });
      }
    }
  }

  const totalItems = defaultItemCountForType(
    request.assessmentType,
    targetCompetencies.length,
    request.targetItemCount
  );

  // Compute competency weights based on objective breadth + learner risk (weakness/staleness/misconceptions)
  const rawCompWeights = targetCompetencies.map((comp) => {
    const node = nodeByCompId.get(comp.id)!;
    const objCount = objectives.filter((o) => o.competencyId === comp.id).length;
    const activeMis = (snapshot.misconceptions ?? []).filter(
      (m) => m.competencyId === comp.id && isMisconceptionActive(m)
    ).length;
    let weight = 10 + objCount * 3;
    if (request.assessmentType === 'retention' && node.freshnessStatus !== 'fresh') {
      weight += 8;
    }
    if (activeMis > 0) weight += 4;
    if (node.confidenceScore < 65) weight += 3;
    return weight;
  });
  const compWeights = distributeIntegerWeights(rawCompWeights, 100);

  // Allocate item counts per competency (every targeted competency gets >= 1 item when totalItems >= targetCompetencies.length)
  const compItemCounts: number[] = targetCompetencies.map(() =>
    totalItems >= targetCompetencies.length ? 1 : 0
  );
  let remainingItems = totalItems - compItemCounts.reduce((a, b) => a + b, 0);
  const weightOrder = compWeights
    .map((w, idx) => ({ idx, w }))
    .sort((a, b) => b.w - a.w);
  let cursor = 0;
  while (remainingItems > 0) {
    compItemCounts[weightOrder[cursor % weightOrder.length].idx] += 1;
    remainingItems -= 1;
    cursor += 1;
  }

  const competencyTargets: AssessmentBlueprintCompetencyTarget[] =
    targetCompetencies.map((comp, idx) => {
      const node = nodeByCompId.get(comp.id)!;
      const activeMisCount = (snapshot.misconceptions ?? []).filter(
        (m) => m.competencyId === comp.id && isMisconceptionActive(m)
      ).length;
      return {
        competencyId: comp.id,
        code: comp.code,
        title: comp.title,
        weightPercent: compWeights[idx],
        targetItemCount: compItemCounts[idx],
        currentProficiency: node.proficiency,
        currentEvidenceMaturity: node.evidenceMaturity,
        currentConfidence: node.confidenceScore,
        freshnessStatus: node.freshnessStatus,
        transferStatus: node.transferStatus,
        activeMisconceptionCount: activeMisCount,
        unmetPrerequisiteIds: unmetPrereqIdsByComp.get(comp.id) ?? [],
      };
    });

  // Select formats respecting subject adapter and assessment type
  const plannedFormats = selectFormatPoolForAssessment({
    subject: learningPath.subject,
    adapter,
    assessmentType: request.assessmentType,
    totalItems,
  });
  const requiredFormats = [...new Set(plannedFormats)];

  // Build difficulty distribution calibrated to assessment type and learner baseline
  // while preserving comparability (never putting 100% of items at one extreme on multi-item assessments)
  const avgConfidence =
    competencyTargets.reduce((sum, c) => sum + c.currentConfidence, 0) /
    Math.max(1, competencyTargets.length);
  const difficultyDistribution = createEmptyDifficultyDistribution();

  for (let i = 0; i < totalItems; i++) {
    let tierIdx: number;
    if (request.assessmentType === 'diagnostic') {
      // Spread across Beginner -> Developing -> Intermediate -> Advanced for genuine diagnostic calibration
      const pattern = [0, 1, 2, 1, 2, 3];
      tierIdx = pattern[i % pattern.length];
    } else if (request.assessmentType === 'final_mastery') {
      const pattern = [2, 3, 3, 2, 3, 4];
      tierIdx = pattern[i % pattern.length];
    } else if (request.assessmentType === 'transfer') {
      const pattern = [2, 3, 3, 2];
      tierIdx = pattern[i % pattern.length];
    } else {
      const baseIdx =
        avgConfidence >= 80 ? 3 : avgConfidence >= 55 ? 2 : avgConfidence >= 30 ? 1 : 0;
      const offset = i === 0 ? Math.max(-1, -baseIdx) : i === totalItems - 1 ? 1 : 0;
      tierIdx = Math.max(
        0,
        Math.min(PRACTICE_DIFFICULTY_SCALE.length - 1, baseIdx + offset)
      );
    }
    const diff = indexToDifficulty(tierIdx);
    difficultyDistribution[diff] += 1;
  }

  // Build coherent sections (1-2 sections depending on item count)
  const sections: AssessmentBlueprintSection[] = [];
  if (totalItems <= 3) {
    sections.push({
      id: 'sec-1',
      title:
        request.assessmentType === 'transfer'
          ? 'Novel-Context Transfer Tasks'
          : request.assessmentType === 'retention'
            ? 'Recall & Applied Verification'
            : 'Core Conceptual & Applied Verification',
      objectiveFocus: objectives
        .slice(0, 3)
        .map((o) => o.text)
        .join(' · '),
      itemCount: totalItems,
      formats: requiredFormats,
      targetCompetencyIds: targetCompetencies.map((c) => c.id),
      weightPercent: 100,
    });
  } else {
    const sec1Count = Math.floor(totalItems / 2);
    const sec2Count = totalItems - sec1Count;
    const sec1Formats = [...new Set(plannedFormats.slice(0, sec1Count))];
    const sec2Formats = [...new Set(plannedFormats.slice(sec1Count))];
    const secWeights = distributeIntegerWeights([sec1Count, sec2Count * 1.15], 100);
    sections.push(
      {
        id: 'sec-1',
        title:
          request.assessmentType === 'diagnostic'
            ? 'Section 1: Foundational & Conceptual Check'
            : 'Section 1: Core Concepts & Diagnostics',
        objectiveFocus: objectives
          .slice(0, Math.ceil(objectives.length / 2))
          .map((o) => o.text)
          .join(' · '),
        itemCount: sec1Count,
        formats: sec1Formats,
        targetCompetencyIds: targetCompetencies.map((c) => c.id),
        weightPercent: secWeights[0],
      },
      {
        id: 'sec-2',
        title:
          request.assessmentType === 'final_mastery'
            ? 'Section 2: Independent Applied & Transfer Demonstration'
            : 'Section 2: Applied Problem Solving & Reasoning',
        objectiveFocus: objectives
          .slice(Math.floor(objectives.length / 2))
          .map((o) => o.text)
          .join(' · '),
        itemCount: sec2Count,
        formats: sec2Formats,
        targetCompetencyIds: targetCompetencies.map((c) => c.id),
        weightPercent: secWeights[1],
      }
    );
  }

  const { scoringRules, conditions, estimatedMinutes } =
    buildScoringRulesAndConditions({
      assessmentType: request.assessmentType,
      requestedTimeLimitMinutes: request.timeLimitMinutes,
      requestedHintsPermitted: request.hintsPermitted,
      requestedReferencePermitted: request.referenceMaterialsPermitted,
      totalItems,
    });

  const { titlePrefix, purpose, instructions } = buildPurposeAndInstructions({
    assessmentType: request.assessmentType,
    scopeSummary,
    conditions,
    scoringRules,
  });

  const blueprint: AssessmentBlueprint = {
    id:
      options?.blueprintId ??
      `abp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    userId,
    learningPathId: learningPath.id,
    ...(request.moduleId ? { moduleId: request.moduleId } : {}),
    ...(request.competencyId ? { competencyId: request.competencyId } : {}),
    subject: learningPath.subject,
    instructionalFormat: adapter.format,
    isProgrammingDomain: adapter.isProgrammingDomain,
    assessmentType: request.assessmentType,
    title: `${titlePrefix}: ${scopeSummary}`,
    purpose,
    scopeSummary,
    instructions,
    sections,
    competencies: competencyTargets,
    objectives,
    prerequisites: [...prerequisiteMap.values()],
    requiredFormats,
    difficultyDistribution,
    totalItems,
    estimatedMinutes,
    scoringRules,
    conditions,
    createdAt: nowIso,
    validatedAt: nowIso,
  };

  validateAssessmentBlueprint(blueprint);
  return blueprint;
}

/**
 * Deterministically plans every item slot in an assessment session from a validated
 * blueprint plus persisted learner history (misconceptions, prior assessment results,
 * practice history, and encountered fingerprints).
 *
 * Guarantees:
 * - Covers distinct objectives and competencies per blueprint weights.
 * - Preserves difficulty distribution and comparability (does not let a single prior score
 *   collapse the whole assessment to one tier).
 * - Respects non-programming subject format safeguards.
 */
export function planAdaptiveAssessmentItems(params: {
  blueprint: AssessmentBlueprint;
  snapshot: WorkspaceSnapshot;
  priorAssessmentSessions?: AdaptiveAssessmentSession[];
  priorPracticeSessions?: PracticeSession[];
}): {
  slots: AssessmentItemSlotPlan[];
  avoidedFingerprints: string[];
  recentPrompts: string[];
} {
  const { blueprint, snapshot } = params;
  validateAssessmentBlueprint(blueprint);

  const adapter = defaultSubjectAdapterRegistry.getAdapter(
    blueprint.instructionalFormat
  );

  // Collect recently encountered fingerprints & prompts to prevent repetition
  const avoidedFingerprints = new Set<string>();
  const recentPrompts: string[] = [];

  for (const ps of params.priorPracticeSessions ?? []) {
    if (ps.learningPathId !== blueprint.learningPathId) continue;
    for (const fp of ps.recentFingerprints ?? []) avoidedFingerprints.add(fp);
    if (ps.currentExercise?.prompt) recentPrompts.push(ps.currentExercise.prompt);
    for (const att of ps.attempts.slice(-4)) {
      if (att.patternFingerprint) avoidedFingerprints.add(att.patternFingerprint);
      if (att.promptSummary) recentPrompts.push(att.promptSummary);
    }
  }

  for (const prevAssess of params.priorAssessmentSessions ?? []) {
    if (prevAssess.learningPathId !== blueprint.learningPathId) continue;
    for (const item of prevAssess.items) {
      if (item.patternFingerprint) avoidedFingerprints.add(item.patternFingerprint);
      if (item.prompt) recentPrompts.push(item.prompt);
    }
  }

  // Expand difficulty slots in ascending order (preserving exact blueprint distribution)
  const difficultyQueue: PracticeDifficulty[] = [];
  for (const diff of PRACTICE_DIFFICULTY_SCALE) {
    const count = blueprint.difficultyDistribution[diff] ?? 0;
    for (let i = 0; i < count; i++) {
      difficultyQueue.push(diff);
    }
  }

  // Expand competency slots proportionally per targetItemCount (round-robin so objectives interleave)
  const compPool: AssessmentBlueprintCompetencyTarget[] = [];
  const remainingByComp = blueprint.competencies.map((c) => ({
    comp: c,
    left: c.targetItemCount,
  }));
  while (compPool.length < blueprint.totalItems) {
    let added = false;
    for (const entry of remainingByComp) {
      if (entry.left > 0 && compPool.length < blueprint.totalItems) {
        compPool.push(entry.comp);
        entry.left -= 1;
        added = true;
      }
    }
    if (!added) break;
  }

  // Expand section assignments
  const sectionPool: AssessmentBlueprintSection[] = [];
  for (const sec of blueprint.sections) {
    for (let i = 0; i < sec.itemCount; i++) {
      sectionPool.push(sec);
    }
  }

  // Pick distinct objectives per competency without repeating until all objectives for that competency are covered
  const objectiveCursorByComp = new Map<string, number>();
  const usedFormats: PracticeExerciseFormat[] = [];

  // Calculate raw slot weights so item weights honor blueprint competency & difficulty weights
  const rawSlotWeights: number[] = [];
  const prelimSlots: Omit<AssessmentItemSlotPlan, 'weight'>[] = [];

  for (let i = 0; i < blueprint.totalItems; i++) {
    const comp = compPool[i] ?? blueprint.competencies[0];
    const sec = sectionPool[i] ?? blueprint.sections[0];
    const difficulty = difficultyQueue[i] ?? 'Intermediate';

    const compObjectives = blueprint.objectives.filter(
      (o) => o.competencyId === comp.competencyId
    );
    const objIdx = objectiveCursorByComp.get(comp.competencyId) ?? 0;
    const objective =
      compObjectives[objIdx % Math.max(1, compObjectives.length)] ??
      blueprint.objectives[i % blueprint.objectives.length];
    objectiveCursorByComp.set(comp.competencyId, objIdx + 1);

    const activeMisconceptions: PersistedMisconceptionRecord[] = (
      snapshot.misconceptions ?? []
    ).filter(
      (m) => m.competencyId === comp.competencyId && isMisconceptionActive(m)
    );

    // Choose format from section's allowed formats with rotation & non-programming guard
    let format: PracticeExerciseFormat;
    const sectionFormats = sec.formats.filter(
      (f) => blueprint.isProgrammingDomain || !PROGRAMMING_ONLY_FORMATS.has(f)
    );
    const unusedInSection = sectionFormats.find(
      (f) => !usedFormats.includes(f)
    );
    if (unusedInSection) {
      format = unusedInSection;
    } else {
      const modeHint =
        blueprint.assessmentType === 'transfer'
          ? 'transfer'
          : blueprint.assessmentType === 'retention'
            ? 'retention'
            : activeMisconceptions.length > 0 && i > 0
              ? 'misconception_targeted'
              : blueprint.assessmentType === 'diagnostic' && i === 0
                ? 'foundational'
                : 'application';
      format = selectExerciseFormatForContext({
        subject: blueprint.subject,
        adapter,
        mode: modeHint,
        difficulty,
        recentFormats: [...usedFormats].reverse(),
      }).format;
    }

    if (!blueprint.isProgrammingDomain && PROGRAMMING_ONLY_FORMATS.has(format)) {
      format = 'scenario';
    }
    usedFormats.push(format);

    const requiresTransferNovelty =
      blueprint.assessmentType === 'transfer' ||
      (blueprint.assessmentType === 'final_mastery' &&
        i === blueprint.totalItems - 1);

    const rationaleParts: string[] = [
      `Covers objective "${objective.text}" for ${comp.code}.`,
    ];
    if (requiresTransferNovelty) {
      rationaleParts.push(
        'Requires a novel application context distinct from lesson examples to test transfer.'
      );
    }
    if (activeMisconceptions.length > 0) {
      rationaleParts.push(
        `Probes open misconception "${activeMisconceptions[0].label}".`
      );
    }
    if (comp.freshnessStatus !== 'fresh') {
      rationaleParts.push(
        `Verifies aging evidence (${comp.freshnessStatus.replace(/_/g, ' ')}).`
      );
    }

    // Weight rich items slightly higher than objective items, scaled by blueprint competency weight
    const richMultiplier = OBJECTIVE_ONLY_FORMATS.has(format) ? 0.85 : 1.2;
    const diffMultiplier = 1 + difficultyToIndex(difficulty) * 0.08;
    const compItemShare =
      comp.weightPercent / Math.max(1, comp.targetItemCount);
    rawSlotWeights.push(compItemShare * richMultiplier * diffMultiplier);

    prelimSlots.push({
      index: i,
      sectionId: sec.id,
      sectionTitle: sec.title,
      competencyId: comp.competencyId,
      competencyCode: comp.code,
      competencyTitle: comp.title,
      objectiveId: objective.id,
      objectiveText: objective.text,
      moduleId: objective.moduleId,
      ...(objective.lessonId ? { lessonId: objective.lessonId } : {}),
      format,
      difficulty,
      requiresTransferNovelty,
      targetMisconceptionLabels: activeMisconceptions
        .slice(0, 2)
        .map((m) => m.label),
      selectionRationale: rationaleParts.join(' '),
    });
  }

  // Ensure at least one rich format exists when scoringRules.requireRichEvidenceForPass is true
  if (
    blueprint.scoringRules.requireRichEvidenceForPass &&
    prelimSlots.every((s) => OBJECTIVE_ONLY_FORMATS.has(s.format)) &&
    prelimSlots.length > 0
  ) {
    prelimSlots[prelimSlots.length - 1].format = blueprint.isProgrammingDomain
      ? 'debugging'
      : 'scenario';
  }

  const normalizedWeights = distributeIntegerWeights(rawSlotWeights, 100);
  const slots: AssessmentItemSlotPlan[] = prelimSlots.map((slot, idx) => ({
    ...slot,
    weight: normalizedWeights[idx],
  }));

  return {
    slots,
    avoidedFingerprints: [...avoidedFingerprints].slice(0, 40),
    recentPrompts: recentPrompts.slice(0, 12),
  };
}
