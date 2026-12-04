"use client";

import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { compareService } from "../services/compare.service";
import type { Product } from "../types/catalog.types";

/**
 * Sprint 271 (ADR 0084): retry em 5xx transiente (Render cold start,
 * OOM temporário, 503). React Query default = 3 retries com backoff
 * exponencial. Para 4xx (produto não existe, auth) não faz sentido
 * retry — fail fast.
 * @internal exportado pra teste unitário.
 */
export function shouldRetryCompareFetch(
  failureCount: number,
  error: unknown,
): boolean {
  if (error instanceof ApiError && error.statusCode !== undefined) {
    if (error.statusCode >= 400 && error.statusCode < 500) return false;
  }
  return failureCount < 3;
}

export function useCompare(
  ids: string[],
  options?: { initialData?: Product[] },
) {
  const key = [...ids].sort().join(",");
  return useQuery({
    queryKey: ["compare", key],
    queryFn: () => compareService.fetch(ids),
    enabled: ids.length >= 2,
    staleTime: 5 * 60 * 1000,
    initialData: options?.initialData,
    retry: shouldRetryCompareFetch,
  });
}
