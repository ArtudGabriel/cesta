/**
 * Sprint 263d — image host policy helpers.
 *
 * Hotlinked product images bypassam R2 e carregam direto do CDN origem
 * do supermercado (ADR 0070 DIA · ADR 0073 Eroski + Froiz). Alguns desses
 * CDNs bloqueiam fetches a partir de ranges de datacenter (incluindo
 * Vercel edge onde Next.js roda o otimizador de imagens). Se `<Image>`
 * SSR tenta otimizar um src bloqueado → 403 → ImageOff render.
 *
 * Observado em prod:
 *   - supermercado.eroski.es/images/*.jpg → 403 do Vercel edge
 *     (mesmo padrão GitHub Actions runner que motivou ADR 0073).
 *   - www.dia.es/product_images → 200 do Vercel edge (CDN tolerante).
 *   - froiz.com/cdn-cgi/imagedelivery → 200 (Cloudflare global).
 *
 * `shouldUnoptimizeImage(src)` retorna true quando o host deve pular o
 * otimizador. Lista explícita · outro host entra só quando QA confirmar
 * o mesmo sintoma.
 */

const UNOPTIMIZED_HOSTS: ReadonlyArray<RegExp> = [
  // Eroski CDN bloqueia range Vercel edge (QA gate 4 S263b 2026-12-03).
  /\.eroski\.es$/i,
];

export function shouldUnoptimizeImage(src: string | null | undefined): boolean {
  if (!src) return false;
  let host: string;
  try {
    host = new URL(src).hostname;
  } catch {
    return false;
  }
  return UNOPTIMIZED_HOSTS.some((re) => re.test(host));
}
