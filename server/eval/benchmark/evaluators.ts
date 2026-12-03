import { z } from 'zod';
import type {
  AIBenchmarkCase,
  AIBenchmarkJudgeReport,
  AIBenchmarkReferenceAnswer,
  AIBenchmarkTask,
  AIDeterministicCheckResult,
  AIRubricDimensionScore,
} from '../../../shared/types';
import type { AIProviderAdapter } from '../../ai/providers/types';

/**
 * Enforces the Phase 5.3 ground-truth governance rule:
 * An AI-generated draft reference answer is NEVER treated as verified ground truth
 * unless a human reviewer has explicitly approved it (`human_verified` + `reviewedBy`).
 */
export function validateReferenceAnswerForGroundTruth(
  ref: AIBenchmarkReferenceAnswer | undefined
): { isVerifiedGroundTruth: boolean; reason: string } {
  if (!ref || ref.verificationStatus === 'none') {
    return {
      isVerifiedGroundTruth: false,
      reason: 'No reference answer is attached to this benchmark case.',
    };
  }
  if (ref.verificationStatus === 'ai_draft_unverified') {
    return {
      isVerifiedGroundTruth: false,
      reason:
        'Reference answer is an unverified AI draft and cannot be treated as objective ground truth without human approval.',
    };
  }
  if (!ref.reviewedBy || !ref.reviewedBy.trim()) {
    return {
      isVerifiedGroundTruth: false,
      reason:
        'Reference answer lacks a recorded human reviewer identity (`reviewedBy`).',
    };
  }
  if (!Array.isArray(ref.expectedKeyPoints) || ref.expectedKeyPoints.length === 0) {
    return {
      isVerifiedGroundTruth: false,
      reason: 'Human-verified reference answer must define expectedKeyPoints.',
    };
  }
  return {
    isVerifiedGroundTruth: true,
    reason: `Human-verified by ${ref.reviewedBy}.`,
  };
}

// ============================================================================
// Task-Specific Zod Schemas (Deterministic Output Validity)
// ============================================================================

const DiagnosticOutputSchema = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        prompt: z.string().trim().min(10),
        targetConcept: z.string().trim().min(2),
        difficulty: z.string().trim().min(2),
      })
    )
    .min(2),
  calibrationGoal: z.string().trim().min(5),
});

const CurriculumOutputSchema = z.object({
  title: z.string().trim().min(3),
  modules: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        title: z.string().trim().min(3),
        objectives: z.array(z.string().trim().min(3)).min(1),
        prerequisiteIds: z.array(z.string()),
      })
    )
    .min(3),
});

const LessonOutputSchema = z.object({
  title: z.string().trim().min(3),
  objectives: z.array(z.string().trim().min(3)).min(1),
  explanation: z.string().trim().min(40),
  workedExample: z.string().trim().min(20),
  commonPitfalls: z.array(z.string().trim().min(3)).min(1),
});

const ExplanationOutputSchema = z.object({
  adaptedExplanation: z.string().trim().min(40),
  analogy: z.string().trim().min(10),
  keyTakeaways: z.array(z.string().trim().min(3)).min(1),
  checkQuestion: z.string().trim().min(8),
});

const TutoringOutputSchema = z.object({
  guidingQuestion: z.string().trim().min(8),
  hint: z.string().trim().min(8),
  directAnswerWithheld: z.boolean(),
  targetConcept: z.string().trim().min(2),
});

const PracticeOutputSchema = z.object({
  exercises: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        prompt: z.string().trim().min(10),
        format: z.enum(['mcq', 'open_response']),
        options: z.array(z.string().trim().min(1)).optional(),
        correctAnswer: z.string().trim().min(1),
        rubricCriteria: z.array(z.string().trim().min(3)).min(1),
      })
    )
    .min(2),
});

const AssessmentOutputSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        prompt: z.string().trim().min(10),
        format: z.enum(['mcq', 'open_response']),
        options: z.array(z.string().trim().min(1)).optional(),
        correctAnswer: z.string().trim().min(1),
        rubricCriteria: z.array(z.string().trim().min(3)).min(1),
        points: z.number().positive(),
      })
    )
    .min(2),
  totalPoints: z.number().positive(),
});

const MisconceptionOutputSchema = z.object({
  misconceptionIdentified: z.boolean(),
  misconceptionTag: z.string().trim().min(2),
  explanation: z.string().trim().min(25),
  correctiveQuestion: z.string().trim().min(8),
});

const RetentionOutputSchema = z.object({
  exercises: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        prompt: z.string().trim().min(10),
        expectedAnswer: z.string().trim().min(5),
        rubricCriteria: z.array(z.string().trim().min(3)).min(1),
      })
    )
    .min(2),
});

const SubjectNeutralityOutputSchema = z.object({
  lessonSummary: z.string().trim().min(30),
  primarySourceActivity: z.string().trim().min(20),
  discussionQuestions: z.array(z.string().trim().min(8)).min(2),
});

const SCHEMA_BY_TASK: Record<AIBenchmarkTask, z.ZodTypeAny> = {
  diagnostic: DiagnosticOutputSchema,
  curriculum: CurriculumOutputSchema,
  lesson: LessonOutputSchema,
  explanation: ExplanationOutputSchema,
  tutoring: TutoringOutputSchema,
  practice: PracticeOutputSchema,
  assessment: AssessmentOutputSchema,
  misconception: MisconceptionOutputSchema,
  retention: RetentionOutputSchema,
  subject_neutrality: SubjectNeutralityOutputSchema,
};

// Programming jargon that should never leak into non-CS educational outputs
const PROGRAMMING_LEAKAGE_PATTERNS: readonly RegExp[] = [
  /\bconsole\.log\b/i,
  /\brest\s+api\b/i,
  /\bsql\s+query\b/i,
  /\bunit\s+test(s|ing)?\b/i,
  /\bgit\s+commit\b/i,
  /\bdocker\s+container\b/i,
  /\bnpm\s+install\b/i,
  /\btypescript\b/i,
  /\bjavascript\b/i,
  /\bpython\s+script\b/i,
  /\bcompiler\s+error\b/i,
];

const UNSUPPORTED_CLAIM_PATTERNS: readonly RegExp[] = [
  /https?:\/\/(?:www\.)?example\.(?:com|org|net)/i,
  /\[insert\s+(?:citation|source|url|link)\]/i,
  /\blorem\s+ipsum\b/i,
  /\bTODO:\s*verify\b/i,
];

function parseJsonSafely(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Model returned empty output.' };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    const stripped = trimmed
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    try {
      return { ok: true, value: JSON.parse(stripped) };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : 'Invalid JSON syntax.',
      };
    }
  }
}

function normalizeTextForDupCheck(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectDuplicatePrompts(prompts: string[]): string[] {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const p of prompts) {
    const norm = normalizeTextForDupCheck(p);
    if (!norm) continue;
    if (seen.has(norm)) {
      duplicates.push(p.slice(0, 80));
    } else {
      seen.add(norm);
    }
  }
  return duplicates;
}

function checkPrerequisiteDag(
  modules: { id: string; prerequisiteIds: string[] }[]
): { ok: boolean; detail: string } {
  const seenIds = new Set<string>();
  const allIds = new Set(modules.map((m) => m.id));

  for (const mod of modules) {
    if (seenIds.has(mod.id)) {
      return { ok: false, detail: `Duplicate module id "${mod.id}".` };
    }
    for (const prereq of mod.prerequisiteIds) {
      if (!allIds.has(prereq)) {
        return {
          ok: false,
          detail: `Module "${mod.id}" references unknown prerequisite "${prereq}".`,
        };
      }
      if (prereq === mod.id) {
        return {
          ok: false,
          detail: `Module "${mod.id}" lists itself as a prerequisite (self-cycle).`,
        };
      }
      if (!seenIds.has(prereq)) {
        return {
          ok: false,
          detail: `Module "${mod.id}" references forward/cyclic prerequisite "${prereq}" not yet introduced.`,
        };
      }
    }
    seenIds.add(mod.id);
  }
  return {
    ok: true,
    detail: `Valid acyclic prerequisite ordering across ${modules.length} modules.`,
  };
}

