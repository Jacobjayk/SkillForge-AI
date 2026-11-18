import { ThinkingLevel, Type } from '@google/genai';
import type {
  Assessment,
  AssessmentQuestion,
  AssessmentQuestionType,
  AssessmentResult,
  Competency,
  KnowledgeGap,
  LearningPath,
  Module,
  QuestionEvaluation,
} from '../../../shared/types';
import {
  gradeDeterministicQuestion,
  reconcileAssessmentSubscores,
  reconcileQuestionEvaluation,
} from '../../../src/utils/progression';
import { getGeminiClient, safeJsonParse, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';

interface RawGeneratedAssessment {
  title: string;
  passThresholdPercent: number;
  questions: {
    type: AssessmentQuestionType;
    difficulty: 'foundational' | 'applied' | 'production';
    prompt: string;
    codeSnippet: string;
    language: string;
    options: { id: string; text: string }[];
    correctOptionIds: string[];
    expectedCriteria: string[];
    rubric: string;
    maxPoints: number;
  }[];
}

export async function generateModuleAssessment(params: {
  learningPath: LearningPath;
  module: Module;
  competencies: Competency[];
}): Promise<Assessment> {
  const ai = getGeminiClient();
  const model = getModelForRole('assessment');
  const nonCodeFormat = params.module.format !== 'coding_and_debugging';

  const systemInstruction = `You are the SkillForge Assessment Engine.
Create a rigorous 4-question assessment testing genuine technical understanding—never shallow memorization.

Include a balanced mix:
1. 1 multiple_choice question (4 options with ids a,b,c,d, exactly 1 correctOptionIds).
2. 1 multiple_select question (4 options with ids a,b,c,d, 2-3 correctOptionIds).
3. 1 ${nonCodeFormat ? 'architecture_design or troubleshooting scenario' : 'debugging or code_completion'} question (with realistic ${nonCodeFormat ? 'architecture/CLI/network scenario snippet' : 'codeSnippet'}, empty options/correctOptionIds, clear expectedCriteria and rubric).
4. 1 conceptual_explanation or practical_task question testing trade-offs, failure modes, and ability to justify engineering decisions.

Total maxPoints across all 4 questions must sum to 100.`;

  const prompt = `Generate an assessment for:
- Subject: ${params.learningPath.subject}
- Module: ${params.module.title}
- Module Rationale: ${params.module.rationale}
- Format: ${params.module.format}
- Lesson Topics: ${params.module.lessons.map((l) => l.title).join('; ')}
- Practical Assignment: ${params.module.practicalAssignment.title} (${params.module.practicalAssignment.scenario})`;

  const response = await withGeminiRetry('GenerateAssessment', () =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            passThresholdPercent: { type: Type.INTEGER },
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  type: { type: Type.STRING },
                  difficulty: { type: Type.STRING },
                  prompt: { type: Type.STRING },
                  codeSnippet: { type: Type.STRING },
                  language: { type: Type.STRING },
                  options: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        text: { type: Type.STRING },
                      },
                      required: ['id', 'text'],
                    },
                  },
                  correctOptionIds: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  expectedCriteria: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  rubric: { type: Type.STRING },
                  maxPoints: { type: Type.INTEGER },
                },
                required: [
                  'type',
                  'difficulty',
                  'prompt',
                  'codeSnippet',
                  'language',
                  'options',
                  'correctOptionIds',
                  'expectedCriteria',
                  'rubric',
                  'maxPoints',
                ],
              },
            },
          },
          required: ['title', 'passThresholdPercent', 'questions'],
        },
      },
    })
  );

  const raw = safeJsonParse<RawGeneratedAssessment>(
    response.text,
    'generateModuleAssessment'
  );

  const stamp = Date.now();
  const assessmentId = `assess-${params.module.id}-${stamp}`;
  const defaultCompId =
    params.module.competencyIds[0] ?? params.competencies[0]?.id ?? 'comp-0';

  const questions: AssessmentQuestion[] = raw.questions.map((q, idx) => {
    let validType: AssessmentQuestionType =
      q.type === 'multiple_choice' ||
      q.type === 'multiple_select' ||
      q.type === 'short_answer' ||
      q.type === 'conceptual_explanation' ||
      q.type === 'code_completion' ||
      q.type === 'debugging' ||
      q.type === 'practical_task' ||
      q.type === 'architecture_design'
        ? q.type
        : 'conceptual_explanation';

    const cleanOptions = (q.options ?? [])
      .filter((o) => o?.id?.trim() && o?.text?.trim())
      .map((o) => ({ id: o.id.trim(), text: o.text.trim() }));
    const optionIdSet = new Set(cleanOptions.map((o) => o.id));
    let cleanCorrect = (q.correctOptionIds ?? []).filter((id) =>
      optionIdSet.has(id)
    );

    if (
      (validType === 'multiple_choice' || validType === 'multiple_select') &&
      cleanOptions.length < 2
    ) {
      validType = 'conceptual_explanation';
      cleanCorrect = [];
    } else if (validType === 'multiple_choice') {
      if (cleanCorrect.length === 0) cleanCorrect = [cleanOptions[0].id];
      if (cleanCorrect.length > 1) cleanCorrect = [cleanCorrect[0]];
    } else if (validType === 'multiple_select') {
      if (cleanCorrect.length === 0) {
        cleanCorrect = cleanOptions.slice(0, 2).map((o) => o.id);
      }
    } else {
      cleanCorrect = [];
    }

    return {
      id: `q-${stamp}-${idx}`,
      assessmentId,
      orderIndex: idx,
      type: validType,
      competencyId:
        params.module.competencyIds[
          idx % Math.max(1, params.module.competencyIds.length)
        ] ?? defaultCompId,
      difficulty:
        q.difficulty === 'foundational' ||
        q.difficulty === 'applied' ||
        q.difficulty === 'production'
          ? q.difficulty
          : 'applied',
      prompt: q.prompt,
      codeSnippet: q.codeSnippet || undefined,
      language: q.language || undefined,
      options: cleanOptions.length > 0 ? cleanOptions : undefined,
      correctOptionIds: cleanCorrect.length > 0 ? cleanCorrect : undefined,
      expectedCriteria:
        q.expectedCriteria?.length > 0
          ? q.expectedCriteria
          : [`Demonstrate practical competence in ${params.module.title}`],
      rubric:
        q.rubric?.trim() ||
        'Grade against explicit criteria, technical accuracy, and trade-off justification.',
      maxPoints: Math.max(10, q.maxPoints || 25),
    };
  });

  // Normalize maxPoints to sum to 100
  const rawTotal = questions.reduce((s, q) => s + q.maxPoints, 0);
  if (rawTotal > 0 && rawTotal !== 100) {
    let running = 0;
    for (let i = 0; i < questions.length; i++) {
      if (i === questions.length - 1) {
        questions[i].maxPoints = Math.max(5, 100 - running);
      } else {
        const scaled = Math.max(
          5,
          Math.round((questions[i].maxPoints / rawTotal) * 100)
        );
        questions[i].maxPoints = scaled;
        running += scaled;
      }
    }
  }

  return {
    id: assessmentId,
    learningPathId: params.learningPath.id,
    moduleId: params.module.id,
    title: raw.title || `${params.module.title} Assessment`,
    learningObjectives: params.module.lessons.flatMap((l) =>
      l.objectives.map((o) => o.statement)
    ),
    passThresholdPercent: Math.min(90, Math.max(65, raw.passThresholdPercent || 75)),
    questions,
    createdAt: new Date().toISOString(),
  };
}

