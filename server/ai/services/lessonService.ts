import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  LabLanguage,
  Lesson,
  LearningPath,
  Module,
  SimplifiedLessonVersion,
} from '../../../shared/types';
import {
  extractAndNormalizeChallengeTask,
  repairStarterCode,
  validateStarterCodeSyntax,
} from '../../adaptive/challengeContract';
import {
  isCliCommandLesson,
  isGenericPlaceholderExercise,
  isSetupConfirmationLesson,
  SETUP_CONFIRMATION_OPTION_IDS,
  SETUP_CONFIRMATION_OPTIONS,
} from '../../adaptive/practiceSelector';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { AIProviderError } from '../providers/errors';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';

function coerceStringArrayLoose(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }
  if (typeof val === 'string' && val.trim()) {
    return val
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*•]\s+/, '').trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeExerciseType(raw: unknown): 'guided' | 'independent' | 'debugging' | 'design' {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'debugging' || s === 'debug' || s === 'bugfix') return 'debugging';
  if (s === 'design' || s === 'architecture') return 'design';
  if (s === 'independent') return 'independent';
  return 'guided';
}

function preprocessEnrichedLesson(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };

  const commonMistakes = coerceStringArrayLoose(obj.commonMistakes);
  if (commonMistakes.length > 0) obj.commonMistakes = commonMistakes;

  const practicalApplications = coerceStringArrayLoose(obj.practicalApplications);
  if (practicalApplications.length > 0) obj.practicalApplications = practicalApplications;

  // Tolerate single `exercise` object drift as a 1-element `exercises` array
  const rawExercises = Array.isArray(obj.exercises)
    ? obj.exercises
    : obj.exercise && typeof obj.exercise === 'object'
      ? [obj.exercise]
      : [];

  const normalizedExercises = rawExercises.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const ex = { ...(item as Record<string, unknown>) };

    const rawTitle =
      typeof ex.title === 'string' && ex.title.trim()
        ? ex.title.trim()
        : typeof ex.name === 'string' && ex.name.trim()
          ? ex.name.trim()
          : typeof ex.heading === 'string' && ex.heading.trim()
            ? ex.heading.trim()
            : 'Lesson Challenge';
    ex.title = rawTitle;
    ex.type = normalizeExerciseType(ex.type);

    const rawPrompt =
      typeof ex.prompt === 'string' && ex.prompt.trim()
        ? ex.prompt.trim()
        : typeof ex.question === 'string' && ex.question.trim()
          ? ex.question.trim()
          : typeof ex.task === 'string' && ex.task.trim()
            ? ex.task.trim()
            : typeof ex.description === 'string' && ex.description.trim()
              ? ex.description.trim()
              : Array.isArray(ex.instructions)
                ? ex.instructions
                    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                    .join('\n')
                : '';
    if (rawPrompt) ex.prompt = rawPrompt;

    ex.starterCode = typeof ex.starterCode === 'string' ? ex.starterCode : '';
    ex.language = typeof ex.language === 'string' ? ex.language : '';

    // Normalize MCQ options from strings or alternate object keys
    if (Array.isArray(ex.options)) {
      const optionLetters = ['a', 'b', 'c', 'd', 'e', 'f'];
      const cleanOpts = ex.options
        .map((opt, idx) => {
          if (typeof opt === 'string' && opt.trim()) {
            return { id: optionLetters[idx] ?? `opt-${idx + 1}`, label: opt.trim() };
          }
          if (opt && typeof opt === 'object') {
            const o = opt as Record<string, unknown>;
            const id =
              typeof o.id === 'string' && o.id.trim()
                ? o.id.trim()
                : typeof o.key === 'string' && o.key.trim()
                  ? o.key.trim()
                  : optionLetters[idx] ?? `opt-${idx + 1}`;
            const label =
              typeof o.label === 'string' && o.label.trim()
                ? o.label.trim()
                : typeof o.text === 'string' && o.text.trim()
                  ? o.text.trim()
                  : typeof o.value === 'string' && o.value.trim()
                    ? o.value.trim()
                    : '';
            if (label) return { id, label };
          }
          return null;
        })
        .filter((v): v is { id: string; label: string } => v !== null);
      if (cleanOpts.length >= 2) {
        ex.options = cleanOpts;
      } else {
        delete ex.options;
      }
    }

    const rawCorrect = Array.isArray(ex.correctOptionIds)
      ? ex.correctOptionIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : typeof ex.correctOptionIds === 'string' && ex.correctOptionIds.trim()
        ? [ex.correctOptionIds.trim()]
        : typeof ex.correctOptionId === 'string' && ex.correctOptionId.trim()
          ? [ex.correctOptionId.trim()]
          : typeof ex.correctAnswer === 'string' && ex.correctAnswer.trim()
            ? [ex.correctAnswer.trim()]
            : typeof ex.answer === 'string' && ex.answer.trim()
              ? [ex.answer.trim()]
              : undefined;
    if (rawCorrect && rawCorrect.length > 0) {
      if (Array.isArray(ex.options)) {
        const opts = ex.options as Array<{ id: string; label: string }>;
        ex.correctOptionIds = rawCorrect.map((cid) => {
          const direct = opts.find((o) => o.id.toLowerCase() === cid.toLowerCase());
          if (direct) return direct.id;
          const byLabel = opts.find((o) => o.label.toLowerCase() === cid.toLowerCase());
          return byLabel ? byLabel.id : cid;
        });
      } else {
        ex.correctOptionIds = rawCorrect;
      }
    }

    const exHints = coerceStringArrayLoose(ex.hints).filter((h) => h.length >= 4);
    ex.hints =
      exHints.length > 0
        ? exHints.slice(0, 6)
        : ['Review the worked examples in this lesson and verify each requirement step by step.'];

    const exCrit = coerceStringArrayLoose(ex.acceptanceCriteria).filter((c) => c.length >= 4);
    const topCrit = coerceStringArrayLoose(obj.acceptanceCriteria).filter((c) => c.length >= 4);
    ex.acceptanceCriteria =
      exCrit.length > 0
        ? exCrit.slice(0, 8)
        : topCrit.length > 0
          ? topCrit.slice(0, 8)
          : ['Matches the expected behavior and verification criteria for this lesson.'];

    return ex;
  });

  if (normalizedExercises.length > 0) {
    obj.exercises = normalizedExercises;
  }

  const rawSummary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim()
      : typeof obj.keyTakeaway === 'string' && obj.keyTakeaway.trim()
        ? obj.keyTakeaway.trim()
        : typeof obj.takeaway === 'string' && obj.takeaway.trim()
          ? obj.takeaway.trim()
          : typeof obj.conclusion === 'string' && obj.conclusion.trim()
            ? obj.conclusion.trim()
            : typeof obj.motivation === 'string' && obj.motivation.trim().length >= 10
              ? obj.motivation.trim()
              : '';
  if (rawSummary) obj.summary = rawSummary;

  const topCrit = coerceStringArrayLoose(obj.acceptanceCriteria).filter((c) => c.length >= 4);
  if (topCrit.length > 0) {
    obj.acceptanceCriteria = topCrit.slice(0, 8);
  } else if (
    Array.isArray(obj.exercises) &&
    obj.exercises[0] &&
    typeof obj.exercises[0] === 'object'
  ) {
    const firstCrit = coerceStringArrayLoose(
      (obj.exercises[0] as Record<string, unknown>).acceptanceCriteria
    ).filter((c) => c.length >= 4);
    if (firstCrit.length > 0) {
      obj.acceptanceCriteria = firstCrit.slice(0, 8);
    }
  }

  return obj;
}

