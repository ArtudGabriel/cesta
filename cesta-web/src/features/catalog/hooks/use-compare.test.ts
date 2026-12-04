import { describe, expect, it, vi, beforeEach } from "vitest";
import { waitFor } from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { renderHookWithProviders } from "@/test-utils";
import { shouldRetryCompareFetch, useCompare } from "./use-compare";
import { compareService } from "../services/compare.service";

vi.mock("../services/compare.service", () => ({
  compareService: { fetch: vi.fn() },
}));

describe("useCompare (S215 regression)", () => {
  beforeEach(() => {
    vi.mocked(compareService.fetch).mockReset();
  });

  it("ids.length<2 → enabled:false → queryFn NÃO dispara (S215 root cause)", async () => {
    const { result } = renderHookWithProviders(() => useCompare(["single"]));
    // Esperar flush de microtasks — garante que, se queryFn fosse chamado,
    // já teria rodado.
    await new Promise((r) => setTimeout(r, 50));
    expect(compareService.fetch).not.toHaveBeenCalled();
    // v5: `isPending=true` quando enabled:false (status='pending', fetchStatus='idle').
    // Esse comportamento é o que motivou o reorder das branches em compare-client.tsx —
    // consumidor NÃO pode usar `isPending` como sinal exclusivo de loading.
    expect(result.current.isPending).toBe(true);
    expect(result.current.isFetching).toBe(false);
  });

  it("ids.length>=2 → enabled:true → queryFn dispara + resolve", async () => {
    vi.mocked(compareService.fetch).mockResolvedValue([]);
    const { result } = renderHookWithProviders(() => useCompare(["a", "b"]));
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(compareService.fetch).toHaveBeenCalledWith(["a", "b"]);
  });
});

describe("shouldRetryCompareFetch (S271 ADR 0084)", () => {
  it("ApiError 404 → sem retry (fail fast em 4xx)", () => {
    const err = new ApiError("not found", "NOT_FOUND", 404);
    expect(shouldRetryCompareFetch(0, err)).toBe(false);
  });

  it("ApiError 400 → sem retry", () => {
    const err = new ApiError("bad", "BAD", 400);
    expect(shouldRetryCompareFetch(0, err)).toBe(false);
  });

  it("ApiError 503 → retry até 3x (Render cold start / OOM)", () => {
    const err = new ApiError("unavailable", "UNAVAILABLE", 503);
    expect(shouldRetryCompareFetch(0, err)).toBe(true);
    expect(shouldRetryCompareFetch(1, err)).toBe(true);
    expect(shouldRetryCompareFetch(2, err)).toBe(true);
    expect(shouldRetryCompareFetch(3, err)).toBe(false);
  });

  it("ApiError 500 → retry até 3x", () => {
    const err = new ApiError("boom", undefined, 500);
    expect(shouldRetryCompareFetch(2, err)).toBe(true);
    expect(shouldRetryCompareFetch(3, err)).toBe(false);
  });

  it("erro genérico (rede / timeout) → retry até 3x", () => {
    const err = new Error("network");
    expect(shouldRetryCompareFetch(0, err)).toBe(true);
    expect(shouldRetryCompareFetch(3, err)).toBe(false);
  });

  it("ApiError sem statusCode → retry (não pode fail fast sem info)", () => {
    const err = new ApiError("unknown");
    expect(shouldRetryCompareFetch(0, err)).toBe(true);
  });
});
