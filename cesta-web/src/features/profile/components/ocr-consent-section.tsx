"use client";

import { Camera, Check, Loader2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useProfile, useUpdateProfile } from "../hooks/use-profile";

/**
 * Sprint 254 (ADR 0057) — toggle GDPR consentimento OCR.space.
 *
 * Grant: `updateProfile({ ocrConsent: true })` seta `ocrConsentGrantedAt`
 * no backend.
 * Revoke: `updateProfile({ ocrConsent: false })` zera; upload /gastos
 * fica bloqueado até reaprovar.
 *
 * Anchor `#ocr-consent` referenciado pelo ScanButton quando consent
 * está missing — leva user direto pra toggle.
 */
export function OcrConsentSection() {
  const { data: profile, isLoading } = useProfile();
  const update = useUpdateProfile();
  const t = useTranslations("profile.ocrConsent");

  if (isLoading || !profile) return null;

  const granted = !!profile.ocrConsentGrantedAt;

  function toggle() {
    update.mutate({ ocrConsent: !granted });
  }

  return (
    <section className="px-4 pt-4" id="ocr-consent">
      <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted">
        {t("title")}
      </h2>
      <div className="rounded-card bg-white p-4 shadow-sm">
        <div className="flex items-start gap-3">
          <Camera className="mt-1 h-5 w-5 flex-shrink-0 text-cesta-green" />
          <div className="flex-1 space-y-2 text-sm">
            <p className="font-medium text-ink">{t("heading")}</p>
            <p className="text-muted">{t("body")}</p>
            <p className="text-xs text-muted">
              {granted
                ? t("statusGranted", {
                    date: new Date(
                      profile.ocrConsentGrantedAt as string,
                    ).toLocaleDateString(),
                  })
                : t("statusMissing")}
            </p>
            <div className="flex items-center gap-2 pt-1">
              <Button
                size="sm"
                variant={granted ? "secondary" : "primary"}
                onClick={toggle}
                disabled={update.isPending}
                data-testid="ocr-consent-toggle"
              >
                {update.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                {granted && !update.isPending && (
                  <Check className="h-4 w-4" />
                )}
                {granted ? t("revokeCta") : t("grantCta")}
              </Button>
              <Link
                href="/politica-privacidade#ocr"
                className="text-xs text-cesta-green underline"
              >
                {t("learnMore")}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
