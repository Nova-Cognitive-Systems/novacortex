import { z } from 'zod';
import { ErrorResponse } from './schemas.js';

export const bearer = [{ BearerAuth: [] as string[] }];
export const noAuth: never[] = [];

export const err400 = { description: 'Bad request', content: { 'application/json': { schema: ErrorResponse } } };
export const err401 = { description: 'Unauthorized', content: { 'application/json': { schema: ErrorResponse } } };
export const err403 = { description: 'Forbidden', content: { 'application/json': { schema: ErrorResponse } } };
export const err404 = { description: 'Not found', content: { 'application/json': { schema: ErrorResponse } } };
export const err500 = { description: 'Internal server error', content: { 'application/json': { schema: ErrorResponse } } };
export const json = (schema: z.ZodTypeAny) => ({ 'application/json': { schema } });
