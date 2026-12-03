import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type { Lesson, LearningPath, Module } from '../../../shared/types';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';

export const EnrichedLessonSchema = z.object({
  motivation: z.string().trim().min(10).max(2000),
  problemSolved: z.string().trim().min(10).max(2000),
  relationToPrevious: z.string().trim().min(5).max(1500),
  conceptualExplanation: z.string().trim().min(20).max(6000),
  internalMechanics: z.string().trim().min(20).max(6000),
  whenToUse: z.string().trim().min(10).max(2000),
  commonMistakes: z.array(z.string().trim().min(5).max(600)).min(1).max(8),
  practicalApplications: z.array(z.string().trim().min(5).max(600)).min(1).max(8),
  tradeoffsAndAlternatives: z
    .array(
      z.object({
        approach: z.string().trim().min(2).max(200),
        pros: z.string().trim().min(5).max(600),
        cons: z.string().trim().min(5).max(600),
        whenToUse: z.string().trim().min(5).max(600),
      })
    )
    .min(1)
    .max(6),
  diagram: z.object({
    title: z.string().trim().min(3).max(200),
    nodes: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(160),
          role: z.string().trim().min(1).max(240),
        })
      )
      .min(2)
      .max(10),
    edges: z
      .array(
        z.object({
          from: z.string().trim().min(1).max(160),
          to: z.string().trim().min(1).max(160),
          label: z.string().trim().min(1).max(160),
        })
      )
      .min(1)
      .max(16),
  }),
  codeExamples: z
    .array(
      z.object({
        title: z.string().trim().min(2).max(200),
        language: z.string().trim().min(1).max(60),
        code: z.string().max(6000),
        explanation: z.string().trim().min(5).max(2000),
        engineeringContext: z.string().trim().min(5).max(1000),
      })
    )
    .max(6),
  practicalDemonstration: z.string().trim().min(10).max(4000),
  exercises: z
    .array(
      z.object({
        title: z.string().trim().min(3).max(200),
        type: z.enum(['guided', 'independent', 'debugging', 'design']),
        prompt: z.string().trim().min(10).max(3000),
        starterCode: z.string().max(4000),
        language: z.string().trim().max(60),
        acceptanceCriteria: z
          .array(z.string().trim().min(4).max(400))
          .min(1)
          .max(8),
        hints: z.array(z.string().trim().min(4).max(400)).min(1).max(6),
      })
    )
    .min(1)
    .max(6),
  summary: z.string().trim().min(10).max(2000),
  acceptanceCriteria: z.array(z.string().trim().min(4).max(400)).min(1).max(8),
});

