import type { Lesson } from '../../shared/types';

export interface LessonQualityReport {
  lessonId: string;
  lessonTitle: string;
  format: string;
  score: number; // 0..100
  passed: boolean;
  checks: {
    hasMotivation: boolean;
    hasProblemSolved: boolean;
    hasRelationToPrevious: boolean;
    hasSubstantiveMechanics: boolean;
    hasWhenToUse: boolean;
    hasCommonMistakes: boolean;
    hasPracticalApplications: boolean;
    hasTradeoffs: boolean;
    hasValidDiagram: boolean;
    hasExamplesOrDemonstration: boolean;
    hasExercisesWithCriteriaAndHints: boolean;
    disciplineAdapted: boolean;
  };
  issues: string[];
}

export function evaluateLessonQuality(
  lesson: Lesson,
  expectNonProgramming = false
): LessonQualityReport {
  const issues: string[] = [];

  const hasMotivation = (lesson.motivation?.trim().length ?? 0) >= 30;
  if (!hasMotivation) issues.push('Missing or shallow motivation');

  const hasProblemSolved = (lesson.problemSolved?.trim().length ?? 0) >= 20;
  if (!hasProblemSolved) issues.push('Missing problemSolved explanation');

  const hasRelationToPrevious = (lesson.relationToPrevious?.trim().length ?? 0) >= 15;
  if (!hasRelationToPrevious) issues.push('Missing relationToPrevious continuity');

  const hasSubstantiveMechanics =
    (lesson.conceptualExplanation?.trim().length ?? 0) >= 50 &&
    (lesson.internalMechanics?.trim().length ?? 0) >= 60;
  if (!hasSubstantiveMechanics) {
    issues.push('Shallow conceptualExplanation or internalMechanics');
  }

  const hasWhenToUse = (lesson.whenToUse?.trim().length ?? 0) >= 20;
  if (!hasWhenToUse) issues.push('Missing whenToUse guidance');

  const hasCommonMistakes = (lesson.commonMistakes?.length ?? 0) >= 2;
  if (!hasCommonMistakes) issues.push('Fewer than 2 commonMistakes listed');

  const hasPracticalApplications =
    (lesson.practicalApplications?.length ?? 0) >= 2;
  if (!hasPracticalApplications) {
    issues.push('Fewer than 2 practicalApplications listed');
  }

  const hasTradeoffs = (lesson.tradeoffsAndAlternatives?.length ?? 0) >= 2;
  if (!hasTradeoffs) issues.push('Fewer than 2 tradeoffsAndAlternatives entries');

  const nodeIds = new Set((lesson.diagram?.nodes ?? []).map((n) => n.id));
  const hasValidDiagram =
    Boolean(lesson.diagram) &&
    (lesson.diagram?.nodes.length ?? 0) >= 3 &&
    (lesson.diagram?.edges.length ?? 0) >= 2 &&
    (lesson.diagram?.edges ?? []).every(
      (e) => nodeIds.has(e.from) && nodeIds.has(e.to)
    );
  if (!hasValidDiagram) issues.push('Diagram missing nodes or has dangling edges');

  const hasExamplesOrDemonstration =
    (lesson.practicalDemonstration?.trim().length ?? 0) >= 30 &&
    (lesson.codeExamples?.length ?? 0) >= 1;
  if (!hasExamplesOrDemonstration) {
    issues.push('Missing practicalDemonstration or applied example artifact');
  }

  const hasExercisesWithCriteriaAndHints =
    (lesson.exercises?.length ?? 0) >= 1 &&
    lesson.exercises.every(
      (e) =>
        e.prompt.trim().length >= 20 &&
        e.acceptanceCriteria.length >= 1 &&
        e.hints.length >= 1
    );
  if (!hasExercisesWithCriteriaAndHints) {
    issues.push('Exercises missing prompt, acceptanceCriteria, or hints');
  }

  const combinedCode = (lesson.codeExamples ?? [])
    .map((e) => `${e.language} ${e.code}`)
    .join(' ');
  const hasAppBoilerplate =
    lesson.format === 'coding_and_debugging' ||
    /\b(function\s+\w+|class\s+\w+|public\s+class|def\s+\w+\(|console\.log\()/.test(
      combinedCode
    );
  const disciplineAdapted = expectNonProgramming ? !hasAppBoilerplate : true;
  if (!disciplineAdapted) {
    issues.push('Non-programming lesson contains programming boilerplate');
  }

  const checks = {
    hasMotivation,
    hasProblemSolved,
    hasRelationToPrevious,
    hasSubstantiveMechanics,
    hasWhenToUse,
    hasCommonMistakes,
    hasPracticalApplications,
    hasTradeoffs,
    hasValidDiagram,
    hasExamplesOrDemonstration,
    hasExercisesWithCriteriaAndHints,
    disciplineAdapted,
  };

  const weights: [boolean, number][] = [
    [hasMotivation, 8],
    [hasProblemSolved, 8],
    [hasRelationToPrevious, 7],
    [hasSubstantiveMechanics, 14],
    [hasWhenToUse, 7],
    [hasCommonMistakes, 8],
    [hasPracticalApplications, 8],
    [hasTradeoffs, 9],
    [hasValidDiagram, 9],
    [hasExamplesOrDemonstration, 8],
    [hasExercisesWithCriteriaAndHints, 8],
    [disciplineAdapted, 6],
  ];

  const score = weights.reduce((sum, [ok, pts]) => sum + (ok ? pts : 0), 0);
  const passed =
    score >= 80 &&
    hasSubstantiveMechanics &&
    hasExercisesWithCriteriaAndHints &&
    disciplineAdapted;

  return {
    lessonId: lesson.id,
    lessonTitle: lesson.title,
    format: lesson.format,
    score,
    passed,
    checks,
    issues,
  };
}
