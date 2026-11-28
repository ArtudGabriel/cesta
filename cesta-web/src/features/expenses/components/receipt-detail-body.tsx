"use client";

import { ArrowLeft, AlertTriangle, Loader2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { formatPrice } from "@/lib/utils";
import type { Receipt } from "../types/expense.types";
import { useReceipt } from "../hooks/use-expenses";
import { ReceiptEditPanel } from "./receipt-edit-panel";
import { RemoveReceiptButton } from "./remove-receipt-button";

interface ReceiptDetailBodyProps {
  receipt: Receipt;
}

/**
 * Sprint 247 (#16 P1 QA iPhone WebKit prod 2026-11-28):
 *
 * Antes: page.tsx SSR carregava a nota uma vez via `fetchReceiptSSR`,
 * renderizava este body com spinner "Procesando OCR…" e nunca re-fetchava.
 * `useReceipt` já tinha `refetchInterval: 3000` enquanto status for
 * pending/processing mas o hook nunca era montado (body consumia a prop
 * estática do SSR). Usuário ficava 3-6 min vendo o spinner até dar reload
 * manual.
 *
 * Fix: passa a usar `useReceipt(id)` com `initialData` vindo do SSR —
 * hydrata sem flicker, o polling 3s do React Query cuida do refresh
 * automático até o status virar `ready`/`failed`. Sem SSE: o pipeline de
 * OCR é CPU-bound + roda em processo separado via BullMQ, e qualquer push
 * real exigiria publisher Redis novo + endpoint `/receipts/:id/events`
 * (ver ADR 0050 — reavaliar quando houver >1 processor instance).
 */
export function ReceiptDetailBody({ receipt: initialReceipt }: ReceiptDetailBodyProps) {
  const t = useTranslations("expenses.detail");
  const tNav = useTranslations("nav");
  // Dá preferência ao dado live do hook (polling); initialData evita flash
  // vazio no primeiro paint pós-SSR.
  const { data } = useReceipt(initialReceipt.id, {
    initialData: initialReceipt,
  });
  const receipt = data ?? initialReceipt;
  const extractionIncomplete =
    receipt.status === "ready" &&
    receipt.total === null &&
    receipt.items.length === 0;

  return (
    <main className="flex-1 pb-24">
      <header className="sticky top-0 z-10 flex items-center gap-3 bg-cream px-4 py-3">
        <Button asChild size="icon" variant="ghost" aria-label={tNav("back")}>
          <Link href="/gastos">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <h1 className="line-clamp-1 flex-1 font-display text-lg font-bold text-ink">
          {receipt.supermarketName ?? t("defaultTitle")}
        </h1>
        <RemoveReceiptButton receiptId={receipt.id} />
      </header>

      {/* Sprint 59 GDPR: total + items + imagem são gastos pessoais (PII). */}
      <div className="px-4 py-4 space-y-4" data-sentry-mask>
        {receipt.status === "pending" || receipt.status === "processing" ? (
          <div className="flex flex-col items-center gap-2 rounded-card bg-white p-6 text-center shadow-card">
            <Loader2 className="h-6 w-6 animate-spin text-cesta-green" />
            <p className="text-sm text-muted">{t("processingOcr")}</p>
          </div>
        ) : receipt.status === "failed" ? (
          <div className="rounded-card bg-coral/10 p-4 text-sm text-coral">
            {receipt.errorMessage ?? t("errorDefault")}
          </div>
        ) : extractionIncomplete ? (
          // Sprint 247 AJUSTE Boss: usa tokens oficiais Cesta (amber do
          // design system — ver cesta-identidade-visual.md: "Âmbar F59E0B
          // = alertas / urgência moderada / destaque"). Pattern bg-amber/15
          // + text-ink + accent icon text-amber bate políticas idiomáticas
          // (policies/privacy, minha-cesta badges). Nunca Tailwind amber-N.
          <div className="flex items-start gap-3 rounded-card bg-amber/15 p-4 text-sm text-ink shadow-card">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber" aria-hidden />
            <div className="space-y-1">
              <p className="font-semibold text-amber">{t("extractionIncompleteTitle")}</p>
              <p>{t("extractionIncompleteBody")}</p>
            </div>
          </div>
        ) : null}

        {receipt.imageUrl && (
          <div className="overflow-hidden rounded-card bg-white shadow-card">
            {/* imagem via API — URL já com prefixo /uploads */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={buildImageUrl(receipt.imageUrl)}
              alt={t("ticketAlt")}
              className="max-h-80 w-full object-cover"
            />
          </div>
        )}

        {receipt.total !== null && (
          <div className="flex items-center justify-between rounded-card bg-cesta-green p-4 text-white">
            <span className="text-sm opacity-80">{t("total")}</span>
            <span className="font-display text-2xl font-extrabold">
              {formatPrice(receipt.total)}
            </span>
          </div>
        )}

        {receipt.status === "ready" && <ReceiptEditPanel receipt={receipt} />}
      </div>
    </main>
  );
}

function buildImageUrl(imageUrl: string): string {
  const base =
    process.env.NEXT_PUBLIC_API_URL?.replace(/\/api\/v1\/?$/, "") ?? "";
  return `${base}${imageUrl}`;
}