export async function enrichLessonContent(params: {
  learningPath: LearningPath;
  module: Module;
  lesson: Lesson;
  previousLessonTitles?: string[];
  openKnowledgeGaps?: string[];
  client?: GeminiClientLike;
}): Promise<Lesson> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('lesson');
  const researchModel = getModelForRole('research');

  const nonCodeFormat = params.lesson.format !== 'coding_and_debugging';

  const systemInstruction = `You are the SkillForge AI Lesson Generation Engine.
Write a thorough, rigorous lesson that teaches from first principles, adapted authentically to the subject domain.

Pedagogical & Domain Standards:
1. Never produce shallow fluff or generic filler. Explicitly cover:
   - motivation (why the concept matters in real practice)
   - problemSolved (what concrete problem, failure mode, or theoretical limitation forced this concept into existence)
   - relationToPrevious (how this builds directly on prior concepts/lessons in the path)
   - conceptualExplanation (mental model)
   - internalMechanics (step-by-step under-the-hood mechanism, derivation, or process flow)
   - whenToUse (explicit applicability & boundary conditions)
   - commonMistakes (3 realistic pitfalls or misconceptions)
   - practicalApplications (2-3 concrete real-world use cases)
   - tradeoffsAndAlternatives (2-3 real domain alternatives or competing approaches compared honestly)
2. Discipline Adaptation (format = "${params.lesson.format}"):
   ${
     nonCodeFormat
       ? 'This is NOT a generic coding lesson. Do NOT write Python/JS/Java application boilerplate. For architecture_and_design use system contracts, capacity math, sequence flows, or ADR schemas. For troubleshooting_and_cli use packet captures, diagnostic commands, and triage outputs. For cloud_and_operations use declarative manifests and rollout steps. For conceptual_and_mathematical use formal definitions, worked derivations, visual intuition, and counterexamples.'
       : 'Provide idiomatic, realistic production code with proper error handling and engineering context.'
   }
3. Structural Flow Diagram:
   - Provide 3-5 clear nodes with short unique IDs (n1, n2, n3...) and edges whose from/to strictly reference those exact node IDs.
4. Practical Exercises:
   - Include 2 distinct exercises (1 guided, 1 independent/debugging/design) with explicit measurable acceptanceCriteria and 2+ progressive hints.`;

  const prevContext =
    params.previousLessonTitles && params.previousLessonTitles.length > 0
      ? params.previousLessonTitles.join(' -> ')
      : 'Entry point of learning path';

  const gapsContext =
    params.openKnowledgeGaps && params.openKnowledgeGaps.length > 0
      ? params.openKnowledgeGaps.join('; ')
      : 'None recorded';

  const prompt = `Expand and enrich this lesson into a complete classroom module:
- Path: ${params.learningPath.title} (${params.learningPath.subject})
- Starting Proficiency: ${params.learningPath.startingProficiency}
- Target Proficiency: ${params.learningPath.desiredProficiency}
- Module: ${params.module.title} — Rationale: ${params.module.rationale}
- Previous Lessons Completed Before This: ${prevContext}
- Open Learner Knowledge Gaps to Address: ${gapsContext}
- Lesson Title: ${params.lesson.title}
- Objectives: ${params.lesson.objectives.map((o) => o.statement).join('; ')}
- Prerequisites: ${params.lesson.prerequisites.join(', ') || 'Module baseline'}`;

  const [enriched, searchResp] = await Promise.all([
    executeWithZodValidation({
      operationName: 'EnrichLessonStructured',
      schema: EnrichedLessonSchema,
      generate: (correctionHint) =>
        withGeminiRetry('EnrichLessonStructured', () =>
          ai.models.generateContent({
            model,
            contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
            config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              motivation: { type: Type.STRING },
              problemSolved: { type: Type.STRING },
              relationToPrevious: { type: Type.STRING },
              conceptualExplanation: { type: Type.STRING },
              internalMechanics: { type: Type.STRING },
              whenToUse: { type: Type.STRING },
              commonMistakes: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              practicalApplications: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              tradeoffsAndAlternatives: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    approach: { type: Type.STRING },
                    pros: { type: Type.STRING },
                    cons: { type: Type.STRING },
                    whenToUse: { type: Type.STRING },
                  },
                  required: ['approach', 'pros', 'cons', 'whenToUse'],
                },
              },
              diagram: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  nodes: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        label: { type: Type.STRING },
                        role: { type: Type.STRING },
                      },
                      required: ['id', 'label', 'role'],
                    },
                  },
                  edges: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        from: { type: Type.STRING },
                        to: { type: Type.STRING },
                        label: { type: Type.STRING },
                      },
                      required: ['from', 'to', 'label'],
                    },
                  },
                },
                required: ['title', 'nodes', 'edges'],
              },
              codeExamples: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    language: { type: Type.STRING },
                    code: { type: Type.STRING },
                    explanation: { type: Type.STRING },
                    engineeringContext: { type: Type.STRING },
                  },
                  required: [
                    'title',
                    'language',
                    'code',
                    'explanation',
                    'engineeringContext',
                  ],
                },
              },
              practicalDemonstration: { type: Type.STRING },
              exercises: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    type: { type: Type.STRING },
                    prompt: { type: Type.STRING },
                    starterCode: { type: Type.STRING },
                    language: { type: Type.STRING },
                    acceptanceCriteria: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    hints: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: [
                    'title',
                    'type',
                    'prompt',
                    'starterCode',
                    'language',
                    'acceptanceCriteria',
                    'hints',
                  ],
                },
              },
              summary: { type: Type.STRING },
              acceptanceCriteria: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              'motivation',
              'problemSolved',
              'relationToPrevious',
              'conceptualExplanation',
              'internalMechanics',
              'whenToUse',
              'commonMistakes',
              'practicalApplications',
              'tradeoffsAndAlternatives',
              'diagram',
              'codeExamples',
              'practicalDemonstration',
              'exercises',
              'summary',
              'acceptanceCriteria',
            ],
          },
        },
      })
    ),
    semanticValidate: (data) => {
      const nodeIds = new Set(data.diagram.nodes.map((n) => n.id));
      const labelToId = new Map(
        data.diagram.nodes.map((n) => [n.label.toLowerCase(), n.id])
      );
      const hasValidEdge = data.diagram.edges.some((e) => {
        const from = nodeIds.has(e.from)
          ? e.from
          : labelToId.get(e.from.toLowerCase());
        const to = nodeIds.has(e.to)
          ? e.to
          : labelToId.get(e.to.toLowerCase());
        return Boolean(from && to && nodeIds.has(from) && nodeIds.has(to));
      });
      if (!hasValidEdge) {
        return 'diagram.edges must reference valid node IDs from diagram.nodes.';
      }
      return null;
    },
  }),
    withGeminiRetry(
      'LessonDocsGrounding',
      () =>
        ai.models.generateContent({
          model: researchModel,
          contents: `Find official documentation or authoritative technical references for: "${params.learningPath.subject} - ${params.lesson.title}". Briefly summarize key doc sections.`,
          config: {
            tools: [{ googleSearch: {} }],
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        }),
      2,
      30_000
    ).catch(() => null),
  ]);

  // Deduplicate grounded references by URI
  const chunks =
    searchResp?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seenUris = new Set<string>();
  const groundedResources = chunks
    .map((c, idx) => {
      const uri = c.web?.uri?.trim();
      if (!uri || seenUris.has(uri)) return null;
      seenUris.add(uri);
      return {
        id: `res-grounded-${Date.now()}-${idx}`,
        title: c.web?.title || 'Authoritative Reference',
        url: uri,
        sourceType: 'official_docs' as const,
        note: 'Retrieved via Google Search documentation grounding.',
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .slice(0, 4);

  // Ensure diagram edge endpoints map to valid node IDs or labels
  const nodeIds = new Set((enriched.diagram?.nodes ?? []).map((n) => n.id));
  const labelToId = new Map(
    (enriched.diagram?.nodes ?? []).map((n) => [n.label.toLowerCase(), n.id])
  );
  const validEdges = (enriched.diagram?.edges ?? [])
    .map((e) => {
      const from = nodeIds.has(e.from)
        ? e.from
        : labelToId.get(e.from.toLowerCase()) ?? e.from;
      const to = nodeIds.has(e.to)
        ? e.to
        : labelToId.get(e.to.toLowerCase()) ?? e.to;
      return { ...e, from, to };
    })
    .filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));

  const stamp = Date.now();
  return {
    ...params.lesson,
    motivation: enriched.motivation,
    problemSolved: enriched.problemSolved,
    relationToPrevious: enriched.relationToPrevious,
    conceptualExplanation: enriched.conceptualExplanation,
    internalMechanics: enriched.internalMechanics,
    whenToUse: enriched.whenToUse,
    commonMistakes: enriched.commonMistakes ?? [],
    practicalApplications: enriched.practicalApplications ?? [],
    tradeoffsAndAlternatives: enriched.tradeoffsAndAlternatives ?? [],
    diagram: enriched.diagram
      ? {
          title: enriched.diagram.title,
          nodes: enriched.diagram.nodes,
          edges: validEdges,
        }
      : undefined,
    codeExamples: (enriched.codeExamples ?? [])
      .filter((ex) => ex.code?.trim().length > 0)
      .map((ex, i) => ({
        id: `ex-${stamp}-${i}`,
        ...ex,
      })),
    practicalDemonstration: enriched.practicalDemonstration,
    exercises: enriched.exercises.map((exe, i) => ({
      id: `exe-${stamp}-${i}`,
      lessonId: params.lesson.id,
      title: exe.title,
      type: exe.type,
      prompt: exe.prompt,
      starterCode: exe.starterCode,
      language: exe.language,
      acceptanceCriteria: exe.acceptanceCriteria,
      hints: exe.hints,
      verificationMode: 'ai_rubric',
    })),
    summary: enriched.summary,
    acceptanceCriteria: enriched.acceptanceCriteria,
    resources:
      groundedResources.length > 0
        ? groundedResources
        : params.lesson.resources,
    generatedByModel: model,
    generatedAt: new Date().toISOString(),
  };
}