const RawEnrichedLessonSchema = z.object({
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
        targetSignature: z.string().trim().max(300).optional(),
        expectedExamples: z
          .array(
            z.object({
              input: z.string().trim().min(1).max(300),
              output: z.string().trim().min(1).max(400),
              description: z.string().trim().max(240).optional(),
            })
          )
          .max(4)
          .optional(),
        acceptanceCriteria: z
          .array(z.string().trim().min(4).max(400))
          .min(1)
          .max(8),
        hints: z.array(z.string().trim().min(4).max(400)).min(1).max(6),
        options: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(40),
              label: z.string().trim().min(2).max(400),
            })
          )
          .min(2)
          .max(6)
          .optional(),
        correctOptionIds: z.array(z.string().trim().min(1).max(40)).max(4).optional(),
        referenceSolution: z.string().max(4000).optional(),
        sandboxTestCode: z.string().max(4000).optional(),
      })
    )
    .min(1)
    .max(6),
  summary: z.string().trim().min(10).max(2000),
  acceptanceCriteria: z.array(z.string().trim().min(4).max(400)).min(1).max(8),
});

export const EnrichedLessonSchema = z.preprocess(
  preprocessEnrichedLesson,
  RawEnrichedLessonSchema
);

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

  const isSetupLesson = isSetupConfirmationLesson(
    params.lesson.title,
    params.lesson.exercises[0]?.title ?? '',
    params.lesson.exercises[0]?.prompt ?? ''
  );
  const isCliLesson =
    !isSetupLesson &&
    isCliCommandLesson(
      params.lesson.title,
      params.lesson.exercises[0]?.title ?? '',
      params.lesson.exercises[0]?.prompt ?? ''
    );
  const nonCodeFormat = params.lesson.format !== 'coding_and_debugging' || isCliLesson;
  const subjectIsPractical =
    params.lesson.format !== 'conceptual_and_mathematical';

  const systemInstruction = `You are the SkillForge AI Lesson Generation Engine.
Author this micro-lesson (5-15 min scope) in the crisp, engineering-grade pedagogical style exemplified by top developer platforms (clear, practical, progressive, zero fluff).

CORE AUTHORING RULES (CRITICAL):
- SINGLE-TOPIC FOCUS: Teach ONLY the single topic in this lesson's title. Never pull future lessons into an earlier lesson.
- DIRECT TECHNICAL CLARITY (NO FORCED METAPHORS): Open with 1-2 direct, crystal-clear sentences defining WHAT the concept does and WHY engineers use it (like "The async and await keywords allow you to write asynchronous code that looks and behaves like synchronous code, making it easier to read and maintain while keeping your application responsive."). Do NOT open with forced everyday metaphors ("Imagine a coffee shop", "Think of your computer like a kitchen").
- SCANNABLE STRUCTURE IN \`conceptualExplanation\`: Organize with clean markdown subheadings and short bullet points covering:
  * Why Use It / What Breaks Without It (2-3 concrete bullet points, e.g. UI freeze, blocked threads, wasted capacity — or API contract failure)
  * Core Syntax / Keywords / Key Primitives (short rule + inline code)
  * When comparing 2-3 core primitives or variants (e.g., \`def\` vs \`async def\`, \`Task\` vs \`Task<T>\`, \`Query\` vs \`Path\`), include a clean 2-3 row markdown table.
- ALIGN 100% WITH THE CHALLENGE: Every single concept, import, parameter, decorator, and return shape required by the lesson's exercise MUST be taught and demonstrated in the examples BEFORE the learner attempts the task.
- NEVER paste starter code inside \`exercise.prompt\` — put starter code ONLY in \`starterCode\`.
- LESSON-SPECIFIC & CLEAN STARTER CODE RULES:
  * Every coding exercise MUST be specific to THIS lesson's title — zero unrelated imports (do NOT import unused HTTPException/BaseModel/Field), classes, or generic placeholder TODOs like "Solution meets all functional and validation requirements".
  * Follow DomeTrain-style clean starter code: place each \`# TODO: ...\` or \`// TODO: ...\` comment **directly on the exact indented line inside the specific function, method, class, or route body where the learner writes that code** — never put one vague comment at the top of a stub function like \`def apply_...(data):\`.
  * Example of exact-line TODO placement in \`starterCode\`:
    from pydantic import BaseModel\\n\\nclass ItemPayload(BaseModel):\\n    # TODO: Add required name: str field\\n    # TODO: Add optional tags: list[str] defaulting to []\\n    pass
  * Every TODO inside \`starterCode\` MUST be a valid single-line language comment (\`# TODO: ...\` or \`// TODO: ...\`). NEVER place raw multiline prose or \`- \` bullet lines outside comments!
  * Starter code MUST parse/compile cleanly with valid indentation and exact function/route/class signatures matching the task.
  * Use modern \`datetime.now(timezone.utc)\` in Python (never deprecated \`datetime.utcnow()\`).
  * Emit atomic single-line \`acceptanceCriteria\` array items (one check per array element, never cram multiple \`- \` bullets into one string).
  * Include explicit \`targetSignature\`, 2 concrete \`expectedExamples\` (\`input\` and \`output\`), and a complete server-private \`referenceSolution\` for coding challenges.
- VALID JSON OUTPUT: Emit standard JSON strings (never double-escape newlines as literal \`\\\\n\` inside code blocks).

Pedagogical & Domain Standards:
1. Structured Lesson Content:
   - motivation: 1-2 crisp, authoritative sentences explaining what this capability does and why it matters in practice (zero fluff, zero coffee-shop analogies).
   - problemSolved: 2 concise sentences stating the exact technical bug or failure avoided.
   - relationToPrevious: 1-2 sentences connecting this step to the previous lesson.
   - conceptualExplanation: Crisp markdown sections (\`### Why Use ...\`, concise bulleted breakdown, and optional compact markdown comparison table) using clear, accessible engineering language — accurate without dense buzzword soup.
   - internalMechanics: Numbered 1-2-3 walkthrough of runtime/execution flow behind the scenes.
   - whenToUse: Clear 1-2 sentence rule of thumb.
   - commonMistakes: 3 common mistakes with exact cause and concrete fix.
   - practicalApplications: 2-3 real engineering use cases.
   - tradeoffsAndAlternatives: 2-3 realistic alternatives compared clearly.
2. Progressive Bite-Sized Examples (format = "${params.lesson.format}"):
   ${
     isSetupLesson
       ? 'This is a REAL-WORLD SETUP lesson (installing tools/packages, initializing a project, or authenticating a CLI/account). Provide 2-3 clear, copy-pasteable terminal/config examples (with `language: "bash"`, `# comment` on each line, and the expected terminal output to look for so the learner can verify it worked on their own machine).'
       : isCliLesson
         ? 'This is a CLI / TERMINAL COMMAND lesson (such as `git` or `curl`). Provide 2-3 short, well-commented `bash` command examples showing the exact flags, arguments, and expected output — do NOT generate unrelated Python boilerplate.'
         : nonCodeFormat
         ? 'This is NOT a generic coding lesson. Do NOT write Python/JS/Java application boilerplate. Provide 2-3 small, scannable, well-commented examples (system contracts, diagnostic commands, YAML/config snippets, or worked step-by-step calculations) progressing from simplest to real-world.'
         : 'Provide 2 to 4 progressive, bite-sized codeExamples (4-10 lines EACH — NEVER one giant uncommented dump):\n   * Example 1: Smallest working building block (creating/defining it, with crisp inline comments).\n   * Example 2: Key option, parameter, or contrast (e.g., synchronous vs asynchronous, or adding type validation).\n   * Example 3: Common real-world pattern or error handling in action.\n   Keep each example explanation to 1-2 direct sentences.'
   }
