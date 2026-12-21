import type {
  EnrichmentErrorCategory,
  Lesson,
  LessonEnrichmentStatusItem,
  LessonPreparationState,
  PathEnrichmentStatusResponse,
} from '../../shared/types';

export type ChallengePanelState = 'ready' | 'preparing' | 'queued' | 'failed';

export function resolveChallengePanelState(params: {
  isPendingOutline: boolean;
  prepState?: LessonPreparationState;
  hasLocalFailure?: boolean;
}): ChallengePanelState {
  if (!params.isPendingOutline) return 'ready';
  if (params.prepState === 'failed' || params.hasLocalFailure) return 'failed';
  if (params.prepState === 'queued') return 'queued';
  return 'preparing';
}

export interface EnrichmentFailurePresentation {
  category: EnrichmentErrorCategory;
  badge: string;
  title: string;
  detail: string;
}

export function isLessonPendingExpansion(lesson: Lesson | undefined): boolean {
  return Boolean(lesson && lesson.generatedByModel === 'outline_pending_expansion');
}

/**
 * Determines whether Classroom should fire a prioritize request when opening
 * an outline-only lesson. Failed jobs and already-attempted lesson IDs NEVER
 * trigger automatic retries across renders or workspace refreshes.
 */
export function shouldAutoPrioritizeLesson(params: {
  lesson: Lesson | undefined;
  statusLoadedForPath: boolean;
  statusItem?: LessonEnrichmentStatusItem;
  alreadyAttemptedIds: ReadonlySet<string>;
  localFailedLessonIds?: ReadonlySet<string>;
}): boolean {
  const {
    lesson,
    statusLoadedForPath,
    statusItem,
    alreadyAttemptedIds,
    localFailedLessonIds,
  } = params;
  if (!lesson || !isLessonPendingExpansion(lesson)) return false;
  if (!statusLoadedForPath) return false;
  if (localFailedLessonIds?.has(lesson.id)) return false;
  if (alreadyAttemptedIds.has(lesson.id)) return false;
  if (
    statusItem &&
    (statusItem.state === 'failed' ||
      statusItem.state === 'processing' ||
      statusItem.state === 'ready' ||
      (statusItem.state === 'queued' && (statusItem.priority ?? 0) >= 1_000))
  ) {
    return false;
  }
  return true;
}

export function shouldPollEnrichmentStatus(
  status: PathEnrichmentStatusResponse | null
): boolean {
  if (!status) return false;
  return status.counts.processing > 0 || status.counts.queued > 0;
}

export function formatEnrichmentAttemptDetail(
  item: LessonEnrichmentStatusItem | undefined
): string | null {
  if (!item) return null;
  if (item.state !== 'processing' && item.state !== 'queued') return null;
  const hasRetryContext =
    (item.attemptCount ?? 0) > 1 || Boolean(item.errorMessage?.trim());
  if (!hasRetryContext) return null;
  const rawErr = item.errorMessage?.trim() ?? '';
  const trimmedErr =
    rawErr.length > 140 ? `${rawErr.slice(0, 140).trimEnd()}…` : rawErr;
  const attemptLabel = `Attempt ${item.attemptCount ?? 1}/${item.maxAttempts ?? 3}`;
  return trimmedErr ? `${attemptLabel} · Previous attempt: ${trimmedErr}` : attemptLabel;
}

export function formatEnrichmentFailureBanner(input: {
  errorMessage?: string | null;
  errorCategory?: EnrichmentErrorCategory | null;
  errorCode?: string | null;
}): EnrichmentFailurePresentation {
  const category: EnrichmentErrorCategory =
    input.errorCategory ?? inferCategoryFromMessage(input.errorMessage, input.errorCode);
  const rawMessage =
    input.errorMessage?.trim() || 'Lesson preparation encountered an unexpected error.';

  switch (category) {
    case 'rate_limit':
      return {
        category,
        badge: 'Rate Limited',
        title: 'AI provider rate limit or quota pause',
        detail: rawMessage,
      };
    case 'invalid_structured_output':
      return {
        category,
        badge: 'Invalid Output',
        title: 'AI response failed lesson structure validation',
        detail: rawMessage,
      };
    case 'provider_error':
      return {
        category,
        badge: 'Provider Error',
        title: 'AI provider configuration or upstream failure',
        detail: rawMessage,
      };
    default:
      return {
        category: 'server_error',
        badge: 'Server Error',
        title: 'Lesson preparation failed on the server',
        detail: rawMessage,
      };
  }
}

function inferCategoryFromMessage(
  msg?: string | null,
  code?: string | null
): EnrichmentErrorCategory {
  if (code === 'RATE_LIMITED' || code === 'QUOTA_EXCEEDED') return 'rate_limit';
  if (code === 'INVALID_JSON' || code === 'INVALID_AI_OUTPUT') {
    return 'invalid_structured_output';
  }
  if (
    code === 'MISSING_API_KEY' ||
    code === 'INVALID_API_KEY' ||
    code === 'MODEL_NOT_FOUND' ||
    code === 'UNSUPPORTED_CAPABILITY' ||
    code === 'PROVIDER_NOT_CONFIGURED' ||
    code === 'TIMEOUT' ||
    code === 'UPSTREAM_ERROR'
  ) {
    return 'provider_error';
  }
  const lower = (msg ?? '').toLowerCase();
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('quota')) {
    return 'rate_limit';
  }
  if (lower.includes('structured output') || lower.includes('malformed json')) {
    return 'invalid_structured_output';
  }
  if (lower.includes('api key') || lower.includes('provider') || lower.includes('timeout')) {
    return 'provider_error';
  }
  return 'server_error';
}
