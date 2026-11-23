import type { AdaptiveSubjectFormat, SubjectAdapter } from '../../shared/types';

export const DEFAULT_SUBJECT_ADAPTERS: readonly SubjectAdapter[] = [
  {
    id: 'adapter-coding-and-debugging',
    format: 'coding_and_debugging',
    label: 'Coding & Debugging',
    isProgrammingDomain: true,
    preferredPracticeModes: [
      'executable_sandbox_lab',
      'bug_isolation',
      'code_implementation',
    ],
    verificationPreferences: ['sandbox_execution', 'ai_rubric', 'deterministic'],
    hintLadderStyle: 'socratic_trace',
    prerequisitePolicy: {
      strictOrder: true,
      minPrerequisiteProficiency: 'demonstrated_with_assistance',
      minPrerequisiteConfidence: 60,
      allowSoftRemediationBypass: false,
    },
    supportsExecutableLabs: true,
  },
  {
    id: 'adapter-architecture-and-design',
    format: 'architecture_and_design',
    label: 'Architecture & Systems Design',
    isProgrammingDomain: false,
    preferredPracticeModes: [
      'tradeoff_analysis',
      'failure_mode_walkthrough',
      'system_design_critique',
    ],
    verificationPreferences: ['ai_rubric', 'deterministic'],
    hintLadderStyle: 'scenario_tradeoff',
    prerequisitePolicy: {
      strictOrder: true,
      minPrerequisiteProficiency: 'demonstrated_with_assistance',
      minPrerequisiteConfidence: 60,
      allowSoftRemediationBypass: false,
    },
    supportsExecutableLabs: false,
  },
  {
    id: 'adapter-cloud-and-operations',
    format: 'cloud_and_operations',
    label: 'Cloud & Operations',
    isProgrammingDomain: false,
    preferredPracticeModes: [
      'incident_runbook',
      'iam_and_network_diagnosis',
      'capacity_planning',
    ],
    verificationPreferences: ['ai_rubric', 'deterministic'],
    hintLadderStyle: 'diagnostic_steps',
    prerequisitePolicy: {
      strictOrder: true,
      minPrerequisiteProficiency: 'demonstrated_with_assistance',
      minPrerequisiteConfidence: 60,
      allowSoftRemediationBypass: false,
    },
    supportsExecutableLabs: false,
  },
  {
    id: 'adapter-troubleshooting-and-cli',
    format: 'troubleshooting_and_cli',
    label: 'Troubleshooting & Diagnostics',
    isProgrammingDomain: false,
    preferredPracticeModes: [
      'log_triage',
      'hypothesis_elimination',
      'root_cause_verification',
    ],
    verificationPreferences: ['ai_rubric', 'deterministic'],
    hintLadderStyle: 'diagnostic_steps',
    prerequisitePolicy: {
      strictOrder: true,
      minPrerequisiteProficiency: 'practising',
      minPrerequisiteConfidence: 55,
      allowSoftRemediationBypass: true,
    },
    supportsExecutableLabs: false,
  },
  {
    id: 'adapter-conceptual-and-mathematical',
    format: 'conceptual_and_mathematical',
    label: 'Conceptual & Mathematical Reasoning',
    isProgrammingDomain: false,
    preferredPracticeModes: [
      'worked_proof',
      'formal_derivation',
      'counterexample_generation',
    ],
    verificationPreferences: ['ai_rubric', 'deterministic'],
    hintLadderStyle: 'first_principles',
    prerequisitePolicy: {
      strictOrder: true,
      minPrerequisiteProficiency: 'demonstrated_independently',
      minPrerequisiteConfidence: 65,
      allowSoftRemediationBypass: false,
    },
    supportsExecutableLabs: false,
  },
  {
    id: 'adapter-applied-case-and-analysis',
    format: 'applied_case_and_analysis',
    label: 'Applied Case Study & Domain Analysis',
    isProgrammingDomain: false,
    preferredPracticeModes: [
      'case_diagnosis',
      'decision_memo',
      'evidence_synthesis',
    ],
    verificationPreferences: ['ai_rubric', 'deterministic'],
    hintLadderStyle: 'scenario_tradeoff',
    prerequisitePolicy: {
      strictOrder: false,
      minPrerequisiteProficiency: 'practising',
      minPrerequisiteConfidence: 55,
      allowSoftRemediationBypass: true,
    },
    supportsExecutableLabs: false,
  },
  {
    id: 'adapter-creative-and-communication',
    format: 'creative_and_communication',
    label: 'Applied Communication & Critique',
    isProgrammingDomain: false,
    preferredPracticeModes: [
      'structured_critique',
      'audience_adaptation',
      'iterative_revision',
    ],
    verificationPreferences: ['ai_rubric'],
    hintLadderStyle: 'scenario_tradeoff',
    prerequisitePolicy: {
      strictOrder: false,
      minPrerequisiteProficiency: 'practising',
      minPrerequisiteConfidence: 50,
      allowSoftRemediationBypass: true,
    },
    supportsExecutableLabs: false,
  },
];

export const FALLBACK_NON_PROGRAMMING_ADAPTER: Readonly<SubjectAdapter> = {
  id: 'adapter-general-domain-default',
  format: 'applied_case_and_analysis',
  label: 'General Non-Programming Domain Default',
  isProgrammingDomain: false,
  preferredPracticeModes: [
    'structured_explanation',
    'scenario_application',
    'worked_example_variation',
  ],
  verificationPreferences: ['ai_rubric', 'deterministic'],
  hintLadderStyle: 'first_principles',
  prerequisitePolicy: {
    strictOrder: true,
    minPrerequisiteProficiency: 'demonstrated_with_assistance',
    minPrerequisiteConfidence: 60,
    allowSoftRemediationBypass: false,
  },
  supportsExecutableLabs: false,
};

export class SubjectAdapterRegistry {
  private readonly adapters = new Map<AdaptiveSubjectFormat, SubjectAdapter>();

  constructor(initialAdapters: readonly SubjectAdapter[] = DEFAULT_SUBJECT_ADAPTERS) {
    for (const adapter of initialAdapters) {
      this.adapters.set(adapter.format, adapter);
    }
  }

  register(adapter: SubjectAdapter): void {
    this.adapters.set(adapter.format, adapter);
  }

  getAdapter(format?: AdaptiveSubjectFormat | string | null): SubjectAdapter {
    if (format && this.adapters.has(format as AdaptiveSubjectFormat)) {
      return this.adapters.get(format as AdaptiveSubjectFormat)!;
    }
    return FALLBACK_NON_PROGRAMMING_ADAPTER;
  }

  listFormats(): AdaptiveSubjectFormat[] {
    return Array.from(this.adapters.keys());
  }
}

export const defaultSubjectAdapterRegistry = new SubjectAdapterRegistry();
