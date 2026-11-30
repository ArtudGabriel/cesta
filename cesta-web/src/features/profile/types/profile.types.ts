export type SortUnitPreference = "absolute" | "unit";
export type CookieConsentLevel = "all" | "essential";

export interface Profile {
  id: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  locale: "es" | "pt-BR";
  roles: string[];
  prefersVegan: boolean;
  prefersVegetarian: boolean;
  prefersGlutenFree: boolean;
  prefersLactoseFree: boolean;
  sortUnitPreference: SortUnitPreference;
  nutriSortEnabled: boolean;
  nutriHealthyOnly: boolean;
  cookieConsentLevel: CookieConsentLevel | null;
  cookiesAcceptedAt: string | null;
  emailVerifiedAt: string | null;
  // S99: optional pois backend < S99 (Render stuck) não emite o campo. UI
  // esconde /perfil Seguridad enquanto undefined (feature detection runtime).
  twoFactorEnabled?: boolean;
  // Sprint 254 (ADR 0057): consentimento OCR.space (GDPR). null = não
  // concedido → bloqueia upload em /gastos. Required nullable (match
  // UserResponseDto generated da API; backend pós-S254 sempre emite
  // o campo, null quando não concedido).
  ocrConsentGrantedAt: string | null;
  createdAt: string;
}

export interface UpdateProfilePayload {
  name?: string;
  locale?: "es" | "pt-BR";
  prefersVegan?: boolean;
  prefersVegetarian?: boolean;
  prefersGlutenFree?: boolean;
  prefersLactoseFree?: boolean;
  sortUnitPreference?: SortUnitPreference;
  nutriSortEnabled?: boolean;
  nutriHealthyOnly?: boolean;
  // Sprint 254 (ADR 0057): grant (true) seta timestamp; revoke (false) zera.
  ocrConsent?: boolean;
}
