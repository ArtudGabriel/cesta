export function slugifyName(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Sprint 252 (ADR 0056): slug de identidade de produto que inclui
 * `packageSize + packageUnit`. Resolve colisão quando adapters (ex:
 * Mercadona) expõem N variantes com o mesmo `brand + display_name`
 * (sizes 0.33L/2L/4L da mesma Coca-Cola).
 *
 * Primary identity do adapter oficial é `(supermarket, externalId)`;
 * este slug é fallback em `matchProduct` pra crowdsourced e pra
 * Products pré-S252 que ainda não têm `ProductPrice.external_id`.
 */
export function slugifyProductIdentity(raw: {
  brand?: string | null;
  name: string;
  packageSize: number;
  packageUnit: string;
}): string {
  return slugifyName(
    `${raw.brand ?? ''} ${raw.name} ${raw.packageSize}${raw.packageUnit.toLowerCase()}`,
  );
}
