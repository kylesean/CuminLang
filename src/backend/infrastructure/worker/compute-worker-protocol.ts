import type { WordPhonemeGopOutput } from '@/common/utils/practice/phonemeGop';

export interface ScorePhonemeGopPayload {
    modelPath: string;
    vocabPath: string;
    pcmSamples: Int16Array | ArrayBuffer;
    sampleRate: number;
    words: readonly string[];
    phonetics: Array<string | null>;
}

export type ComputeWorkerMethod = 'ping' | 'scorePhonemeGop' | 'dispose';

export interface ComputeWorkerPingRequest {
    requestId: string;
    method: 'ping';
}

export interface ComputeWorkerScorePhonemeGopRequest {
    requestId: string;
    method: 'scorePhonemeGop';
    payload: ScorePhonemeGopPayload;
}

export interface ComputeWorkerDisposeRequest {
    requestId: string;
    method: 'dispose';
}

export type ComputeWorkerRequest =
    | ComputeWorkerPingRequest
    | ComputeWorkerScorePhonemeGopRequest
    | ComputeWorkerDisposeRequest;

export interface ComputeWorkerResultMap {
    ping: { ok: true };
    scorePhonemeGop: WordPhonemeGopOutput[] | null;
    dispose: { ok: true };
}

export interface ComputeWorkerSuccessResponse<M extends ComputeWorkerMethod = ComputeWorkerMethod> {
    requestId: string;
    ok: true;
    result: ComputeWorkerResultMap[M];
}

export interface ComputeWorkerErrorResponse {
    requestId: string;
    ok: false;
    error: string;
}

export type ComputeWorkerResponse<M extends ComputeWorkerMethod = ComputeWorkerMethod> =
    | ComputeWorkerSuccessResponse<M>
    | ComputeWorkerErrorResponse;

export function isComputeWorkerRequest(value: unknown): value is ComputeWorkerRequest {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.requestId !== 'string' || typeof candidate.method !== 'string') {
        return false;
    }
    if (candidate.method === 'ping' || candidate.method === 'dispose') {
        return true;
    }
    if (candidate.method === 'scorePhonemeGop') {
        return typeof candidate.payload === 'object' && candidate.payload !== null;
    }
    return false;
}

export function isComputeWorkerResponse(value: unknown): value is ComputeWorkerResponse {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.requestId !== 'string' || typeof candidate.ok !== 'boolean') {
        return false;
    }
    if (candidate.ok) {
        return 'result' in candidate;
    }
    return typeof candidate.error === 'string';
}
