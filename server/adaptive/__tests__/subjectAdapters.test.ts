import test from 'node:test';
import assert from 'node:assert/strict';
import type { AdaptiveSubjectFormat, SubjectAdapter } from '../../../shared/types';
import {
  FALLBACK_NON_PROGRAMMING_ADAPTER,
  SubjectAdapterRegistry,
} from '../subjectAdapters';

test('SubjectAdapterRegistry registers all 7 instructional formats and falls back to non-programming default', () => {
  const registry = new SubjectAdapterRegistry();
  const formats = registry.listFormats();

  const expected: AdaptiveSubjectFormat[] = [
    'coding_and_debugging',
    'architecture_and_design',
    'cloud_and_operations',
    'troubleshooting_and_cli',
    'conceptual_and_mathematical',
    'applied_case_and_analysis',
    'creative_and_communication',
  ];

  assert.equal(formats.length, 7);
  for (const fmt of expected) {
    assert.ok(formats.includes(fmt));
    const adapter = registry.getAdapter(fmt);
    assert.equal(adapter.format, fmt);
    if (fmt === 'coding_and_debugging') {
      assert.equal(adapter.isProgrammingDomain, true);
      assert.equal(adapter.supportsExecutableLabs, true);
    } else {
      assert.equal(adapter.isProgrammingDomain, false);
      assert.equal(adapter.supportsExecutableLabs, false);
    }
  }

  const unknown = registry.getAdapter('medical_triage_nonexistent');
  assert.equal(unknown.id, FALLBACK_NON_PROGRAMMING_ADAPTER.id);
  assert.equal(unknown.isProgrammingDomain, false);
  assert.equal(unknown.supportsExecutableLabs, false);
});

test('SubjectAdapterRegistry allows extensible domain adapter overrides cleanly', () => {
  const registry = new SubjectAdapterRegistry();
  const custom: SubjectAdapter = {
    id: 'adapter-custom-legal',
    format: 'applied_case_and_analysis',
    label: 'Statutory & Case Analysis',
    isProgrammingDomain: false,
    preferredPracticeModes: ['issue_spotting', 'precedent_distinction'],
    verificationPreferences: ['ai_rubric'],
    hintLadderStyle: 'scenario_tradeoff',
    prerequisitePolicy: {
      strictOrder: true,
      minPrerequisiteProficiency: 'demonstrated_independently',
      minPrerequisiteConfidence: 70,
      allowSoftRemediationBypass: false,
    },
    supportsExecutableLabs: false,
  };

  registry.register(custom);
  const resolved = registry.getAdapter('applied_case_and_analysis');
  assert.equal(resolved.id, 'adapter-custom-legal');
  assert.equal(resolved.prerequisitePolicy.strictOrder, true);
  assert.equal(resolved.prerequisitePolicy.minPrerequisiteConfidence, 70);
});
