import type { InstructionalFormat, Lesson } from '../../shared/types';

export interface ClassroomPresentation {
  layoutMode: 'continuous' | 'tabbed';
  examplesTabLabel: string;
  formatLabel: string;
  hasCodeExamples: boolean;
  hasDiagram: boolean;
  hasTradeoffs: boolean;
  hasDeepDiveContent: boolean;
}

const FORMAT_LABELS: Record<InstructionalFormat, string> = {
  coding_and_debugging: 'Hands-on Coding',
  architecture_and_design: 'System Architecture',
  cloud_and_operations: 'Cloud & Operations',
  troubleshooting_and_cli: 'Diagnostics & CLI',
  conceptual_and_mathematical: 'Conceptual & Analytical',
};

const EXAMPLES_TAB_LABELS: Record<InstructionalFormat, string> = {
  coding_and_debugging: 'Code & Flow',
  architecture_and_design: 'System Flow & Trade-offs',
  cloud_and_operations: 'Operations & Flow',
  troubleshooting_and_cli: 'Diagnostics & Flow',
  conceptual_and_mathematical: 'Visual Flow & Trade-offs',
};

/**
 * Determines the most natural Classroom reading structure for a lesson's subject
 * format and content density:
 * - Conceptual/mathematical lessons (or lessons without code examples and diagrams)
 *   render as a continuous, distraction-free reading flow rather than fragmented tabs.
 * - Practical engineering lessons with worked code/architecture/trade-off artifacts
 *   use three focused tabs tailored to the instructional format.
 */
export function getClassroomPresentation(lesson: Lesson): ClassroomPresentation {
  const hasCodeExamples = (lesson.codeExamples?.length ?? 0) > 0;
  const hasDiagram = Boolean(lesson.diagram && lesson.diagram.nodes.length > 0);
  const hasTradeoffs = (lesson.tradeoffsAndAlternatives?.length ?? 0) > 0;
  const hasDeepDiveContent = Boolean(
    lesson.internalMechanics?.trim() ||
      lesson.whenToUse?.trim() ||
      (lesson.commonMistakes?.length ?? 0) > 0 ||
      lesson.problemSolved?.trim() ||
      lesson.relationToPrevious?.trim()
  );

  const isConceptual = lesson.format === 'conceptual_and_mathematical';
  const hasInteractiveVisualArtifacts = hasCodeExamples || hasDiagram || hasTradeoffs;

  const layoutMode: 'continuous' | 'tabbed' =
    isConceptual || !hasInteractiveVisualArtifacts ? 'continuous' : 'tabbed';

  return {
    layoutMode,
    examplesTabLabel: EXAMPLES_TAB_LABELS[lesson.format] ?? 'Examples & Flow',
    formatLabel: FORMAT_LABELS[lesson.format] ?? 'Technical Study',
    hasCodeExamples,
    hasDiagram,
    hasTradeoffs,
    hasDeepDiveContent,
  };
}

/**
 * Generates contextual, domain-relevant starter prompts when an AI Mentor
 * conversation is empty so learners can ask useful questions with one click.
 */
export function getMentorSuggestedPrompts(params: {
  subject?: string;
  moduleTitle?: string;
  gapTopics?: string[];
}): string[] {
  const subject = params.subject?.trim();
  const moduleTitle = params.moduleTitle?.trim();
  const firstGap = params.gapTopics?.find((g) => g.trim().length > 0)?.trim();

  const prompts: string[] = [];

  if (firstGap) {
    prompts.push(`Help me diagnose and practice "${firstGap}" with a small scenario.`);
  }

  if (subject && moduleTitle) {
    prompts.push(
      `Walk me through the core mental model behind ${moduleTitle} in ${subject}.`
    );
    prompts.push(
      `What are the most common real-world mistakes engineers make with ${moduleTitle}?`
    );
  } else if (subject) {
    prompts.push(`Explain the foundational principles of ${subject} in simple terms.`);
    prompts.push(
      `Give me a practical challenge to test my understanding of ${subject}.`
    );
  } else {
    prompts.push(
      'Help me break down a complex technical concept step by step.'
    );
    prompts.push(
      'Quiz me with a realistic debugging or design scenario.'
    );
  }

  prompts.push(
    'Compare two practical approaches here and explain when to choose each.'
  );

  return prompts.slice(0, 4);
}

export type LessonExplanationMode = 'original' | 'simplified';

/**
 * Resolves the lesson fields to render based on the active explanation mode
 * without mutating exercises, starter code, or original technical content.
 */
export function resolveDisplayedLessonContent(
  lesson: Lesson,
  mode: LessonExplanationMode
): Lesson {
  if (mode !== 'simplified' || !lesson.simplifiedVersion) {
    return lesson;
  }
  const sim = lesson.simplifiedVersion;
  return {
    ...lesson,
    motivation: sim.motivation?.trim() ? sim.motivation : lesson.motivation,
    conceptualExplanation: sim.conceptualExplanation?.trim()
      ? sim.conceptualExplanation
      : lesson.conceptualExplanation,
    internalMechanics: sim.internalMechanics?.trim()
      ? sim.internalMechanics
      : lesson.internalMechanics,
    codeExamples:
      sim.codeExamples && sim.codeExamples.length > 0
        ? sim.codeExamples
        : lesson.codeExamples,
    practicalDemonstration: sim.practicalDemonstration?.trim()
      ? sim.practicalDemonstration
      : lesson.practicalDemonstration,
    summary: sim.summary?.trim() ? sim.summary : lesson.summary,
  };
}
