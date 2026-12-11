import { describe, expect, it } from 'vitest';
import { latestRating } from './cxa-coverage.js';
import { barPhotoFor, playerBarCard } from './player-card.js';
import { PLAYER_PROFILES } from './profiles.js';
import { XIANGQIQIPU_PHOTOS } from './xiangqiqipu-photos.js';

const sourced = (slug: string) => {
  const photo = XIANGQIQIPU_PHOTOS.find((p) => p.slug === slug);
  if (!photo) throw new Error(`${slug} has no xiangqiqipu photo`);
  return photo;
};
const cao = { name: '曹岩磊', nameEn: 'Cao Yanlei' };

describe('the photo in a broadcast bar (#1374)', () => {
  it('is the authored one, else xiangqiqipu.com, else none', () => {
    expect(barPhotoFor('tony-fung-ga-zen')).toBe(PLAYER_PROFILES['tony-fung-ga-zen']?.photo);
    expect(barPhotoFor('cao-yanlei')).toBe(sourced('cao-yanlei').photo);
    expect(barPhotoFor('nobody-we-know')).toBeNull();
    expect(barPhotoFor(null)).toBeNull();
  });

  it('is never shown without a credit on record', () => {
    const profiles = (photoCredit?: string) => ({
      someone: { photo: '/x.jpg', ...(photoCredit === undefined ? {} : { photoCredit }) },
    });
    expect(barPhotoFor('someone', profiles('A Photographer'))).toBe('/x.jpg');
    expect(barPhotoFor('someone', profiles())).toBeNull();
    expect(barPhotoFor('someone', profiles('  '))).toBeNull();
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
