import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { StatusBadge, StatusBanner } from './StatusBadge';

afterEach(cleanup);

describe('status badge', () => {
  it('shows short sentences as they are', () => {
    render(<StatusBadge status={{ kind: 'online', pending: 0 }} />);
    expect(screen.getByRole('status').textContent).toBe('Online');
  });

  it('keeps long sentences out of the bar but gives them to screen readers and the banner', () => {
    const offline = { kind: 'offline', pending: 2, retryInMs: 500 } as const;
    render(
      <>
        <StatusBadge status={offline} />
        <StatusBanner status={offline} />
      </>,
    );
    const badge = screen.getByRole('status');
    expect(badge.querySelector('[aria-hidden="true"]')?.textContent).toBe('Offline');
    expect(badge.querySelector('.visually-hidden')?.textContent).toMatch(/^You're offline/);
    expect(badge.getAttribute('title')).toMatch(/^You're offline/);
    expect(document.querySelector('.status-banner')?.textContent).toMatch(/^You're offline/);
  });

  it('has no banner while online', () => {
    render(<StatusBanner status={{ kind: 'online', pending: 0 }} />);
    expect(document.querySelector('.status-banner')).toBeNull();
  });
});
