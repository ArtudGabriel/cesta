import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Request } from 'express';
import { randomUUID } from 'crypto';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

export interface ResponseEnvelope<T> {
  data: T;
  meta: {
    timestamp: string;
    requestId: string;
    pagination?: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
    // Sprint 265-1: fuzzy fallback flag pra lista produtos (pg_trgm
    // kicked in quando ILIKE retornou zero). Frontend exibe banner
    // "Resultados similares a 'lecge' → 'leche'".
    fuzzy?: {
      fallback: true;
      query: string;
    };
  };
}

interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  fuzzyFallback?: boolean;
  fuzzyQuery?: string;
}

function isPaginated<T>(value: unknown): value is PaginatedResult<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'items' in value &&
    'total' in value &&
    'page' in value &&
    'limit' in value
  );
}

@Injectable()
export class TransformInterceptor<T>
  implements NestInterceptor<T, ResponseEnvelope<T | T[]>>
{
  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<ResponseEnvelope<T | T[]>> {
    const request = context.switchToHttp().getRequest<Request>();
    const requestId =
      (request.headers['x-request-id'] as string) || randomUUID();

    return next.handle().pipe(
      map((value) => {
        // Sprint 91 fix: StreamableFile (binary downloads, e.g. ZIP export)
        // precisa passar direto sem envelope — JSON wrap serializa o stream
        // como objeto e quebra Content-Type/Content-Disposition já setados.
        if (value instanceof StreamableFile) {
          return value as unknown as ResponseEnvelope<T | T[]>;
        }

        if (isPaginated<unknown>(value)) {
          const { items, total, page, limit, fuzzyFallback, fuzzyQuery } =
            value;
          return {
            data: items as T[],
            meta: {
              timestamp: new Date().toISOString(),
              requestId,
              pagination: {
                page,
                limit,
                total,
                totalPages: Math.max(1, Math.ceil(total / limit)),
              },
              ...(fuzzyFallback && fuzzyQuery
                ? { fuzzy: { fallback: true as const, query: fuzzyQuery } }
                : {}),
            },
          };
        }

        return {
          data: value as T,
          meta: {
            timestamp: new Date().toISOString(),
            requestId,
          },
        };
      }),
    );
  }
}
