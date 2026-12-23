import { expect, it } from 'vitest';
import { reviewStops } from './reviewNav';

it('puts changes that fit on one screen in one stop', () => {
  expect(reviewStops([], 800)).toEqual([]);
  expect(reviewStops([50, 60, 400, 706], 800)).toEqual([0]); // 800 − 96 above − 48 below = 656 from the first
  expect(reviewStops([50, 707, 900, 2000], 800)).toEqual([0, 1, 3]);
});
it('keeps every distinct position when there is no layout height', () => {
  expect(reviewStops([0, 0, 10], 0)).toEqual([0, 2]);
});
