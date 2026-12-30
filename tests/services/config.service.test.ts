/**
 * Component: Configuration Service Tests
 * Documentation: documentation/backend/services/config.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';
import { DEFAULT_AUDIBLE_REGION } from '@/lib/types/audible';

const prismaMock = createPrismaMock();

const encryptionMock = vi.hoisted(() => ({
  encrypt: vi.fn((value: string) => `enc:${value}`),
  decrypt: vi.fn((value: string) => value.replace('enc:', '')),
}));

vi.mock('@/lib/db', () => ({
  prisma: prismaMock,
}));

vi.mock('@/lib/services/encryption.service', () => ({
  getEncryptionService: () => encryptionMock,
}));

describe('ConfigurationService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('decrypts encrypted values on get', async () => {
    prismaMock.configuration.findUnique.mockResolvedValue({
      key: 'plex.auth_token',
      value: 'enc:secret',
      encrypted: true,
    });

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    const value = await service.get('plex.auth_token');

    expect(value).toBe('secret');
    expect(encryptionMock.decrypt).toHaveBeenCalledWith('enc:secret');
  });

  it('caches values for subsequent get calls', async () => {
    prismaMock.configuration.findUnique.mockResolvedValue({
      key: 'system.log_level',
      value: 'info',
      encrypted: false,
    });

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();

    const first = await service.get('system.log_level');
    const second = await service.get('system.log_level');

    expect(first).toBe('info');
    expect(second).toBe('info');
    expect(prismaMock.configuration.findUnique).toHaveBeenCalledTimes(1);
  });

  it('encrypts values when setting encrypted config', async () => {
    prismaMock.configuration.upsert.mockResolvedValue({});

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();

    await service.setMany([
      { key: 'plex.auth_token', value: 'secret', encrypted: true },
    ]);

    expect(encryptionMock.encrypt).toHaveBeenCalledWith('secret');
    expect(prismaMock.configuration.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          value: 'enc:secret',
          encrypted: true,
        }),
      })
    );
  });

  it('writes setManyAtomic updates in one transaction, encrypting where asked', async () => {
    prismaMock.configuration.upsert.mockImplementation((args: unknown) => args);
    prismaMock.$transaction.mockResolvedValue([]);

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();

    await service.setManyAtomic([
      { key: 'oidc.client_secret', value: 'secret', encrypted: true },
      { key: 'oidc.issuer_url', value: 'https://auth.example' },
    ]);

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    const writes = prismaMock.$transaction.mock.calls[0][0];
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ where: { key: 'oidc.client_secret' }, create: { value: 'enc:secret', encrypted: true } });
    expect(writes[1]).toMatchObject({ where: { key: 'oidc.issuer_url' }, create: { value: 'https://auth.example', encrypted: false } });
  });

  it('rethrows when the setManyAtomic transaction fails', async () => {
    prismaMock.configuration.upsert.mockImplementation((args: unknown) => args);
    prismaMock.$transaction.mockRejectedValue(new Error('deadlock'));

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();

    await expect(service.setManyAtomic([{ key: 'a', value: '1' }])).rejects.toThrow('deadlock');
  });

  it('returns default Audible region when not configured', async () => {
    prismaMock.configuration.findUnique.mockResolvedValue(null);

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    const region = await service.getAudibleRegion();

    expect(region).toBe(DEFAULT_AUDIBLE_REGION);
  });

  it.each([
    ['absent', false, null],
    ['"false"', false, { key: 'audible.language_filter', value: 'false', encrypted: false }],
    ['"true"', true, { key: 'audible.language_filter', value: 'true', encrypted: false }],
  ])('reads the Audible language filter: key %s -> %s', async (_label, expected, row) => {
    prismaMock.configuration.findUnique.mockResolvedValue(row);

    const { ConfigurationService } = await import('@/lib/services/config.service');
    expect(await new ConfigurationService().getAudibleLanguageFilter()).toBe(expected);
  });

  it('returns decrypted values for a category', async () => {
    prismaMock.configuration.findMany.mockResolvedValue([
      {
        key: 'plex.token',
        value: 'enc:secret',
        encrypted: true,
        description: 'Plex token',
      },
    ]);

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    const category = await service.getCategory('plex');

    expect(category['plex.token'].value).toBe('secret');
    expect(category['plex.token'].encrypted).toBe(true);
  });

  it('masks encrypted values when listing all config', async () => {
    prismaMock.configuration.findMany.mockResolvedValue([
      {
        key: 'plex.token',
        value: 'secret',
        encrypted: true,
        category: 'plex',
        description: 'Plex token',
      },
    ]);

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    const all = await service.getAll();

    expect(all['plex.token'].value).toBe('***ENCRYPTED***');
    expect(all['plex.token'].category).toBe('plex');
  });

  it('defaults backend mode to plex when unset', async () => {
    prismaMock.configuration.findUnique.mockResolvedValue(null);

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    const mode = await service.getBackendMode();

    expect(mode).toBe('plex');
  });

  it('returns true when audiobookshelf mode is enabled', async () => {
    prismaMock.configuration.findUnique.mockResolvedValue({
      key: 'system.backend_mode',
      value: 'audiobookshelf',
      encrypted: false,
    });

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    const enabled = await service.isAudiobookshelfMode();

    expect(enabled).toBe(true);
  });

  it('builds Plex config from stored keys', async () => {
    prismaMock.configuration.findUnique.mockImplementation(async ({ where: { key } }) => {
      const values: Record<string, string> = {
        plex_url: 'http://plex',
        plex_token: 'token',
        plex_audiobook_library_id: 'lib-1',
        plex_machine_identifier: 'machine',
      };
      return values[key]
        ? { key, value: values[key], encrypted: false }
        : null;
    });

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    const plexConfig = await service.getPlexConfig();

    expect(plexConfig).toEqual({
      serverUrl: 'http://plex',
      authToken: 'token',
      libraryId: 'lib-1',
      machineIdentifier: 'machine',
    });
  });

  it('clears cached entries when requested', async () => {
    prismaMock.configuration.findUnique.mockResolvedValue({
      key: 'system.log_level',
      value: 'info',
      encrypted: false,
    });

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();

    const first = await service.get('system.log_level');
    prismaMock.configuration.findUnique.mockResolvedValue({
      key: 'system.log_level',
      value: 'debug',
      encrypted: false,
    });

    const cached = await service.get('system.log_level');
    service.clearCache('system.log_level');
    const updated = await service.get('system.log_level');

    expect(first).toBe('info');
    expect(cached).toBe('info');
    expect(updated).toBe('debug');
  });

  it('throws when setting configuration fails', async () => {
    prismaMock.configuration.upsert.mockRejectedValue(new Error('db failed'));

    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();

    await expect(
      service.setMany([{ key: 'system.test', value: '1' }])
    ).rejects.toThrow('db failed');
  });
});

describe('ConfigurationService — Audiobookshelf library IDs (multi-library)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const mockConfig = (values: Record<string, string>) => {
    const all: Record<string, string> = { 'system.backend_mode': 'audiobookshelf', ...values };
    prismaMock.configuration.findUnique.mockImplementation((args: { where: { key: string } }) => {
      const key = args.where.key;
      return Promise.resolve(
        key in all ? { key, value: all[key], encrypted: false } : null
      );
    });
  };

  it('returns the multi-library list when audiobookshelf.library_ids is set', async () => {
    mockConfig({ 'audiobookshelf.library_ids': JSON.stringify(['en-id', 'de-id', 'kids-id']) });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const ids = await new ConfigurationService().getAudiobookshelfLibraryIds();
    expect(ids).toEqual(['en-id', 'de-id', 'kids-id']);
  });

  it('falls back to the legacy single library_id for back-compat', async () => {
    mockConfig({ 'audiobookshelf.library_id': 'legacy-en-id' });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const ids = await new ConfigurationService().getAudiobookshelfLibraryIds();
    expect(ids).toEqual(['legacy-en-id']);
  });

  it('returns an empty array when neither key is configured', async () => {
    mockConfig({});
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const ids = await new ConfigurationService().getAudiobookshelfLibraryIds();
    expect(ids).toEqual([]);
  });

  it('falls back to the legacy id when the list value is malformed JSON', async () => {
    mockConfig({
      'audiobookshelf.library_ids': 'not-json',
      'audiobookshelf.library_id': 'legacy-en-id',
    });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const ids = await new ConfigurationService().getAudiobookshelfLibraryIds();
    expect(ids).toEqual(['legacy-en-id']);
  });
});

describe('ConfigurationService — getShelves (multi-library write-side model)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const mockConfig = (values: Record<string, string>) => {
    const all: Record<string, string> = { 'system.backend_mode': 'audiobookshelf', ...values };
    prismaMock.configuration.findUnique.mockImplementation((args: { where: { key: string } }) => {
      const key = args.where.key;
      return Promise.resolve(
        key in all ? { key, value: all[key], encrypted: false } : null
      );
    });
  };

  it('returns configured shelves with their fields', async () => {
    mockConfig({
      'audiobookshelf.shelves': JSON.stringify([
        { libraryId: 'de-id', language: 'de', audience: 'adult', region: 'de', mediaPath: '/data/media/audio/audiobooks', isPrimary: true },
        { libraryId: 'kids-id', language: 'de', audience: 'kids', region: 'de', mediaPath: '/data/media/kids/audio/audiobooks' },
      ]),
    });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const shelves = await new ConfigurationService().getShelves();
    expect(shelves).toHaveLength(2);
    expect(shelves[0]).toMatchObject({ libraryId: 'de-id', language: 'de', audience: 'adult', mediaPath: '/data/media/audio/audiobooks', isPrimary: true });
    expect(shelves[1]).toMatchObject({ libraryId: 'kids-id', audience: 'kids', isPrimary: false });
  });

  it('derives one shelf per legacy library id, inheriting region and media_dir', async () => {
    mockConfig({
      'audiobookshelf.library_ids': JSON.stringify(['en-id', 'de-id']),
      'audible.region': 'uk',
      'media_dir': '/data/media/audio/audiobooks',
    });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const shelves = await new ConfigurationService().getShelves();
    expect(shelves).toEqual([
      { libraryId: 'en-id', language: 'en', audience: 'adult', region: 'uk', regions: ['uk'], mediaPath: '/data/media/audio/audiobooks', isPrimary: true },
      { libraryId: 'de-id', language: 'en', audience: 'adult', region: 'uk', regions: ['uk'], mediaPath: '/data/media/audio/audiobooks', isPrimary: false },
    ]);
  });

  it('defaults an unknown audience to adult', async () => {
    mockConfig({
      'audiobookshelf.shelves': JSON.stringify([{ libraryId: 'x', audience: 'bogus' }]),
    });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const shelves = await new ConfigurationService().getShelves();
    expect(shelves[0].audience).toBe('adult');
  });

  it('falls back to legacy when the shelves value is malformed', async () => {
    mockConfig({ 'audiobookshelf.shelves': 'not-json', 'audiobookshelf.library_id': 'legacy-id' });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const shelves = await new ConfigurationService().getShelves();
    expect(shelves).toHaveLength(1);
    expect(shelves[0]).toMatchObject({ libraryId: 'legacy-id', audience: 'adult', isPrimary: true });
  });

  it('returns [] when nothing is configured', async () => {
    mockConfig({});
    const { ConfigurationService } = await import('@/lib/services/config.service');
    expect(await new ConfigurationService().getShelves()).toEqual([]);
  });

  it.each(['system.backend_mode', 'audiobookshelf.shelves', 'audiobookshelf.library_ids'])('a failed read of %s is an error, not "no shelves"', async (failing) => {
    mockConfig({ 'audiobookshelf.library_id': 'legacy-id' });
    const read = prismaMock.configuration.findUnique.getMockImplementation()!;
    prismaMock.configuration.findUnique.mockImplementation(async (args: { where: { key: string } }) => {
      if (args.where.key === failing) throw new Error('connection reset');
      return read(args);
    });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const service = new ConfigurationService();
    await expect(service.getShelves()).rejects.toThrow('connection reset');
    // Every other reader keeps getting null
    expect(await service.get(failing)).toBeNull();
  });

  it('there are no shelves on Plex, whatever is still stored', async () => {
    mockConfig({ 'system.backend_mode': 'plex', 'audiobookshelf.library_id': 'lib' });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    expect(await new ConfigurationService().getShelves()).toEqual([]);
  });

  it('reads a shelf region set and mirrors the home store into region', async () => {
    mockConfig({
      'audiobookshelf.shelves': JSON.stringify([
        { libraryId: 'en-id', language: 'en', audience: 'adult', regions: ['us', 'uk', 'bogus'], mediaPath: '/m/en', isPrimary: true },
        { libraryId: 'de-id', language: 'de', audience: 'adult', region: 'de', mediaPath: '/m/de', isPrimary: false },
      ]),
    });
    const { ConfigurationService } = await import('@/lib/services/config.service');
    const shelves = await new ConfigurationService().getShelves();
    expect(shelves[0]).toMatchObject({ regions: ['us', 'uk'], region: 'us' });
    // Older configs only carry `region`: it becomes a one-store set.
    expect(shelves[1]).toMatchObject({ regions: ['de'], region: 'de' });
  });
});