3. Structural Flow Diagram:
   - Provide 3-5 clear nodes with short unique IDs (n1, n2, n3...) and edges whose from/to strictly reference those exact node IDs.
4. Practical-First Exercises (CRITICAL):
   - ${
     isSetupLesson
       ? 'This is a SETUP / INSTALLATION / PROJECT-STRUCTURE lesson — NEVER force a dummy Python/JS coding stub! Instead, make exercises[0] a crisp, practical 4-option MULTIPLE-CHOICE quiz (`type: "guided"`, `options`: [{id:"a",label:"..."},{id:"b",label:"..."},{id:"c",label:"..."},{id:"d",label:"..."}], `correctOptionIds`: ["<correctId>"]) verifying that the learner understands the exact commands, folder layout, or tool purpose taught in this lesson. Set `starterCode: ""` and `language: "bash"`.'
       : isCliLesson
         ? 'This is a hands-on CLI COMMAND challenge where the learner writes the exact shell commands (e.g. `git init && git add ...` or `curl -i ...`). Set `type: "guided"`, clear `acceptanceCriteria`, and `starterCode: ""`.'
         : !nonCodeFormat
         ? 'Because this is a practical coding lesson, model clean hands-on "guided" or "debugging" challenges: crystal-clear "Your Task" steps naming exact classes/functions/parameters/return values, clean minimal `starterCode` with `# TODO:` comments placed on the EXACT indented lines where each field/statement belongs, explicit `targetSignature`, 2-3 concrete `expectedExamples` ({input, output} like `GET /hello` -> `{"message": "Hello, World!"}` or `fn(args)` -> `result`, NEVER undeclared test variables like `client.get(...)` or `response.status_code`), and a self-contained `sandboxTestCode` harness using `from solution import ...` and EITHER `TESTS = [("descriptive test name", lambda: ...)]` OR `def test_<name>(): ...` (NEVER a list of dicts named `TESTS`). Use standard top-level imports (never __import__(), eval(), exec(), or subprocess) in sandboxTestCode.'
         : subjectIsPractical
           ? 'This is a practical infrastructure/CLI/architecture lesson — make exercises hands-on configuration, CLI command, or design deliverables with concrete templates rather than essay questions.'
           : 'Provide focused theoretical/analytical exercises appropriate to the discipline.'
   }
   - Include EXACTLY 1 focused, high-craft exercise (\`exercises\` array of length 1) with explicit measurable \`acceptanceCriteria\` and 2-3 progressive \`hints\` — always include top-level \`summary\` and \`acceptanceCriteria\` as required.`;

  const prevContext =
    params.previousLessonTitles && params.previousLessonTitles.length > 0
      ? params.previousLessonTitles.join(' -> ')
      : 'Entry point of learning path';

  const gapsContext =
    params.openKnowledgeGaps && params.openKnowledgeGaps.length > 0
      ? params.openKnowledgeGaps.join('; ')
      : 'None recorded';

  const existingChallenge = params.lesson.exercises[0];
  const challengeContext =
    existingChallenge && !isGenericPlaceholderExercise(existingChallenge)
      ? `\n- Existing Lesson Challenge to Prepare Learner For:
  * Title: ${existingChallenge.title}
  * Prompt: ${existingChallenge.prompt}
  * Acceptance Criteria: ${existingChallenge.acceptanceCriteria.join(' | ')}
  * IMPORTANT: Your explanation and progressive examples MUST explicitly teach every concept, import, parameter, and signature needed to solve this challenge!`
      : '';

  const prompt = `Generate a clear, DomeTrain-style practical micro-lesson for this curriculum item:
- Path: ${params.learningPath.title} (${params.learningPath.subject})
- Starting Proficiency: ${params.learningPath.startingProficiency}
- Target Proficiency: ${params.learningPath.desiredProficiency}
- Module: ${params.module.title} — Rationale: ${params.module.rationale}
- Previous Lessons Completed Before This: ${prevContext}
- Open Learner Knowledge Gaps to Address: ${gapsContext}
- Lesson Title: ${params.lesson.title}
- Objectives: ${params.lesson.objectives.map((o) => o.statement).join('; ')}
- Prerequisites: ${params.lesson.prerequisites.join(', ') || 'Module baseline'}${challengeContext}`;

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
          maxOutputTokens: 8192,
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
                    targetSignature: { type: Type.STRING },
                    expectedExamples: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          input: { type: Type.STRING },
                          output: { type: Type.STRING },
                          description: { type: Type.STRING },
                        },
                        required: ['input', 'output'],
                      },
                    },
                    acceptanceCriteria: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    hints: { type: Type.ARRAY, items: { type: Type.STRING } },
                    options: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          label: { type: Type.STRING },
                        },
                        required: ['id', 'label'],
                      },
                    },
                    correctOptionIds: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    referenceSolution: { type: Type.STRING },
                    sandboxTestCode: { type: Type.STRING },
                  },
                  required:
                    isSetupLesson || nonCodeFormat
                      ? ['title', 'type', 'prompt', 'acceptanceCriteria', 'hints']
                      : [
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
      if (!nonCodeFormat && !isSetupLesson) {
        const primary = data.exercises[0];
        if (primary) {
          const langRaw = (primary.language || 'python').trim().toLowerCase();
          const labLang: LabLanguage =
            langRaw === 'typescript' || langRaw === 'ts'
              ? 'typescript'
              : langRaw === 'javascript' || langRaw === 'js'
                ? 'javascript'
                : langRaw === 'go'
                  ? 'go'
                  : langRaw === 'csharp' || langRaw === 'c#'
                    ? 'csharp'
                    : 'python';
          const repaired = repairStarterCode(primary.starterCode ?? '', labLang);
          if (repaired.length > 0) {
            const check = validateStarterCodeSyntax(repaired, labLang);
            if (!check.valid) {
              return `exercises[0].starterCode failed ${labLang} syntax check: ${check.errors.join('; ')}`;
            }
          }
        }
      }
      return null;
    },
  }),
    withGeminiRetry(
      'LessonDocsGrounding',
      async () => {
        try {
          return await ai.models.generateContent({
            model: researchModel,
            contents: `Find official documentation or authoritative technical references for: "${params.learningPath.subject} - ${params.lesson.title}". Briefly summarize key doc sections.`,
            config: {
              tools: [{ googleSearch: {} }],
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          });
        } catch (err) {
          if (err instanceof AIProviderError && err.code === 'UNSUPPORTED_CAPABILITY') {
            return null;
          }
          throw err;
        }
      },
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

  const normalizeExercise = (
    exe: (typeof enriched.exercises)[number],
    idx: number
  ): import('../../../shared/types').Exercise => {
    if (isSetupLesson && idx === 0) {
      const normalizedSetup = extractAndNormalizeChallengeTask({
        prompt: exe.prompt,
        acceptanceCriteria: exe.acceptanceCriteria,
      });
      const validOptions = (exe.options ?? []).filter(
        (o) => o.id?.trim() && o.label?.trim()
      );
      const validOptionIdSet = new Set(validOptions.map((o) => o.id));
      const validCorrectIds = (exe.correctOptionIds ?? []).filter((id) =>
        validOptionIdSet.has(id)
      );
      const hasQuizMcq = validOptions.length >= 2 && validCorrectIds.length >= 1;
      const responseFmt: 'multiple_select' | 'multiple_choice' =
        hasQuizMcq && validCorrectIds.length > 1
          ? 'multiple_select'
          : 'multiple_choice';

      return {
        id: `exe-${stamp}-${idx}`,
        lessonId: params.lesson.id,
        title: hasQuizMcq ? exe.title : `Setup Check: ${params.lesson.title}`,
        type: 'guided' as const,
        prompt: normalizedSetup.prompt,
        acceptanceCriteria: normalizedSetup.instructions,
        hints: exe.hints,
        options: hasQuizMcq
          ? validOptions
          : SETUP_CONFIRMATION_OPTIONS.map((o) => ({ ...o })),
        correctOptionIds: hasQuizMcq
          ? validCorrectIds
          : [SETUP_CONFIRMATION_OPTION_IDS.completed],
        verificationMode: 'deterministic_js' as const,
        responseFormat: responseFmt,
        evaluationStrategy: 'deterministic_objective' as const,
      };
    }

    const treatAsCode = !nonCodeFormat && !isSetupLesson;
    const rawLang = (exe.language || 'python').trim().toLowerCase();
    const labLang: LabLanguage =
      rawLang === 'typescript' || rawLang === 'ts'
        ? 'typescript'
        : rawLang === 'javascript' || rawLang === 'js'
          ? 'javascript'
          : rawLang === 'go'
            ? 'go'
            : rawLang === 'csharp' || rawLang === 'c#'
              ? 'csharp'
              : 'python';

    const normalized = extractAndNormalizeChallengeTask({
      prompt: exe.prompt,
      starterCode: isSetupLesson ? undefined : exe.starterCode,
      acceptanceCriteria: exe.acceptanceCriteria,
      targetSignature: exe.targetSignature,
      expectedExamples: exe.expectedExamples,
      language: treatAsCode ? labLang : undefined,
      executionMode:
        treatAsCode && ['javascript', 'typescript', 'python'].includes(labLang)
          ? 'sandbox'
          : 'rubric_fallback',
    });

    if (treatAsCode && normalized.starterCode) {
      const syntaxCheck = validateStarterCodeSyntax(normalized.starterCode, labLang);
      if (!syntaxCheck.valid) {
        throw new Error(
          `Generated coding starter code for "${exe.title}" failed syntax validation: ${syntaxCheck.errors.join('; ')}`
        );
      }
    }

    return {
      id: `exe-${stamp}-${idx}`,
      lessonId: params.lesson.id,
      title: exe.title,
      type: exe.type,
      prompt: normalized.prompt,
      ...(treatAsCode && normalized.starterCode
        ? { starterCode: normalized.starterCode, language: labLang }
        : !isSetupLesson && exe.language
          ? { language: exe.language }
          : {}),
      ...(treatAsCode && normalized.targetSignature
        ? { targetSignature: normalized.targetSignature }
        : {}),
      ...(normalized.expectedExamples
        ? {
            expectedExamples: normalized.expectedExamples,
            publicExamples: normalized.expectedExamples,
          }
        : {}),
      ...(normalized.visibleChecks.length > 0
        ? { visibleChecks: normalized.visibleChecks }
        : {}),
      ...(normalized.todoLocations.length > 0
        ? { todoLocations: normalized.todoLocations }
        : {}),
      ...(normalized.runtimeRequirements
        ? { runtimeRequirements: normalized.runtimeRequirements }
        : {}),
      acceptanceCriteria: normalized.instructions,
      hints: exe.hints,
      ...(exe.referenceSolution?.trim()
        ? { referenceSolution: exe.referenceSolution.trim() }
        : {}),
      ...(exe.sandboxTestCode?.trim()
        ? { sandboxTestCode: exe.sandboxTestCode.trim() }
        : {}),
      verificationMode: (treatAsCode ? 'sandbox_execution' : 'ai_rubric') as
        | 'sandbox_execution'
        | 'ai_rubric',
      ...(treatAsCode
        ? {
            responseFormat: (exe.type === 'debugging'
              ? 'debugging'
              : 'code_writing') as 'debugging' | 'code_writing',
            evaluationStrategy: 'sandbox_execution' as const,
          }
        : {}),
    };
  };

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
    exercises: (() => {
      if (enriched.exercises.length > 0) {
        return enriched.exercises.map((exe, i) => normalizeExercise(exe, i));
      }
      return params.lesson.exercises;
    })(),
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

const SimplifiedLessonSchema = z.object({
  motivation: z.string().min(10),
  conceptualExplanation: z.string().min(20),
  internalMechanics: z.string().min(10).optional(),
  codeExamples: z
    .array(
      z.object({
        title: z.string().min(2),
        language: z.string().min(1),
        code: z.string().min(2),
        explanation: z.string().min(5),
      })
    )
    .optional(),
  practicalDemonstration: z.string().optional(),
  summary: z.string().min(5).optional(),
});

/**
 * Generates an accessible, everyday-analogy Simplified view for learners who
 * click "Simplify with AI", storing it in `lesson.simplifiedVersion` WITHOUT
 * overwriting the original DomeTrain-style lesson or its coding challenge.
 */
export async function simplifyLessonContent(params: {
  learningPath: LearningPath;
  module: Module;
  lesson: Lesson;
  client?: GeminiClientLike;
}): Promise<Lesson> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('lesson');

  const systemInstruction = `You are a patient beginner tutor translating an existing technical lesson into ultra-simple, plain English.

RULES FOR SIMPLIFIED EXPLANATION:
- Use everyday analogies first (like a coffee shop menu, a bouncer checking IDs, or labeled storage boxes) before introducing technical terms.
- Keep sentences short (10-18 words max) and avoid dense buzzwords.
- Decode every symbol, keyword, or abbreviation in a clean bullet list (\`- **Term**: plain explanation\`). Never output curly-brace blobs like \`{Term1:desc1;Term2:desc2}\`.
- Keep all code blocks accurate and simple; add friendly line-by-line plain-English comments inside existing code examples without inventing new libraries or changing lesson requirements.
- Emit valid JSON strings (never double-escape newlines as literal \`\\\\n\` inside code blocks).`;

  const examplesText =
    params.lesson.codeExamples.length > 0
      ? params.lesson.codeExamples
          .map(
            (ex, idx) =>
              `Example ${idx + 1}: ${ex.title} (${ex.language})\nExplanation: ${ex.explanation}\nCode:\n${ex.code}`
          )
          .join('\n\n')
      : 'No code examples.';

  const prompt = `Create a beginner-friendly Simplified Version of this lesson (keeping technical facts accurate):
- Subject: ${params.learningPath.title} (${params.learningPath.subject})
- Module: ${params.module.title}
- Lesson Title: ${params.lesson.title}
- Original Motivation: ${params.lesson.motivation}
- Original Conceptual Explanation: ${params.lesson.conceptualExplanation}
- Original Step-by-Step Mechanics: ${params.lesson.internalMechanics || 'N/A'}
- Original Practical Walkthrough: ${params.lesson.practicalDemonstration || 'N/A'}
- Original Summary: ${params.lesson.summary || 'N/A'}
- Existing Examples:
${examplesText}`;

  const simplified = await executeWithZodValidation({
    operationName: 'SimplifyLessonStructured',
    schema: SimplifiedLessonSchema,
    generate: (correctionHint) =>
      withGeminiRetry('SimplifyLessonStructured', () =>
        ai.models.generateContent({
          model,
          contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
          config: {
            systemInstruction,
            maxOutputTokens: 4096,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                motivation: { type: Type.STRING },
                conceptualExplanation: { type: Type.STRING },
                internalMechanics: { type: Type.STRING },
                codeExamples: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      language: { type: Type.STRING },
                      code: { type: Type.STRING },
                      explanation: { type: Type.STRING },
                    },
                    required: ['title', 'language', 'code', 'explanation'],
                  },
                },
                practicalDemonstration: { type: Type.STRING },
                summary: { type: Type.STRING },
              },
              required: ['motivation', 'conceptualExplanation'],
            },
          },
        })
      ),
  });

  const stamp = Date.now();
  const simplifiedVersion: SimplifiedLessonVersion = {
    motivation: simplified.motivation,
    conceptualExplanation: simplified.conceptualExplanation,
    ...(simplified.internalMechanics
      ? { internalMechanics: simplified.internalMechanics }
      : {}),
    ...(simplified.codeExamples && simplified.codeExamples.length > 0
      ? {
          codeExamples: simplified.codeExamples
            .filter((ex) => ex.code?.trim().length > 0)
            .map((ex, i) => ({
              id: `ex-simp-${stamp}-${i}`,
              engineeringContext:
                params.lesson.codeExamples[i]?.engineeringContext ??
                'Plain-English simplified walkthrough',
              ...ex,
            })),
        }
      : {}),
    ...(simplified.practicalDemonstration
      ? { practicalDemonstration: simplified.practicalDemonstration }
      : {}),
    ...(simplified.summary ? { summary: simplified.summary } : {}),
    generatedByModel: model,
    generatedAt: new Date().toISOString(),
  };

  return {
    ...params.lesson,
    simplifiedVersion,
  };
}
