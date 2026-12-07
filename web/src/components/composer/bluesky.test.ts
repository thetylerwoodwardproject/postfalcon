import { describe, expect, it } from 'vitest';
import { blueskyPublishProblem } from './bluesky';

const video = { video: true, bytes: 5_000_000, seconds: 30 };
const image = { video: false, bytes: 1000, seconds: null };

describe('blueskyPublishProblem', () => {
  it('allows one short video, images, or nothing', () => {
    expect(blueskyPublishProblem([video], true)).toBeNull();
    expect(blueskyPublishProblem([image, image], true)).toBeNull();
    expect(blueskyPublishProblem([], true)).toBeNull();
  });
  it('ignores media rules when no Bluesky channel is picked', () => {
    expect(blueskyPublishProblem([video, video], false)).toBeNull();
  });
  it('refuses two videos, video plus image, and a video that is too big or long', () => {
    expect(blueskyPublishProblem([video, video], true)).toMatch(/one video/);
    expect(blueskyPublishProblem([video, image], true)).toMatch(/mix/);
    expect(blueskyPublishProblem([{ ...video, bytes: 101 * 1024 * 1024 }], true)).toMatch(/100 MB/);
    expect(blueskyPublishProblem([{ ...video, seconds: 181 }], true)).toMatch(/3 minutes/);
  });
  it('lets a video through when its size or length is unknown', () => {
    expect(blueskyPublishProblem([{ video: true, bytes: null, seconds: null }], true)).toBeNull();
  });
});
