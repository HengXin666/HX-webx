// Response envelope shared by the routers: { ok, data } or { ok: false, error }
import type { Response } from 'express';
import { ServiceError } from '../serviceControl.js';
import type { ApiResponse } from '../types.js';

export function ok<T>(res: Response, data: T): void {
  res.json({ ok: true, data } satisfies ApiResponse<T>);
}

export function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ ok: false, error } satisfies ApiResponse<never>);
}

export function failFromError(res: Response, err: unknown): void {
  if (err instanceof ServiceError) return fail(res, err.status, err.message);
  fail(res, 500, (err as Error).message);
}
