import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSyncCheckCli, resolveSyncCheckTargets } from '../src/cli/voice-sync-check.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('voice:sync-check CLI targeting (--lang)', () => {
  it('parses --lang en, --lang ur, --lang roman-ur, and strips owner prefix from repo', () => {
    expect(parseSyncCheckCli(['WebDesigner786/wasooli', '--lang', 'en'])).toMatchObject({
      repoName: 'wasooli',
      lang: 'en',
      audioPath: undefined,
      srtPath: undefined,
    });
    expect(parseSyncCheckCli(['wasooli', '--lang', 'ur'])).toMatchObject({
      repoName: 'wasooli',
      lang: 'ur',
    });
    expect(parseSyncCheckCli(['wasooli', '--language', 'roman-ur'])).toMatchObject({
      repoName: 'wasooli',
      lang: 'ur',
    });
    expect(parseSyncCheckCli(['wasooli'])).toMatchObject({
      repoName: 'wasooli',
      lang: undefined,
    });
  });

  it('checks strictly the requested language when --lang is passed (even if both en and ur exist)', async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'sync-check-test-'));
    tempDirs.push(mediaDir);

    await mkdir(path.join(mediaDir, 'wasooli', 'en'), { recursive: true });
    await mkdir(path.join(mediaDir, 'wasooli', 'ur'), { recursive: true });
    await writeFile(path.join(mediaDir, 'wasooli', 'en', 'voice.mp3'), 'en');
    await writeFile(path.join(mediaDir, 'wasooli', 'en', 'captions.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHi\n');
    await writeFile(path.join(mediaDir, 'wasooli', 'ur', 'voice.mp3'), 'ur');
    await writeFile(path.join(mediaDir, 'wasooli', 'ur', 'captions.srt'), '1\n00:00:00,000 --> 00:00:01,000\nSalam\n');

    const enOnly = await resolveSyncCheckTargets(mediaDir, 'wasooli', { lang: 'en' });
    expect(enOnly).toHaveLength(1);
    expect(enOnly[0]!.label).toBe('wasooli/en');
    expect(enOnly[0]!.audioPath).toBe(path.join(mediaDir, 'wasooli', 'en', 'voice.mp3'));
    expect(enOnly[0]!.srtPath).toBe(path.join(mediaDir, 'wasooli', 'en', 'captions.srt'));

    const urOnly = await resolveSyncCheckTargets(mediaDir, 'wasooli', { lang: 'ur' });
    expect(urOnly).toHaveLength(1);
    expect(urOnly[0]!.label).toBe('wasooli/ur');
    expect(urOnly[0]!.audioPath).toBe(path.join(mediaDir, 'wasooli', 'ur', 'voice.mp3'));
    expect(urOnly[0]!.srtPath).toBe(path.join(mediaDir, 'wasooli', 'ur', 'captions.srt'));
  });

  it('does NOT fall back to ur when --lang en is requested and only ur exists', async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'sync-check-test-'));
    tempDirs.push(mediaDir);

    await mkdir(path.join(mediaDir, 'wasooli', 'ur'), { recursive: true });
    await writeFile(path.join(mediaDir, 'wasooli', 'ur', 'voice.mp3'), 'ur');
    await writeFile(path.join(mediaDir, 'wasooli', 'ur', 'captions.srt'), '1\n00:00:00,000 --> 00:00:01,000\nSalam\n');

    const targets = await resolveSyncCheckTargets(mediaDir, 'wasooli', { lang: 'en' });
    expect(targets).toHaveLength(1);
    expect(targets[0]!.label).toBe('wasooli/en');
    expect(targets[0]!.audioPath).toBe(path.join(mediaDir, 'wasooli', 'en', 'voice.mp3'));
  });

  it('checks all existing language variants (both en and ur) when --lang is omitted', async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'sync-check-test-'));
    tempDirs.push(mediaDir);

    await mkdir(path.join(mediaDir, 'wasooli', 'en'), { recursive: true });
    await mkdir(path.join(mediaDir, 'wasooli', 'ur'), { recursive: true });
    await writeFile(path.join(mediaDir, 'wasooli', 'en', 'voice.mp3'), 'en');
    await writeFile(path.join(mediaDir, 'wasooli', 'en', 'captions.srt'), 'srt');
    await writeFile(path.join(mediaDir, 'wasooli', 'ur', 'voice.mp3'), 'ur');
    await writeFile(path.join(mediaDir, 'wasooli', 'ur', 'captions.srt'), 'srt');

    const all = await resolveSyncCheckTargets(mediaDir, 'wasooli');
    expect(all.map((t) => t.label)).toEqual(['wasooli/en', 'wasooli/ur']);
  });
});
