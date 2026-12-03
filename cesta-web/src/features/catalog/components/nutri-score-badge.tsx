import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { NutriGrade } from "../types/catalog.types";

interface NutriScoreBadgeProps {
  grade: NutriGrade | null;
  size?: "sm" | "md" | "lg";
  className?: string;
  /**
   * Sprint 265-2 (ADR 0076): quando grade é null, o default do componente
   * é retornar null (listagem/cards). No detalhe de produto a UX pede um
   * badge "Sem dato" visível. Caller passa `fallbackWhenNull` pra ativar.
   */
  fallbackWhenNull?: boolean;
}

const GRADE_COLORS: Record<NutriGrade, string> = {
  A: "bg-[#008A3F] text-white",
  B: "bg-[#5BB630] text-white",
  C: "bg-[#F5C500] text-ink",
  D: "bg-[#F18C1C] text-white",
  E: "bg-[#D60018] text-white",
};

const SIZE_CLASSES: Record<NonNullable<NutriScoreBadgeProps["size"]>, string> = {
  sm: "h-6 w-6 text-xs",
  md: "h-10 w-10 text-base",
  lg: "h-14 w-14 text-xl font-bold",
};

const FALLBACK_SIZE_CLASSES: Record<
  NonNullable<NutriScoreBadgeProps["size"]>,
  string
> = {
  sm: "h-6 px-2 text-[10px]",
  md: "h-10 px-3 text-xs",
  lg: "h-14 px-4 text-sm",
};

export function NutriScoreBadge({
  grade,
  size = "md",
  className,
  fallbackWhenNull = false,
}: NutriScoreBadgeProps) {
  const t = useTranslations("product.nutriScore");
  if (grade === null) {
    if (!fallbackWhenNull) return null;
    return (
      <span
        role="img"
        aria-label={t("aria.noData")}
        className={cn(
          "inline-flex items-center justify-center rounded-md border border-border bg-surface font-semibold leading-none text-muted",
          FALLBACK_SIZE_CLASSES[size],
          className,
        )}
      >
        {t("noData")}
      </span>
    );
  }
  return (
    <span
      role="img"
      aria-label={t("aria.badge", { grade })}
      className={cn(
        "inline-flex items-center justify-center rounded-md font-semibold leading-none",
        GRADE_COLORS[grade],
        SIZE_CLASSES[size],
        className,
      )}
    >
      {grade}
    </span>
  );
}
