import { describe, expect, it } from 'vitest';

import { stopReasonText } from './stop-reason';

describe('stopReasonText', () => {
  it('names a spent daily quota, the way the Clef run stopped', () => {
    expect(
      stopReasonText(
        'Clef refused the request with 429: Clef -> 429 : AiError: AiError: you have used up your daily free allocation of 10,000 neurons',
      ),
    ).toBe("the model's daily quota ran out");
  });

  it('names a plain rate limit', () => {
    expect(stopReasonText('OpenRouter answered 429 Too Many Requests')).toBe(
      'the model provider rate-limited it',
    );
  });

  it('keeps the first clause of anything else, capped', () => {
    expect(stopReasonText('engine crashed: worker 3 exited with code 1')).toBe('engine crashed');
    expect(stopReasonText('x'.repeat(200))).toHaveLength(80);
  });
});
