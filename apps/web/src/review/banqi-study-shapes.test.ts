// #1446: a Banqi study chapter draws the shapes stored on its moves. The
// chapter that found it ("How I think in banqi") was written by a script, so its
// circles carry no `kind` ({ orig: 'b2', brush: 'green' }), the form
// chapterAnnotations() reads for the embeds; the study board dropped them.
import { STANDARD_BANQI_DEAL } from '@mistboard/game';
import { afterEach, expect, it } from 'vitest';
import { mountBanqiReview } from './banqi-review.js';
import type { TreeReviewHandle } from './tree-review.js';
import type { SerializedTree } from './tree-serialize.js';

const CHAPTER: SerializedTree = {
  version: 1,
  root: {
    children: [
      {
        uci: 'e2e2',
        annotations: {
          shapes: [
            { orig: 'b2', brush: 'green' },
            { orig: 'g3', brush: 'green' },
            { orig: 'c1', dest: 'c3', brush: 'red' },
          ],
        } as unknown as NonNullable<SerializedTree['root']['annotations']>,
        children: [],
      },
    ],
  },
};

const handles: TreeReviewHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.destroy();
  document.body.replaceChildren();
});

it('draws the circles and arrows stored on a chapter move', () => {
  const root = document.createElement('div');
  document.body.append(root);
  handles.push(
    mountBanqiReview(
      root,
      'shapes',
      { deal: STANDARD_BANQI_DEAL, rules: {} },
      {
        ariaLabel: 'Study',
        title: 'Study',
        summary: '',
        moves: [],
        analysis: null,
        initialTree: CHAPTER,
        initialPosition: 'end',
        tablebasePanel: false,
      },
    ),
  );
  const markers = root.querySelector('.xq-live-markers');
  const arrows = root.querySelector('.xq-live-arrows');
  expect(markers?.querySelectorAll('.xq-shape--green').length).toBe(2);
  expect(arrows?.querySelectorAll('.xq-shape--red').length).toBe(1);
});
