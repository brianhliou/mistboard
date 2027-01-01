import { describe, expect, it } from 'vitest';
import { t } from '../i18n/catalog.js';
import { analysisJobFailure, analysisJobLabel } from './analysis-job-status.js';

describe('analysisJobLabel', () => {
  it('shows no count for a running job that reports no progress, as a fog review does', () => {
    const label = analysisJobLabel({ status: 'pending', state: 'running' });
    expect(label).toBe(t('replay.analysingWholeGame'));
    expect(label).not.toMatch(/\d/);
  });

  it('shows the count when the server reports one', () => {
    const progress = { phase: 'analysis' as const, completed: 7, total: 20 };
    expect(analysisJobLabel({ status: 'pending', state: 'running', progress })).toBe(
      t('replay.positionsProgress', { done: 7, total: 20 }),
    );
  });
});

describe('analysisJobFailure', () => {
  it('says a job was lost only for a job the page was following', () => {
    expect(analysisJobFailure(new Error('analysis_request_failed_job_lost'))).toBe(
      t('replay.analysisJobLost'),
    );
    expect(analysisJobFailure(new Error('analysis_request_failed_404'))).toBe(
      t('replay.analysisConnectionLost'),
    );
  });
});
