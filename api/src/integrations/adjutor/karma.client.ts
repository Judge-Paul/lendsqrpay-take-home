import axios, { isAxiosError } from 'axios';
import { config } from '../../config';
import { AppError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { clock } from '../../lib/clock';

export interface KarmaResult {
  identity: string;
  blacklisted: boolean;
  reason: string | null;
  checkedAt: string;
}

interface KarmaResponse {
  status: string;
  message: string;
  data: { karma_identity: string; reason: string | null } | null;
}

interface CacheEntry {
  result: KarmaResult;
  expiresAt: number;
}

const LOOKUP_TTL_MS = 60 * 60 * 1000;
const MAX_LOOKUPS = 10_000;

const http = axios.create({
  baseURL: config.adjutor.baseUrl,
  headers: { Authorization: `Bearer ${config.adjutor.apiKey}`, Accept: 'application/json' },
});

const lookups = new Map<string, CacheEntry>();

export async function checkKarma(identity: string, signal?: AbortSignal): Promise<KarmaResult> {
  const cached = readCache(identity);
  if (cached) {
    return cached;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.adjutor.timeoutMs);
  const abort = () => controller.abort();
  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener('abort', abort, { once: true });
  }

  try {
    const { data } = await http.get<KarmaResponse>(`/verification/karma/${encodeURIComponent(identity)}`, {
      signal: controller.signal,
    });
    const result: KarmaResult = {
      identity,
      blacklisted: Boolean(data.data),
      reason: data.data?.reason ?? null,
      checkedAt: clock.now().toISOString(),
    };
    writeCache(identity, result);
    return result;
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) {
      const result: KarmaResult = {
        identity,
        blacklisted: false,
        reason: null,
        checkedAt: clock.now().toISOString(),
      };
      writeCache(identity, result);
      return result;
    }

    if (isAxiosError(error)) {
      logger.warn(
        {
          identity,
          code: error.code,
          status: error.response?.status,
        },
        'karma lookup unavailable',
      );
      throw new AppError(503, 'KARMA_UNAVAILABLE', 'We could not verify your identity right now. Please try again.');
    }

    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

function readCache(identity: string): KarmaResult | undefined {
  const entry = lookups.get(identity);
  if (!entry) {
    return undefined;
  }
  if (entry.expiresAt <= clock.now().getTime()) {
    lookups.delete(identity);
    return undefined;
  }
  lookups.delete(identity);
  lookups.set(identity, entry);
  return entry.result;
}

function writeCache(identity: string, result: KarmaResult): void {
  if (lookups.size >= MAX_LOOKUPS) {
    const oldest = lookups.keys().next().value;
    if (oldest !== undefined) {
      lookups.delete(oldest);
    }
  }
  lookups.set(identity, { result, expiresAt: clock.now().getTime() + LOOKUP_TTL_MS });
}