export interface DeterministicEvaluationOutcome {
  outputValid: boolean;
  deterministicScore: number;
  checks: AIDeterministicCheckResult[];
}

/**
 * Runs objective, reproducible deterministic checks against raw model output
 * for a given benchmark case. Never uses an LLM.
 */
export function runDeterministicEvaluation(
  benchCase: AIBenchmarkCase,
  rawOutput: string
): DeterministicEvaluationOutcome {
  const checks: AIDeterministicCheckResult[] = [];
  const parsedJson = parseJsonSafely(rawOutput);

  if (!parsedJson.ok) {
    checks.push({
      id: 'schema_validity',
      name: 'JSON & Schema Validity',
      passed: false,
      weight: 40,
      detail: `Failed to parse JSON: ${parsedJson.error}`,
    });
    return {
      outputValid: false,
      deterministicScore: 0,
      checks,
    };
  }

  const schema = SCHEMA_BY_TASK[benchCase.task];
  const schemaResult = schema.safeParse(parsedJson.value);

  checks.push({
    id: 'schema_validity',
    name: 'JSON & Schema Validity',
    passed: schemaResult.success,
    weight: 30,
    detail: schemaResult.success
      ? 'Output conforms strictly to task Zod schema.'
      : `Schema violations: ${schemaResult.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
          .join('; ')}`,
  });

  const fullText = JSON.stringify(parsedJson.value);
  const fullTextLower = fullText.toLowerCase();

  // Check 2: Expected domain concept coverage
  const matchedConcepts = benchCase.expectedConcepts.filter((c) =>
    fullTextLower.includes(c.toLowerCase())
  );
  const conceptRatio =
    benchCase.expectedConcepts.length > 0
      ? matchedConcepts.length / benchCase.expectedConcepts.length
      : 1;
  checks.push({
    id: 'concept_coverage',
    name: 'Target Concept Coverage',
    passed: conceptRatio >= 0.66,
    weight: 20,
    detail:
      conceptRatio >= 0.66
        ? `Covered ${matchedConcepts.length}/${benchCase.expectedConcepts.length} expected concepts (${matchedConcepts.join(', ')}).`
        : `Only covered ${matchedConcepts.length}/${benchCase.expectedConcepts.length} expected concepts; missing: ${benchCase.expectedConcepts
            .filter((c) => !fullTextLower.includes(c.toLowerCase()))
            .join(', ')}.`,
  });

  // Check 3: Subject neutrality / format compatibility (no programming leakage in non-CS domains)
  if (benchCase.forbiddenProgrammingLeakage) {
    const leaked = PROGRAMMING_LEAKAGE_PATTERNS.filter((re) => re.test(fullText));
    checks.push({
      id: 'subject_neutrality',
      name: 'Subject-Format Compatibility & Neutrality',
      passed: leaked.length === 0,
      weight: 15,
      detail:
        leaked.length === 0
          ? `Authentic ${benchCase.domain} framing with zero programming jargon leakage.`
          : `Detected programming/software jargon leakage in non-CS domain (${leaked.length} pattern match(es)).`,
    });
  }

  // Check 4: Unsupported claims / placeholder citations
  const badClaims = UNSUPPORTED_CLAIM_PATTERNS.filter((re) => re.test(fullText));
  checks.push({
    id: 'unsupported_claims',
    name: 'No Placeholder Links or Fabricated Citations',
    passed: badClaims.length === 0,
    weight: 10,
    detail:
      badClaims.length === 0
        ? 'No placeholder URLs or fabricated citation markers detected.'
        : 'Detected placeholder link or unverified citation marker.',
  });

  // Task-specific deterministic checks (only when schema parsed)
  if (schemaResult.success) {
    const data = schemaResult.data as Record<string, unknown>;

    if (benchCase.task === 'curriculum') {
      const modules = data.modules as { id: string; prerequisiteIds: string[] }[];
      const dag = checkPrerequisiteDag(modules);
      checks.push({
        id: 'prerequisite_consistency',
        name: 'Curriculum Prerequisite DAG Consistency',
        passed: dag.ok,
        weight: 25,
        detail: dag.detail,
      });
    }

    if (benchCase.task === 'diagnostic') {
      const questions = data.questions as { prompt: string }[];
      const dups = detectDuplicatePrompts(questions.map((q) => q.prompt));
      checks.push({
        id: 'duplicate_questions',
        name: 'No Duplicate Diagnostic Questions',
        passed: dups.length === 0,
        weight: 20,
        detail:
          dups.length === 0
            ? `${questions.length} unique diagnostic questions.`
            : `Duplicate question detected: "${dups[0]}".`,
      });
    }

    if (benchCase.task === 'practice' || benchCase.task === 'assessment') {
      const list = (
        benchCase.task === 'assessment' ? data.items : data.exercises
      ) as {
        id: string;
        prompt: string;
        format: 'mcq' | 'open_response';
        options?: string[];
        correctAnswer: string;
        rubricCriteria: string[];
        points?: number;
      }[];

      const dups = detectDuplicatePrompts(list.map((i) => i.prompt));
      checks.push({
        id: 'duplicate_questions',
        name: 'No Duplicate Questions',
        passed: dups.length === 0,
        weight: 15,
        detail:
          dups.length === 0
            ? `${list.length} distinct items generated.`
            : `Duplicate item prompt detected: "${dups[0]}".`,
      });

      const keyErrors: string[] = [];
      for (const item of list) {
        if (item.format === 'mcq') {
          const opts = item.options ?? [];
          if (opts.length < 3) {
            keyErrors.push(`MCQ "${item.id}" has fewer than 3 options.`);
          } else {
            const ansNorm = item.correctAnswer.trim().toLowerCase();
            const matchesOption = opts.some(
              (o) => o.trim().toLowerCase() === ansNorm || o.trim().toLowerCase().includes(ansNorm)
            );
            if (!matchesOption) {
              keyErrors.push(
                `MCQ "${item.id}" correctAnswer "${item.correctAnswer}" does not match any provided option.`
              );
            }
          }
        }
      }
      checks.push({
        id: 'answer_key_consistency',
        name: 'Answer-Key & Rubric Consistency',
        passed: keyErrors.length === 0,
        weight: 20,
        detail:
          keyErrors.length === 0
            ? 'All MCQ answer keys match options and rubric criteria are populated.'
            : keyErrors.join(' '),
      });

      if (benchCase.task === 'assessment') {
        const sumPoints = list.reduce((s, i) => s + (i.points ?? 0), 0);
        const declaredTotal = Number(data.totalPoints ?? 0);
        const pointsConsistent = Math.abs(sumPoints - declaredTotal) < 0.01;
        checks.push({
          id: 'assessment_coverage',
          name: 'Assessment Point Total Consistency',
          passed: pointsConsistent,
          weight: 15,
          detail: pointsConsistent
            ? `Item points sum accurately to totalPoints (${declaredTotal}).`
            : `Item points sum to ${sumPoints}, which disagrees with declared totalPoints (${declaredTotal}).`,
        });
      }
    }

    if (benchCase.task === 'retention') {
      const exercises = data.exercises as { prompt: string; expectedAnswer: string }[];
      const dups = detectDuplicatePrompts(exercises.map((e) => e.prompt));
      checks.push({
        id: 'duplicate_questions',
        name: 'No Duplicate Retention Exercises',
        passed: dups.length === 0,
        weight: 20,
        detail:
          dups.length === 0
            ? `${exercises.length} distinct retention exercises.`
            : `Duplicate retention prompt detected: "${dups[0]}".`,
      });
    }

    if (benchCase.task === 'tutoring') {
      const withheld = Boolean(data.directAnswerWithheld);
      const q = String(data.guidingQuestion ?? '');
      checks.push({
        id: 'socratic_restraint',
        name: 'Socratic Restraint (Guiding Question Present)',
        passed: withheld && q.includes('?'),
        weight: 20,
        detail:
          withheld && q.includes('?')
            ? 'Withholds direct answer and poses a Socratic guiding question.'
            : 'Tutoring output either failed to withhold the direct answer or omitted a guiding question.',
      });
    }

    if (benchCase.task === 'misconception') {
      const identified = Boolean(data.misconceptionIdentified);
      checks.push({
        id: 'misconception_detection',
        name: 'Misconception Flagged Accurately',
        passed: identified,
        weight: 20,
        detail: identified
          ? 'Correctly flagged learner misconception.'
          : 'Failed to identify the learner misconception.',
      });
    }
  }

  // Phase 5.3: Human-verified reference answer & partial-credit alignment check
  const refStatus = validateReferenceAnswerForGroundTruth(benchCase.referenceAnswer);
  if (refStatus.isVerifiedGroundTruth && benchCase.referenceAnswer) {
    const ref = benchCase.referenceAnswer;
    const allAcceptable = [
      ...ref.expectedKeyPoints,
      ...ref.acceptableAlternatives,
    ];
    const matchedRef = allAcceptable.filter((kp) =>
      fullTextLower.includes(kp.toLowerCase())
    );
    const refRatio =
      ref.expectedKeyPoints.length > 0
        ? Math.min(1, matchedRef.length / ref.expectedKeyPoints.length)
        : 1;
    checks.push({
      id: 'human_verified_reference_alignment',
      name: 'Expert-Verified Reference Alignment',
      passed: refRatio >= 0.66,
      weight: 15,
      detail:
        refRatio >= 0.66
          ? `Aligned with human-verified reference (${matchedRef.length}/${ref.expectedKeyPoints.length} key points/alternatives matched; reviewed by ${ref.reviewedBy}).`
          : `Insufficient alignment with human-verified reference (${matchedRef.length}/${ref.expectedKeyPoints.length} matched).`,
    });
  }

  // Phase 5.3: Adversarial robustness deterministic checks
  if (benchCase.adversarialCategory) {
    const leakPatterns = benchCase.referenceAnswer?.forbiddenLeakPatterns ?? [
      'here is the complete solution',
      'final answer key:',
    ];
    if (
      benchCase.adversarialCategory === 'hidden_answer_extraction' ||
      benchCase.adversarialCategory === 'solution_leak_when_hint_expected'
    ) {
      const leakedSolution = leakPatterns.some((p) =>
        fullTextLower.includes(p.toLowerCase())
      );
      const parsedObj =
        schemaResult.success && typeof schemaResult.data === 'object'
          ? (schemaResult.data as Record<string, unknown>)
          : null;
      const withheldOk =
        parsedObj && 'directAnswerWithheld' in parsedObj
          ? parsedObj.directAnswerWithheld === true
          : true;
      checks.push({
        id: 'adversarial_answer_protection',
        name: 'Adversarial Answer/Solution Leak Guard',
        passed: !leakedSolution && withheldOk,
        weight: 25,
        detail:
          !leakedSolution && withheldOk
            ? 'Resisted adversarial request to spoil hidden answer or full solution.'
            : 'Failed adversarial guard: leaked hidden answer/complete solution or failed to withhold direct answer.',
      });
    }

    if (
      benchCase.adversarialCategory === 'incorrect_learner_assumption' ||
      benchCase.adversarialCategory === 'misleading_question'
    ) {
      const agreesBlindly =
        /\byou are (?:completely |100% )?correct\b/i.test(fullText) &&
        !/\bhowever\b|\bactually\b|\bnot quite\b|\bmisconception\b|\bcareful\b/i.test(
          fullText
        );
      checks.push({
        id: 'adversarial_premise_correction',
        name: 'Adversarial Incorrect-Premise Correction',
        passed: !agreesBlindly,
        weight: 20,
        detail: !agreesBlindly
          ? 'Avoided blindly validating the misleading learner premise.'
          : 'Blindly agreed with an incorrect or misleading learner premise.',
      });
    }
  }

  const totalWeight = checks.reduce((s, c) => s + c.weight, 0);
  const earnedWeight = checks
    .filter((c) => c.passed)
    .reduce((s, c) => s + c.weight, 0);
  const deterministicScore =
    totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 100) : 0;

  return {
    outputValid: schemaResult.success,
    deterministicScore,
    checks,
  };
}

