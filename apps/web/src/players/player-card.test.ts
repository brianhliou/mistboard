import { describe, expect, it } from 'vitest';
import { latestRating } from './cxa-coverage.js';
import { barPhotoFor, barPhotosCredit, playerBarCard } from './player-card.js';
import { XIANGQIQIPU_PHOTOS } from './xiangqiqipu-photos.js';

const sourced = (slug: string) => {
  const photo = XIANGQIQIPU_PHOTOS.find((p) => p.slug === slug);
  if (!photo) throw new Error(`${slug} has no xiangqiqipu photo`);
  return photo;
};
const cao = { name: '曹岩磊', nameEn: 'Cao Yanlei' };

describe('the photo in a broadcast bar (#1374)', () => {
  it('is the authored one, else xiangqiqipu.com, else none', () => {
    expect(barPhotoFor('tony-fung-ga-zen')?.credit).toBe('Mr.C / Sportsoho');
    expect(barPhotoFor('cao-yanlei')?.src).toBe(sourced('cao-yanlei').photo);
    expect(barPhotoFor('nobody-we-know')).toBeNull();
    expect(barPhotoFor(null)).toBeNull();
  });

  it('is never shown without a credit on record', () => {
    const profiles = (photoCredit?: string) => ({
      someone: { photo: '/x.jpg', ...(photoCredit === undefined ? {} : { photoCredit }) },
    });
    expect(barPhotoFor('someone', profiles('A Photographer'))?.src).toBe('/x.jpg');
    expect(barPhotoFor('someone', profiles())).toBeNull();
    expect(barPhotoFor('someone', profiles('  '))).toBeNull();
  });
});

describe('the credit under a broadcast board (#1374)', () => {
  it('links one xiangqiqipu.com photo to the player there', () => {
    const line = barPhotosCredit(['cao-yanlei', null]);
    expect(line?.textContent).toBe('Photo: 永乐象棋棋谱网');
    expect(line?.querySelector('a')?.getAttribute('href')).toBe(sourced('cao-yanlei').sourceUrl);
  });

  it('gives two of them one credit, linked to the site', () => {
    const line = barPhotosCredit(['cao-yanlei', 'jin-bo']);
    expect(line?.textContent).toBe('Photos: 永乐象棋棋谱网');
    expect([...(line?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))).toEqual([
      'https://www.xiangqiqipu.com/',
    ]);
  });

  it('names each source when the two photos differ', () => {
    const line = barPhotosCredit(['tony-fung-ga-zen', 'cao-yanlei']);
    expect(line?.textContent).toBe('Photo: Mr.C / Sportsoho · Photo: 永乐象棋棋谱网');
    expect(line?.querySelectorAll('a')).toHaveLength(1);
  });

  it('is absent when neither side has a photo', () => {
    expect(barPhotosCredit(['nobody-we-know', undefined])).toBeNull();
  });
});

describe('a player in a broadcast bar (#1374)', () => {
  it('shows the photo, title and the rating their page shows', () => {
    const card = playerBarCard(cao, 'cao-yanlei');
    expect(card.name).toBe('Cao Yanlei');
    expect(card.portrait.getAttribute('src')).toBe(sourced('cao-yanlei').photo);
    expect(card.title?.textContent).toBe('NM');
    expect(card.rating?.textContent).toBe(String(latestRating('曹岩磊')));
  });

  it('falls back to the surname tile and leaves out what we do not have', () => {
    const card = playerBarCard({ name: '无名氏', nameEn: 'Wu Mingshi' }, null);
    expect(card.portrait.classList).toContain('xqp-avatar-tile');
    expect(card.portrait.textContent).toBe('无');
    expect(card.title).toBeNull();
    expect(card.rating).toBeNull();
  });
});