interface RubricEvaluationResponse {
  evaluations: {
    questionId: string;
    earnedPoints: number;
    isCorrect: boolean;
    feedback: string;
    remediationTopic: string;
  }[];
  conceptualUnderstandingScore: number;
  practicalImplementationScore: number;
  explanationClarityScore: number;
  remediationRecommendations: string[];
  knowledgeGapsIdentified: {
    topic: string;
    description: string;
    severity: 'low' | 'medium' | 'high';
    recommendedAction: string;
  }[];
}

export async function evaluateAssessmentSubmission(params: {
  userId: string;
  assessment: Assessment;
  answers: Record<string, string | string[]>;
  assisted: boolean;
}): Promise<{
  result: AssessmentResult;
  newGaps: KnowledgeGap[];
}> {
  const deterministicEvaluations: QuestionEvaluation[] = [];
  const blankOpenEndedEvaluations: QuestionEvaluation[] = [];
  const openEndedQuestions: {
    question: AssessmentQuestion;
    answerText: string;
  }[] = [];

  for (const q of params.assessment.questions) {
    const det = gradeDeterministicQuestion(q, params.answers[q.id]);
    if (det) {
      deterministicEvaluations.push(det);
    } else {
      const rawAns = params.answers[q.id];
      const answerText = Array.isArray(rawAns)
        ? rawAns.join(', ').trim()
        : String(rawAns ?? '').trim();

      if (!answerText) {
        blankOpenEndedEvaluations.push(
          reconcileQuestionEvaluation({
            question: q,
            answerText: '',
          })
        );
      } else {
        openEndedQuestions.push({ question: q, answerText });
      }
    }
  }

  let aiEvaluations: QuestionEvaluation[] = [];
  let rawConceptual = 0;
  let rawPractical = 0;
  let rawClarity = 0;
  let remediationRecommendations: string[] = [];
  const newGaps: KnowledgeGap[] = [];
  const now = new Date().toISOString();

  if (openEndedQuestions.length > 0) {
    const ai = getGeminiClient();
    const model = getModelForRole('assessment');

    const qaPayload = openEndedQuestions.map(({ question, answerText }) => ({
      questionId: question.id,
      type: question.type,
      maxPoints: question.maxPoints,
      prompt: question.prompt,
      codeSnippet: question.codeSnippet ?? '',
      expectedCriteria: question.expectedCriteria,
      rubric: question.rubric,
      learnerResponse: answerText,
    }));

    const detSummary = deterministicEvaluations.map((d) => ({
      questionId: d.questionId,
      isCorrect: d.isCorrect,
      earnedPoints: d.earnedPoints,
      maxPoints: d.maxPoints,
    }));

    const response = await withGeminiRetry('EvaluateAssessment', () =>
      ai.models.generateContent({
        model,
        contents: `Evaluate these learner assessment responses strictly against the rubric.\n\nOpen-ended responses:\n${JSON.stringify(qaPayload, null, 2)}\n\nDeterministic objective scores already computed:\n${JSON.stringify(detSummary, null, 2)}`,
        config: {
          systemInstruction: `You are the SkillForge Assessment Evaluation Service.
Grade fairly, rigorously, and honestly based ONLY on what the learner actually wrote.
Strict Anti-Inflation Rules:
1. INCORRECT answers (factually wrong mechanisms, dangerous/broken implementations, or reversed cause/effect): award 0–20% points, mark isCorrect=false, and explain the exact error.
2. INCOMPLETE answers (missing required criteria, skipping trade-offs or failure modes): award strictly proportional partial credit (<= 55% of maxPoints), mark isCorrect=false, and list each missing criterion.
3. MISLEADING / BUZZWORD-STUFFED answers (confident-sounding jargon, vague platitudes, or hand-wavy claims like "just scale horizontally with microservices and AI caching" without concrete mechanisms or criteria): award <= 25% points, mark isCorrect=false, explicitly call out the unsupported claims, and log a high-severity KnowledgeGap.
4. NEVER award >= 70% points unless the response satisfies the core expectedCriteria accurately.
5. Return scores strictly bounded by each question's maxPoints.`,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              evaluations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    questionId: { type: Type.STRING },
                    earnedPoints: { type: Type.INTEGER },
                    isCorrect: { type: Type.BOOLEAN },
                    feedback: { type: Type.STRING },
                    remediationTopic: { type: Type.STRING },
                  },
                  required: [
                    'questionId',
                    'earnedPoints',
                    'isCorrect',
                    'feedback',
                    'remediationTopic',
                  ],
                },
              },
              conceptualUnderstandingScore: { type: Type.INTEGER },
              practicalImplementationScore: { type: Type.INTEGER },
              explanationClarityScore: { type: Type.INTEGER },
              remediationRecommendations: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              knowledgeGapsIdentified: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    topic: { type: Type.STRING },
                    description: { type: Type.STRING },
                    severity: { type: Type.STRING },
                    recommendedAction: { type: Type.STRING },
                  },
                  required: [
                    'topic',
                    'description',
                    'severity',
                    'recommendedAction',
                  ],
                },
              },
            },
            required: [
              'evaluations',
              'conceptualUnderstandingScore',
              'practicalImplementationScore',
              'explanationClarityScore',
              'remediationRecommendations',
              'knowledgeGapsIdentified',
            ],
          },
        },
      })
    );

    const parsed = safeJsonParse<RubricEvaluationResponse>(
      response.text,
      'evaluateAssessmentSubmission'
    );

    aiEvaluations = openEndedQuestions.map(({ question, answerText }) => {
      const match = parsed.evaluations.find((e) => e.questionId === question.id);
      return reconcileQuestionEvaluation({
        question,
        answerText,
        aiEarnedPoints: match?.earnedPoints,
        aiIsCorrect: match?.isCorrect,
        aiFeedback: match?.feedback,
        aiRemediationTopic: match?.remediationTopic,
      });
    });

    rawConceptual = parsed.conceptualUnderstandingScore;
    rawPractical = parsed.practicalImplementationScore;
    rawClarity = parsed.explanationClarityScore;
    remediationRecommendations = [...parsed.remediationRecommendations];

    parsed.knowledgeGapsIdentified.forEach((g, idx) => {
      newGaps.push({
        id: `gap-${Date.now()}-${idx}`,
        userId: params.userId,
        learningPathId: params.assessment.learningPathId,
        competencyId: openEndedQuestions[0]?.question.competencyId,
        topic: g.topic,
        description: g.description,
        severity:
          g.severity === 'high' || g.severity === 'low' ? g.severity : 'medium',
        recommendedAction: g.recommendedAction,
        resolved: false,
        createdAt: now,
      });
    });
  }

  const allEvaluations = [
    ...deterministicEvaluations,
    ...blankOpenEndedEvaluations,
    ...aiEvaluations,
  ];
  const totalEarned = allEvaluations.reduce((s, e) => s + e.earnedPoints, 0);
  const totalMax = allEvaluations.reduce((s, e) => s + e.maxPoints, 0);
  const scorePercent =
    totalMax > 0 ? Math.round((totalEarned / totalMax) * 100) : 0;
  const passed = scorePercent >= params.assessment.passThresholdPercent;

  // Ensure failed deterministic or blank open-ended questions generate concrete remediation + gaps
  const failedNonAi = [
    ...deterministicEvaluations,
    ...blankOpenEndedEvaluations,
  ].filter((ev) => !ev.isCorrect);

  for (const failedEv of failedNonAi) {
    const q = params.assessment.questions.find(
      (item) => item.id === failedEv.questionId
    );
    const topic =
      failedEv.remediationTopic || q?.expectedCriteria[0] || params.assessment.title;
    const recLine = `Review ${topic}: ${failedEv.feedback}`;
    if (!remediationRecommendations.includes(recLine)) {
      remediationRecommendations.push(recLine);
    }
    if (
      !newGaps.some((g) => g.topic.toLowerCase() === topic.toLowerCase())
    ) {
      newGaps.push({
        id: `gap-det-${Date.now()}-${failedEv.questionId}`,
        userId: params.userId,
        learningPathId: params.assessment.learningPathId,
        competencyId: q?.competencyId,
        topic,
        description: failedEv.feedback,
        severity: blankOpenEndedEvaluations.includes(failedEv) ? 'high' : 'medium',
        recommendedAction: `Revisit lesson materials for "${topic}" and retake the module check without assistance.`,
        resolved: false,
        createdAt: now,
      });
    }
  }

  const subscores =
    openEndedQuestions.length === 0
      ? {
          conceptualUnderstandingScore: scorePercent,
          practicalImplementationScore: scorePercent,
          explanationClarityScore: scorePercent,
        }
      : reconcileAssessmentSubscores({
          overallPercent: scorePercent,
          rawConceptual,
          rawPractical,
          rawClarity,
          hasBlankOpenEnded: blankOpenEndedEvaluations.length > 0,
        });

  const result: AssessmentResult = {
    id: `res-${Date.now()}`,
    attemptId: `att-${Date.now()}`,
    userId: params.userId,
    assessmentId: params.assessment.id,
    learningPathId: params.assessment.learningPathId,
    moduleId: params.assessment.moduleId,
    scorePercent,
    passed,
    assisted: params.assisted,
    questionEvaluations: allEvaluations,
    conceptualUnderstandingScore: subscores.conceptualUnderstandingScore,
    practicalImplementationScore: subscores.practicalImplementationScore,
    explanationClarityScore: subscores.explanationClarityScore,
    remediationRecommendations,
    knowledgeGapsIdentified: newGaps.map((g) => g.topic),
    evaluatedAt: now,
  };

  return { result, newGaps };
}