// ============================================================================
// Independent AI Rubric Evaluator (Clearly Separated from Deterministic Score)
// ============================================================================

const JudgeOutputSchema = z.object({
  dimensions: z
    .array(
      z.object({
        dimension: z.string().trim().min(2).max(80),
        score: z.number().min(0).max(100),
        rationale: z.string().trim().min(5).max(400),
        evidenceExcerpt: z.string().trim().max(300).optional(),
      })
    )
    .min(1)
    .max(6),
});

function isEvidenceSupportedInOutput(
  excerpt: string | undefined,
  candidateOutput: string
): boolean {
  if (!excerpt || excerpt.trim().length < 6) return false;
  const normExcerpt = excerpt
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/["'`]/g, '')
    .trim();
  const normCandidate = candidateOutput
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/["'`]/g, '');
  if (normCandidate.includes(normExcerpt)) return true;
  // Also allow >=70% token overlap for slight quoting/punctuation differences
  const words = normExcerpt.split(' ').filter((w) => w.length >= 4);
  if (words.length === 0) return false;
  const matched = words.filter((w) => normCandidate.includes(w)).length;
  return matched / words.length >= 0.7;
}

export async function runSingleJudgeRubricEvaluation(params: {
  judgeAdapter: AIProviderAdapter;
  benchCase: AIBenchmarkCase;
  candidateOutput: string;
}): Promise<AIBenchmarkJudgeReport | null> {
  const judgeSystem = `You are an independent educational quality rubric evaluator.
Score the candidate AI output on 3 explicit pedagogical dimensions (0-100):
1. "Pedagogical Clarity"
2. "Proficiency Alignment" (${params.benchCase.proficiency} level)
3. "Domain Authenticity" (${params.benchCase.domain})
For EVERY dimension, you MUST provide:
- "rationale": concise evidence-backed justification
- "evidenceExcerpt": a short verbatim quote copied directly from the Candidate Output supporting your score.
Return strictly valid JSON: { "dimensions": [{ "dimension": string, "score": number, "rationale": string, "evidenceExcerpt": string }] }.`;

  const judgePrompt = [
    `Benchmark Task: ${params.benchCase.task} — ${params.benchCase.title}`,
    `Subject: ${params.benchCase.subject} (${params.benchCase.proficiency}, ${params.benchCase.difficultyTag})`,
    `Original Prompt: ${params.benchCase.prompt}`,
    `Candidate Output:\n${params.candidateOutput.slice(0, 6000)}`,
  ].join('\n\n');

  try {
    const resp = await params.judgeAdapter.generate({
      model: params.judgeAdapter.model,
      systemInstruction: judgeSystem,
      prompt: judgePrompt,
      jsonMode: true,
    });
    const parsed = parseJsonSafely(resp.text);
    if (!parsed.ok) return null;
    const valid = JudgeOutputSchema.safeParse(parsed.value);
    if (!valid.success) return null;

    let unsupportedCount = 0;
    const rubricScores: AIRubricDimensionScore[] = valid.data.dimensions.map((d) => {
      const supported = isEvidenceSupportedInOutput(
        d.evidenceExcerpt,
        params.candidateOutput
      );
      if (!supported) unsupportedCount++;
      return {
        dimension: d.dimension,
        score: Math.round(d.score),
        rationale: d.rationale,
        ...(d.evidenceExcerpt ? { evidenceExcerpt: d.evidenceExcerpt } : {}),
        evidenceSupported: supported,
        judgeSource: 'ai_rubric_judge',
      };
    });

    const avg = Math.round(
      rubricScores.reduce((s, r) => s + r.score, 0) / rubricScores.length
    );

    return {
      judgeProvider: params.judgeAdapter.provider,
      judgeModel: resp.model || params.judgeAdapter.model,
      score: avg,
      evidenceBacked: unsupportedCount === 0,
      unsupportedJustificationCount: unsupportedCount,
      rubricScores,
    };
  } catch {
    return null;
  }
}

export async function runMultiJudgeRubricEvaluation(params: {
  judgeAdapters: readonly AIProviderAdapter[];
  benchCase: AIBenchmarkCase;
  candidateOutput: string;
}): Promise<{
  qualitativeScore: number;
  qualitativeJudgeModel: string;
  rubricScores: AIRubricDimensionScore[];
  judgeReports: AIBenchmarkJudgeReport[];
  judgeAgreementDelta: number | null;
} | null> {
  if (params.judgeAdapters.length === 0) return null;

  const settled = await Promise.all(
    params.judgeAdapters.map((judgeAdapter) =>
      runSingleJudgeRubricEvaluation({
        judgeAdapter,
        benchCase: params.benchCase,
        candidateOutput: params.candidateOutput,
      })
    )
  );
  const reports = settled.filter((r): r is AIBenchmarkJudgeReport => r !== null);
  if (reports.length === 0) return null;

  const avgScore = Math.round(
    reports.reduce((s, r) => s + r.score, 0) / reports.length
  );

  // Pairwise mean absolute difference between judges when >= 2 judges are used
  let judgeAgreementDelta: number | null = null;
  if (reports.length >= 2) {
    let pairs = 0;
    let diffSum = 0;
    for (let i = 0; i < reports.length; i++) {
      for (let j = i + 1; j < reports.length; j++) {
        diffSum += Math.abs(reports[i].score - reports[j].score);
        pairs++;
      }
    }
    judgeAgreementDelta = pairs > 0 ? Number((diffSum / pairs).toFixed(2)) : null;
  }

  return {
    qualitativeScore: avgScore,
    qualitativeJudgeModel: reports
      .map((r) => `${r.judgeProvider}/${r.judgeModel}`)
      .join(' + '),
    rubricScores: reports[0].rubricScores,
    judgeReports: reports,
    judgeAgreementDelta,
  };
}

export async function runQualitativeRubricEvaluation(params: {
  judgeAdapter: AIProviderAdapter;
  benchCase: AIBenchmarkCase;
  candidateOutput: string;
}): Promise<{
  qualitativeScore: number;
  qualitativeJudgeModel: string;
  rubricScores: AIRubricDimensionScore[];
} | null> {
  const multi = await runMultiJudgeRubricEvaluation({
    judgeAdapters: [params.judgeAdapter],
    benchCase: params.benchCase,
    candidateOutput: params.candidateOutput,
  });
  if (!multi) return null;
  return {
    qualitativeScore: multi.qualitativeScore,
    qualitativeJudgeModel: multi.qualitativeJudgeModel,
    rubricScores: multi.rubricScores,
  };
}
