import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NutriScoreBadge } from "./nutri-score-badge";
import type { NutriGrade } from "../types/catalog.types";

const messages = {
  product: {
    nutriScore: {
      noData: "Sin datos",
      aria: {
        badge: "Calificación nutricional: {grade}",
        noData: "Calificación nutricional: sin datos disponibles",
      },
    },
  },
};

function renderBadge(props: {
  grade: NutriGrade | null;
  fallbackWhenNull?: boolean;
}) {
  return render(
    <NextIntlClientProvider locale="es" messages={messages}>
      <NutriScoreBadge {...props} />
    </NextIntlClientProvider>,
  );
}

describe("NutriScoreBadge — Sprint 265-2", () => {
  it("grade A renderiza letra", () => {
    renderBadge({ grade: "A" });
    expect(screen.getByText("A")).toBeInTheDocument();
  });

  it("grade null default → não renderiza (listagem/cards)", () => {
    const { container } = renderBadge({ grade: null });
    expect(container.textContent).toBe("");
  });

  it("grade null + fallbackWhenNull → renderiza 'Sin datos'", () => {
    renderBadge({ grade: null, fallbackWhenNull: true });
    expect(screen.getByText("Sin datos")).toBeInTheDocument();
  });

  it("fallback tem aria-label noData", () => {
    renderBadge({ grade: null, fallbackWhenNull: true });
    expect(
      screen.getByLabelText("Calificación nutricional: sin datos disponibles"),
    ).toBeInTheDocument();
  });
});
